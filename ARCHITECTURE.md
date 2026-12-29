# Krikbuzz Live architecture

## Post-submission operating limits

The following limits apply to one API process. Adding gateways multiplies the number of connections and independent rate counters. PostgreSQL coordinates the match and the daily AI reservations across processes.

| Path | Admission and recovery |
| --- | --- |
| Ask | Admit up to 64 concurrent callers. Share an in-progress snapshot query. Equivalent plans share one calculation only for the same match, round and sequence. Run four distinct calculations at once, queue up to 24 more for one second and return 429 when full or expired. Model concurrency stays at three. |
| Login and signup | The two routes share two Argon2 slots and a queue of 12 with a three-second wait limit. At 19 MiB per hash the two running jobs use about 38 MiB of hash working memory, excluding runtime costs. Missing accounts still incur a dummy verification. |
| Insights | `INSIGHTS_STREAM_LIMIT` defaults to 512 SSE connections, configurable from 1 to 10,000. New connections beyond the cap get 503 and Retry-After 5. The client uses native reconnects while reconnecting and a randomized 5–10 second delay after a terminal close. |
| PostgreSQL | `PG_POOL_MAX` defaults to 10 connections per application process, configurable from 1 to 100. Allow room for administration, migrations and overlapping deployments in the database connection budget. |

Ask accepts 30 requests per minute per IP. Login and signup each accept 12. The default client IP is the immediate network peer. Behind a proxy this can inadvertently group many fans. Only set `TRUSTED_PROXY_CIDRS` to a comma-separated list of verified proxy addresses or networks when the proxy sets the forwarded client IP correctly and the origin is protected. Blank disables trust. The server rejects blanket /0 settings and invalid addresses. Verify client separation in staging. Avoid guessing Render network ranges.

The live score path remains independent of the Ask queue and insights connections. Those paths still share CPU, database connections and outbound bandwidth. Measure pool wait, queue rejection, memory, socket churn, delivery lag and egress together before increasing limits.

## Day 3, Milestone 1 · Prediction admission

Fans share one deadline per over. Each authenticated account gets one permanent pick. The scorer closes the offer while saving the delivery, before any gateway can see it.

```mermaid
stateDiagram-v2
    [*] --> Open: offer next over or opener
    Open --> Open: previous over continues or finishes
    Open --> Locked: first recorded delivery of target
    Open --> Void: innings ends before target starts
    Locked --> [*]
    Void --> [*]
```

**Persistence.** Migration 003 creates two tables. The window exists even with zero submissions, providing a row to lock and a durable outcome for unplayed overs. Its key is `(match_id, round_no, innings, over_no)`. Checks require a positive round, innings 1–2 and over 1–20. A partial unique index on the match for open rows both locates the offer and prevents two open offers. A terminal status requires a closing sequence referencing a real ball in the same match. An open row has no closing sequence.

The predictions primary key appends `user_id` to the window key. Foreign keys require an existing window and account. The bucket check allows only the three competition values. PostgreSQL records insertion time with `clock_timestamp()`. The primary key serves both single-fan retries and per-over scans. A future settlement can use the same identity for an idempotent award, skip void windows and read history starting at the locked sequence. A lock alone says nothing about when an over finished. No points, results or speculative leaderboard indexes are stored.

**Transitions.** The `AFTER INSERT OR UPDATE OF snapshot` trigger on matches reads the head ball by the existing match and sequence index. Sequence zero opens over 1. During play, the head over plus one is the only candidate. The sixth legal ball still belongs to the old over. Repeated illegal deliveries have the new over number even when the legal count has stayed unchanged. Over 20 has no successor in that innings. A finished innings immediately offers the next innings opener or the new round opener. An all-out or winning shot can void an unstarted offer. There is no artificial pause, so a fresh simulator can consume the first window before a fan connects.

Keep the SQL finish tests (120 legal balls, ten wickets or exceeding the first score) aligned with `finished()` in `shared/cricket.ts`. The engine changes innings and rounds on the next delivery. The trigger anticipates that transition and leaves the stored scoreboard intact. All writers must save the ball before updating its snapshot in one transaction. A due-time-only update skips the trigger.

**Upgrade.** The existing startup migration lock serializes installation. Migration 003 initializes just the eligible window per existing match with one indexed head lookup per nonempty match. It neither rewrites balls nor invents earlier predictions. Fresh database seeding fires the insert trigger. Startup reruns skip applied migrations and the existing demo insert conflicts harmlessly. A copied snapshot without matching history gets no offer until a consistent snapshot write. A missing or inconsistent head with an outstanding offer aborts the score update.

```mermaid
sequenceDiagram
    participant F as Fan API
    participant P as PostgreSQL
    participant S as Simulator
    F->>P: BEGIN and select open window FOR SHARE
    S->>P: BEGIN, lock due match, insert ball and outbox
    S->>P: Update snapshot, trigger waits to close window
    F->>P: Check target, insert once, COMMIT
    P-->>F: Commit confirmed, may return 201
    P-->>S: Close old window and open eligible successor
    S->>P: COMMIT all scoring changes
    Note over F,S: If the simulator updates first, admission waits
    F->>P: FOR SHARE rechecks open status after the wait
    P-->>F: Committed closure rejects the old target
```

**Concurrency.** The order of the conflicting window locks decides eligibility. HTTP arrival, delivery timestamp and response order are irrelevant. Under PostgreSQL READ COMMITTED, a waiting locking read rechecks the updated row. If closure rolls back it may still admit the pick. A concurrent switch can conservatively reject a just-opened successor until a fresh request. Fans can share locks with each other. The simulator acquires the due match first using the unchanged `FOR UPDATE SKIP LOCKED` path. Admissions never lock the match, call Redis or wait on external services in the transaction. The prediction references the window directly, avoiding a reverse match lock.

Two competing inserts use `ON CONFLICT DO NOTHING`. A subsequent statement can see the committed winner and returns only that account's receipt. A rollback leaves no pick. An ambiguous network failure requires a guarded retry. The API checks eligibility under lock. Direct privileged SQL writes bypass that application check and should be restricted.

**Capacity.** Each valid request uses the existing account lookup, then a short pooled transaction. Scoring adds an indexed head read and window maintenance. The shared pool, hot row locks, unique index writes and transaction log can limit bursts. Long admissions can delay a delivery. Measure pool waits, lock waits and simulator cadence before adding admission limits or reserving scoring pool capacity. Day 2 latency measurements predate these changes.

## Milestones 5 and 6 · Browser and verification

```text
  Browser ── GET /api/matches ──→ PostgreSQL snapshot at N
     │
     └── /ws?matchId=demo&since=N   (same host, WS or WSS)
                   │
             Gateway A or B ←── Redis match channel ←── outbox
                   │                      ↑
                   └── ordered reads ── PostgreSQL ball history
                   │
           ball events + optional synchronization markers
                   ↓
      validate identity → apply shared scoring → verify all fields
                   ↓                            │ mismatch
      last contiguous state                     └── new HTTP snapshot
                   ↓
             React scoreboard
```

**Transport.** The root hook owns one connection across the three routes. An effect defers startup by one task, cancels the pending fetch and all timers on teardown, detaches old socket handlers and ignores stale responses. An HTTP snapshot is needed on initial load or detected state corruption. A missing sequence restarts the socket from the last applied sequence. Account operations and earlier history have separate HTTP requests.

**Synchronization.** The browser requests `krikbuzz.v1`. For that subprotocol the gateway emits `{type,matchId,seq}` at replay start (`catchingUp`) and when the writer is current (`synced`). An up-to-date join gets `synced` immediately. WebSocket ordering places that marker after the recoverable prefix on this connection. It describes the gateway's verified target at that instant. New commits or as-yet undetected notification loss may still exist. Plain clients receive only balls. No client messages or acknowledgements are required.

**Scoring.** Node chooses the outcome. Both runtimes import the same deterministic transition from `shared/scoring.ts`. The client checks identity, contiguous sequence, outcome and timestamp, then compares the resulting fields to the recorded ball before replacing its snapshot. Only the score state is deep-cloned. The browser retains 48 recent balls at most and resets that list on a new round. The history tab separately retains the requested round. While catching up, individual message tasks advance private state without rendering every ball. React gets the result at synchronization. The recovered count includes only validated successors. A list anchor maintains the visible row during prepends.

**Recovery.** Socket errors, closures including 1013 and a 12-second connection or catch-up watchdog trigger retries. The retry interval is uniformly sampled between half and all of a doubling ceiling starting at 500 ms and capped at 15 seconds. Five stable seconds reset the attempt counter. An offline event cancels work and retains the score. Online, manual retry, page restoration, returning after a long-hidden tab and refocusing a stale open socket can reconnect. A page reload starts with a fresh snapshot.

**Verification.** The [local load harness](PERFORMANCE.md) starts two independent Node processes with the real API, gateway, outbox and shared PostgreSQL and Redis services. Its CPU, timing and failure instrumentation lives under `tests/load/`. Production startup does not enable fault injection.

## Milestone 4 · Ordered WebSocket replay

```mermaid
sequenceDiagram
    participant F as Spectator
    participant G as Gateway
    participant R as Redis
    participant P as PostgreSQL
    F->>G: Disconnect after applying 100
    P->>P: Commit balls 101 to 105 and outbox entries
    Note over R,F: Pub/Sub has no offline inbox
    F->>G: /ws?matchId=demo&since=100
    G->>R: Ensure shared match subscription
    R-->>G: Subscription ready
    G->>G: Register pending spectator
    G->>P: Read committed head
    P-->>G: 105
    G-->>F: HTTP 101
    G->>P: Ordered page after 100 through 105
    R-->>G: Outbox announces 106
    G->>P: Verify 106
    G->>G: Remember 106 and raise target
    P-->>G: Original balls 101 to 105
    G-->>F: 101, 102, 103, 104, 105
    G-->>F: Drain 106
    G->>G: Cursor equals target, enter LIVE
    R-->>G: Outbox announces 107
    G->>P: Verify 107
    G-->>F: Live 107
```

### One writer per spectator

- **Connecting.** `server/gateway.ts` awaits subscription setup, adds a pending spectator to the match and then reads the committed boundary. A concurrent verified broadcast can raise that spectator's target during the read. If a shared read predates the supplied cursor, the gateway refreshes the snapshot before returning 409. The room must still be available before HTTP 101.
- **Replaying.** `server/replay.ts` starts one writer for the missing prefix. The boundary fixes the end of this prefix even as the simulator advances. The only valid next frame has sequence `cursor + 1`. The cursor advances after the local WebSocket send queues successfully. Delivery to the browser is unconfirmed. Reconnect using the last contiguous sequence the client applied.
- **Draining.** A live notification raises a target without starting a competing writer. Each spectator needs only two numbers to describe its outstanding interval. The room retains the last 128 verified live frames, shared by reference. Cache eviction is safe because the writer can fetch every missing sequence from PostgreSQL. A jump from 100 to verified 104 reads 101–103 first and then drains 104. Lower or duplicate targets do nothing.
- **Live.** The final target check and switch to direct sends run synchronously. An arrival either extends the writer's target or encounters a live socket. An ordinary verified successor uses the existing shared serialization path. A replaying fan never blocks the match queue on its socket.
- **Closed.** A disconnected socket stops issuing reads and writes. Queued pages skip SQL if every requesting socket has left. An already dispatched query can finish or time out. Shutdown stops timers, rejects pending connections, closes sockets and waits for writers and active work.

### Database and memory limits

```sql
SELECT event FROM balls
WHERE match_id = $1 AND seq > $2 AND seq <= $3
ORDER BY seq LIMIT $4
```

`$2` is the last queued sequence, `$3` is the smaller of the target and the next page end, and `$4` is 128. The existing primary key `(match_id, seq)` supports an ordered range scan. The code validates page length and every sequence before sending that page. Missing data causes 1013 rather than stepping over a hole. The original JSONB event supplies every field and the row's match supplies `matchId`. Each page uses an independent pool query. The ball log is append-only and the scoreboard and ball commit together, so no transaction spans a socket wait.

A gateway limits replay to 64 active writers and four simultaneous history queries. Identical in-flight pages for the same match share a query and encoded frames. Other pages wait in FIFO order. A new request requiring replay can receive 503 at capacity. An established socket that newly requires a writer at capacity closes with 1013. Up-to-date spectators can still join. These are local engineering limits and require tuning under load.

Replay checks queued bytes before each write. Above the 32 KiB replay allowance it waits in 10 ms steps for up to five seconds per blocked frame. The existing 64 KiB hard send limit still protects live sockets. Each writer yields every 32 frames. A replay failure closes the affected socket with 1013. A failed shared verification or overflow of the 256-job notification queue interrupts the room. Later attempts resume from the client's applied cursor.

### Recovering without a successor

Every 500 ms a watched match on each gateway schedules a PostgreSQL head check. Redis readiness also schedules one. At most one reconciliation can wait or run per room. Reserving its place in the same FIFO as Redis hints prevents continuous traffic from skipping every check. Concurrent handshakes share an outstanding head read. The last spectator leaving retires the room once upgrades finish. Disposal clears the timer, closes the subscription and ignores late results. Existing SQL timeouts bound outstanding reads.

Redis remains the fast path. One missed final delivery needs one additional verified ball read per gateway and a shared broadcast. Longer gaps use bounded replay. Two gateways watching the same match cost approximately four periodic head queries per second in total, independent of spectator count. A delayed duplicate is harmless. The interval leaves about half a second for the database, scheduling and delivery under normal conditions. A backlog, network outage or blocked query can exceed the deadline.

For H historical deliveries, a single replay sends O(H) frames with about ceil(H/128) page queries before draining. Each page uses an index seek plus a bounded scan. Live fan-out to F spectators takes O(F) writes. Space scales with sockets, bounded send queues, the 128-frame per-match cache and at most one page per active writer. It does not grow with the full match history. At 100,000 simultaneous reconnects, handshake admission and replay slots would saturate early. Measure proxy and TLS capacity, database reads, serialization CPU and outbound bandwidth before raising limits. Distribute traffic across gateways and use jittered retries to avoid synchronized reconnects.

## Milestone 3 · Live WebSocket gateway

```text
  Fastify simulator or admin
             │
  PostgreSQL transaction ────────────→ HTTP snapshots → React startup
    balls + score + outbox
             │ commit
             ▼
    outbox publisher → Redis match:demo
                      ┌───────┴────────┐
                      ▼                ▼
                Gateway A          Gateway B
                one listener       one listener
                      │                │
           Each reads the committed ball once by (match_id, seq)
                      │                │
              local socket set    local socket set
                      ▼                ▼
                  Fans A             Fans B
```

**Handshake.** The current page requests its starting snapshot over HTTP. A separate public spectator can request a persistent connection with `GET /ws?matchId=demo&since=80` and HTTP upgrade headers. Fastify's Node server exposes the upgrade event. `server/gateway.ts` checks the path, browser origin, match and cursor. The `ws` library validates the protocol handshake and sends HTTP 101 Switching Protocols. Vite forwards this path in development. No second listening port is required.

**Spectator access.** Browser origins must exactly match `WS_ALLOWED_ORIGINS`. Public test clients may omit Origin. A non-browser client can supply its own Origin, so the server never uses it to authorize writes. The only application query parameters are matchId and since. The gateway logs error names and match IDs without request URLs. Application messages are refused, with separate limits of 1 KiB, 16 fragments and 32 buffered chunks. Existing admin simulation still requires authenticated HTTP access.

**Registry and subscription.** A process-local map holds one `LiveMatch` per active match. Pending upgrades share setup. The first subscriber checks the match, connects and awaits the Redis subscription acknowledgement before reading the snapshot sequence. Overlapping handshakes can share that read. At most 1,024 upgrades wait at once, with a five-second socket deadline. Once the last fan and pending upgrade leave, the room destroys its dedicated Redis subscriber. With two gateways serving one match there are two subscriptions regardless of fan count. Many simultaneous matches could eventually warrant multiplexing channels on fewer connections.

**Committed events and ordering.** The outbox remains unchanged. The gateway treats Redis as a hint and validates the channel's match and sequence. One indexed lookup per new notification per gateway retrieves the original committed ball. This adds a database round trip but prevents forged scores or uncommitted rows reaching spectators. The gateway encodes one JSON string per ball and shares it across local sockets. A serial queue preserves notification order across asynchronous reads and batched sends. Repeated or lower sequences are ignored. A backlog beyond 256 outstanding jobs or a failed broadcast query closes affected streams with 1013.

**Joining during a delivery.** Immediately before upgrading, the gateway checks that the room is still available. The pending registration and replay boundary are described above. Only an empty room can use the first fan's boundary to skip delayed notifications. A later join cannot suppress pending balls needed by existing fans.

**Interruptions.** Gateway queries have a three-second read timeout once dispatched. If a lookup fails, or the 257th outstanding job would exceed the queue limit, the room drops its subscription and closes existing streams with 1013. An upgrade racing the interruption returns 503. Queued jobs stop without further SQL reads. Reconnect using the last contiguous sequence received by the client. The next connection replays missing balls even if the failed delivery was the final ball. Shutdown clears setup and heartbeat timers, aborts pending sockets and waits for active reads, queued work and any heartbeat sweep to settle.

**Redis recovery.** Existing sockets survive a Redis disconnect. The subscriber reconnects with bounded jittered backoff, restores the subscription and checks the PostgreSQL boundary again, even if no later ball arrives. New handshakes can fail with 503 until ready. A connection interrupted without a close event is detected using Redis pings and a socket timeout. No exactly-once guarantee applies.

**Resource limits.** Every 30 seconds a shared heartbeat scans sockets, terminates those missing the previous pong and pings the rest. A send that would exceed 64 KiB of queued WebSocket bytes including a frame header terminates that reader. This threshold bounds the application send queue, excluding kernel and TLS buffers. Fan-out and heartbeat scans yield to the event loop after each 256 sockets. Shutdown rejects new upgrades, closes pending handshakes, disposes subscriptions and sends 1001 to spectators. After one second it terminates remaining sockets.

**Scaling trade-offs.** Sending to N fans still requires O(N) writes. For 100,000 connections, budget file descriptors, memory per socket, TLS CPU, outbound bandwidth and event-loop delay. If every socket approached 64 KiB queued, that alone would approach 6.1 GiB. Keep per-message compression disabled for these small JSON events. Compression could reduce bandwidth for larger payloads but adds CPU, memory and scheduling overhead. A WebSocket-aware load balancer can distribute connections across gateways. Plan for simultaneous reconnects, database reads during handshakes and uneven match popularity. Measure these separately before claiming production capacity.

## Milestone 2 · Transactional outbox

```text
Simulator or admin → advance() → PostgreSQL transaction
                                  ├─ insert balls row
                                  │    └─ trigger queues (match_id, seq)
                                  └─ update scoreboard and next_due
                                           │
                                         COMMIT
                                  ┌────────┴───────────────┐
                                  ▼                        ▼
                         HTTP snapshot/history       oldest pending row
                                  │                        │
                            initial React UI         lease and commit
                                                           │
                                                   Redis match:demo
                                                           │
                                                record success or retry
```

**Atomic write.** Saving a ball creates a reminder to announce it. The `AFTER INSERT` trigger in `002_delivery_outbox.sql` runs inside the writer's transaction. A failed score update rolls back both inserts. A worker using a separate SQL statement cannot see uncommitted rows. Existing balls stay available through HTTP replay and are never backfilled into the live queue.

**Data model.** The primary and foreign key `(match_id, seq)` identifies one permanent ball. The worker joins its original JSON payload at claim time. `created_at` tracks age, `available_at` is the earliest retry or lease expiry, `claim_id` identifies the current attempt, `failures` counts recorded publication failures and `published_at` marks success. Partial indexes support finding pending heads and pruning acknowledgements.

**Ordering.** Only the first unpublished ball for each match is eligible. `server/outbox.ts` uses a lateral lookup before applying the time filter. Choosing any unlocked row could let 84 pass a delayed 83. A single statement locks a candidate with `SKIP LOCKED` and grants a five-second UUID lease. That statement commits and returns its pool connection before Redis I/O. Both retry and success updates require the same UUID. Match writers serialize sequence assignment using the existing match row lock.

**Delayed workers.** Redis stores the last sequence and claim UUID in `krikbuzz:last:<channel>`. Lua publishes the next sequence or an equal retry on `match:<id>` in one round trip. The message contains the stored ball plus `matchId`. Only a nonnegative integer subscriber count permits acknowledgement. Zero is valid. A socket failure or timeout leaves the outcome uncertain and the event retryable.

**Lost or inconsistent Redis state.** On a missing key, gap or higher sequence, Lua first returns the observed string without publishing. PostgreSQL must confirm that the claim still owns the oldest unpublished ball and its lease is live. A second atomic script compares the exact observed value again before replacing it and publishing the actual ball. The UUID distinguishes successive writes of the same sequence. A changed value returns −1 and triggers a retry. An obsolete claim cannot overwrite another worker's success or retry schedule. The sequence key alone never proves publication. Use one unique `REDIS_CHANNEL_PREFIX` per independent database and the same prefix on all its servers. Repeated mismatches warrant checking for a shared namespace. Consumers must still handle gaps and duplicates across Redis resets.

**Recovery.** The publisher reuses one connection per process with offline command buffering disabled. A two-second deadline covers connection and publication. A failure discards the socket. PostgreSQL schedules the next connection attempt with jitter in 100–200, 200–400, 400–800, 800–1,600 and 1,600–3,200 ms windows. After five fast retries the worker makes one recovery attempt every 15–30 seconds until delivery succeeds. A failed head holds later balls for that match. Other matches remain eligible. An idle worker waits 50 ms between checks, a busy worker requests the next row immediately and database errors pause the loop for one second.

**Recovery trade-off.** Slow probes limit pressure on an unhealthy Redis service. Redis may recover just after a failed attempt and wait nearly 30 seconds for the next probe, plus worker scheduling, network time and backlog drain. Healthy publication latency does not apply during recovery.

**Delivery semantics.** A successful Redis command with zero subscribers still counts as published. A crash after Redis accepts a message and before PostgreSQL records success can produce a duplicate. This provides retryable publication with at-least-once attempts and no exactly-once network guarantee. Pub/Sub has no offline mailbox. Gateways subscribe and buffer first, replay from PostgreSQL after the last contiguous sequence through a captured boundary, then drain buffered events in order. Ignore repeated identities, repair gaps and reconcile after subscriber outages even if no later event arrives.

**Lifecycle.** Each server stops scheduling work on shutdown, waits for the active simulator and publication attempt, then closes Redis and PostgreSQL. Unfinished claims expire after a crash. Once a minute each worker deletes at most 1,000 outbox rows acknowledged over seven days ago. Pending rows and permanent balls are excluded. Monitor the oldest unpublished age and failure count during outages. The server logs identifiers, delays and error codes without connection URLs.

## Running system

```text
React views → useMatch → GET /api/matches ───────┐
Ball history ────────→ GET /api/matches/:id/balls│
Account dialog ──────→ signup / login / me ──────┤
                                                 ▼
Timer or admin request → advance() → Fastify + PostgreSQL
                                       │
                            lock one due match
                            apply deliver() once
                            insert ball and update state
                            commit both changes
```

The database supplies the clock and owns the durable state. Each server checks for work approximately every 150 ms. A due match is selected with `FOR UPDATE SKIP LOCKED`. The winning transaction schedules the next delivery 2.5 seconds ahead. Other checks skip a locked or no-longer-due row. A failed transaction leaves the previous state intact. The next check can retry.

The outbox worker runs inside each Fastify process. While all processes are stopped, the clock does not generate history. A restart resumes on the next due ball and picks up pending work. A slow or unavailable database can break the three-second target.

## Persistent records

| Table      | Key                              | What it preserves                                                                                         |
| ---------- | -------------------------------- | --------------------------------------------------------------------------------------------------------- |
| users      | UUID and unique normalized email | Display name, Argon2id password hash and current role.                                                    |
| matches    | Text ID, currently demo          | Next due time and a JSONB snapshot with sequence, round, first sequence of the round and innings figures. |
| balls      | Match ID and increasing sequence | A delivery event including players, outcome, runs, resulting total, round, innings and timestamp.         |
| migrations | SQL filename                     | Which versioned database changes have run.                                                                |

An indexed match-and-sequence lookup makes replay straightforward. The small JSONB snapshot avoids folding every previous ball for a new spectator. SQL aggregates across many players or innings may eventually benefit from dedicated projections. No history is purged on a loop. An explicit request from zero can grow large over time.

## HTTP contracts

| Route                               | Behavior                                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| GET /api/health                     | Returns the required status object. This is a process health check.                                                |
| POST /api/auth/signup               | Accepts email, password and name. Returns token and user. Duplicate email returns 409.                             |
| POST /api/auth/login                | Accepts email and password. Returns token and user. Invalid credentials return 401.                                |
| GET /api/auth/me                    | Resolves an existing bearer token to the current user and role.                                                    |
| GET /api/matches                    | Returns matches with state and up to 48 recent events from the current round.                                      |
| GET /api/matches/:id/balls?since=80 | Returns every stored event after 80 in ascending sequence order.                                                   |
| POST /api/matches/:id/predictions   | Authenticated next-over pick. See the README for optional round guard, receipt and conflict handling.              |
| POST /api/matches/:id/simulate      | An authenticated admin may request one due tick of the continuously running demo. If no tick is due, ball is null. |

The server issues an eight-hour signed token containing the user ID. The browser keeps it in sessionStorage for reloads in the same tab. Signing out clears this tab’s copy. Immediate token revocation and hardened browser session handling are future work. A role change is effective on the next protected request because the role is read from PostgreSQL. Login and signup limits are per instance today.

## Trade-offs to explain

The simulator uses one-run wides, no-balls or byes, regular batting outcomes and bowled dismissals. A free hit prevents a bowled dismissal. Five bowlers rotate. There are no run-outs, injury substitutions, rain rules or super overs. India always bats first. This is a controlled simulation for testing.

The original one-second HTTP timer has been removed. At 100,000 fans, initial requests, reconnects and fan-out still need separate capacity planning.

## Day 3, Milestone 2 · One result per prediction

Saving the last delivery creates one durable job. The scorer never loops over fans. The new snapshot trigger runs after window maintenance and recognizes a legal sixth ball, ten wickets or a winning chase, including a penalty run. Migration 004 groups existing locked windows by identity and checks the final event against the current head. Only finished overs are queued.

Every worker checks for a due job every 250 ms when idle. A short transaction uses FOR UPDATE SKIP LOCKED, verifies the contiguous sequence range and sums recorded team runs once. A set-based insert scans up to 256 frozen predictions in UUID order. Its primary key matches the prediction. Each page commits its cursor together with the awards. A short or empty page finishes the job. A failed page rolls back to a savepoint and defers the job five seconds. A process crash releases its lock and rolls back any uncommitted work. A database outage triggers a one-second retry. Shutdown drains the current page. No Redis lease or per-fan external calls are needed.

## Day 3, Milestone 3 · Committed standings

One SQL statement joins only completed jobs with awards using the match and round prefix of their keys. Grouping by user sums both innings. RANK orders by points, while ROW_NUMBER adds UUID order for stable tie pagination. Only display name, rank, points, correct and prediction count leave the service. The public feed has null me. The version counts completed jobs in the current round (at most 40). Compare round first, then version. New rounds start on their first recorded delivery.

The existing Redis ball subscription gives each gateway a chance to check the revision after verified fan-out. A shared one-second PostgreSQL check per active v2 room handles asynchronous completion, notification loss and Redis interruptions even without a successor. There is no second publication dependency. Checks coalesce. A changed version causes one shared top-ten query and serialized frame per gateway, independent of ball cursors. Slow readers are bounded and broadcasts yield every 256 sockets. A gateway restart rebuilds from PostgreSQL. A full ranking still aggregates and sorts round participants. Measure before adding indexed materialized totals or caching authenticated page queries.

## Day 3, Milestone 4 · Prediction screen

React now opts into v2 on the existing socket. The root stores a monotonically versioned public board separately from the score. The memoized ranking view uses the top ten, fetches additional pages on demand and resets pagination when the revision changes. Only authenticated viewers on Predict request their own position with jitter. A delayed first board has an HTTP fallback.

A private no-store read joins the current offer, four user-scoped predictions, windows and completed awards in one snapshot. Migration 005 indexes the account history in reverse playing order. The client refreshes on relevant over, innings, round and connection transitions. It disables stale actions, clears selections and sends the server-provided target round. Lost responses cause reads only. A pending result after over completion triggers jittered receipt checks, including across rounds. These reads and private ranking requests still need capacity measurement. There is no recurring scoreboard fetch.

## Day 3 · Integration and performance boundaries

A fan can save one guess while the offer is open. The first recorded delivery closes it, even if the legal ball counter stays still. A wide at 9.0 starts over 10 and makes over 11 the target. At 11.0 the sixth legal delivery has ended over 11. Over 12 is still available until its opener. The strip labelled **This over** summarizes the last recorded over.

```mermaid
flowchart LR
  P[Authenticated POST] --> W[Open window under FOR SHARE]
  W --> A[Unique pick]
  S[Scorer transaction] --> D[Ball, snapshot and outbox]
  D --> L[Trigger closes window and queues finished over]
  D --> R[Committed outbox to Redis]
  R --> G[Gateway A and B verify history]
  G --> F[Ball stream and replay]
  L --> J[Worker locks one job]
  A --> J
  J --> C[Commit awards and cursor in pages of 256]
  C --> V[Completed jobs only]
  V --> T[Shared v2 top ten]
  V --> H[Authenticated receipt and personal rank reads]
```

The order of database locks decides admission. Multiple fans may hold shared locks together. A closing update waits for those transactions. If the update wins, READ COMMITTED rechecks the predicate after waiting. On rollback the window can still be open. A prior pick returns its original receipt on conflict. The authenticated identity comes from the verified token. A public connection has no authority to score, publish or place a pick. The account role checks are unchanged.

| Predicted runs / actual team runs | 0–5 | 6–10 | 11+ |
| --------------------------------- | --: | ---: | --: |
| 0–5                               |  10 |    3 |   0 |
| 6–10                              |   3 |   10 |   3 |
| 11+                               |   0 |    3 |  10 |

Count each recorded delivery's team runs once, including extras. A played partial over counts at the official innings end, including a chase won on an opening wide. An unstarted target becomes void and contributes neither an award nor a settled prediction. A zero-point miss still counts as settled.

A 256-row page requires another read, which may be empty. The worker commits `after_user` with the awards, advances by selected keys on a retry and uses `ON CONFLICT DO NOTHING`. After a crash a different process can resume. Public rankings and private outcomes require `completed_at`, so fans see the previous revision until the entire over is settled. This protects visibility even if pages finish on different gateways.

The timing probes in [tests/load/probe.ts](tests/load/probe.ts) run in test processes. They count full ranking statements separately from cheap revision checks. A completed revision in the mixed run caused two shared public ranking queries and 40 authenticated ranking requests. Jitter spreads the latter over 100–1,000 ms. It does not reduce the total. Both pools reached 10 busy connections. Before scaling, compare indexed per-round totals and revision-specific rank snapshots against the [measured cost](PERFORMANCE.md#day-3--predictions-and-standings). Keep private results scoped to the requesting account. Bound reconnection work and measure egress and socket memory independently.

### Server restarts during browser recovery

A browser can open a TCP connection ahead of a request. On the tested Node runtime a zero-byte connection could hold HTTP shutdown open even after the gateway had finished. [The API](server/api.ts) tracks these sockets only until first data or close. During shutdown it closes unused connections and rejects new arrivals. Active HTTP responses retain their ordinary drain path and upgraded sockets use gateway shutdown. The [regression test](tests/api.test.ts) holds a real response open alongside a silent socket.

Fresh test schemas run migrations 001–005 under the startup advisory lock. The Day 2 upgrade fixture retains 2,407 deliveries and their outbox rows through two migration calls, then checks the offer after a wide. The M1 upgrade fixture queues completed overs and leaves unfinished overs unsettled. These checks use disposable schemas on the existing local services.

## Day 4 · Chat ordering and recovery

The authenticated POST validates the target and text, checks committed retries, charges a rolling slot and screens direct abuse. It reserves one database-backed inference allowance before calling Workers AI without an open transaction. A denial or uncertain verdict never reaches the message insert. A match-scoped HMAC alias avoids distributing unscreened signup names. Rotation of the signing secret changes future aliases.

A sequence generated outside the transaction could allocate 1, stall, then allow 2 to commit. A client resuming after 2 would skip 1 forever. Instead, a dedicated chat head row is locked until commit. Recheck the idempotency key under that lock before incrementing and inserting. Rollback restores the counter. The cricket snapshot row is independent.

The existing upgrade handler owns both paths and applies origin and input limits. Plain `/ws`, v1 and v2 retain their cricket contracts. Public `/ws/chat?matchId=demo&since=42` carries only ascending `chat` frames with matchId, seq, sender, text and at, then a `chatSynced` marker after catch-up and further live messages. Never send credentials in the URL. A future cursor gets 409. The replay cursor identifies the last contiguous chat message, independent of cricket sequence and round.

After commit a gateway wakes local readers and attempts a Redis hint on a separate channel. Hints can be lost, repeated or coalesced. The messages table itself is the durable replay log. Every active room on each gateway owns one subscriber, starts a database read on join and probes once per second even without a hint. This closes gaps before subscription and recovers the final message after a process crash. A Redis failure degrades latency. A failed SQL read closes the stream for retry without advancing the failed cursor.

Readers share serialized frames in pages of 24, serving the head and oldest backlog. Four concurrent room pumps and four distinct handshake reads bound database work. The gateway yields during fan-out, caps pending chat upgrades at 64, evicts a reader over 64 KiB and uses the existing ping cycle. Empty rooms release timers and subscriptions. Shutdown settles tracked reads. The history table currently grows with approved posts. A production retention policy would need a cursor-expiry contract.

### Mobile chat

[Chat.tsx](web/Chat.tsx) loads the latest public page before connecting with its last sequence. The server reads all subsequent committed rows. The browser drops duplicate sequences, reconnects on gaps and waits for chatSynced before enabling the composer. Only the chat stream and history populate the list. A POST acknowledgment clears the draft without appending an echo. A lost response keeps the same key for a deliberate manual retry. Aborting the request on logout prevents late updates to the next account. The public history remains visible.

React renders message text as text nodes. The scroll area holds at most 120 messages. Loading older pages anchors the previous first row. While the fan reads above the live edge, the client counts arrivals and offers a shortcut to fetch the current tail. Earlier pages remain accessible via PostgreSQL. A compact mobile score and visual viewport resize handler keep the score and composer together when the keyboard reduces available height. Desktop Chrome emulation cannot establish physical keyboard behavior on every device.

## Delivery commentary

An AFTER INSERT trigger creates ai_work in the ball transaction. Disabled writers leave permanent scorebook fallback. Enabled writers claim recent committed rows with SKIP LOCKED, a 12-second fenced lease and at most two claims, newest first. A 90-second work horizon prevents catch-up spending. The worker expires abandoned work in batches of 100. Only the current lease can store a result. One background call per writer, task-specific deadlines and Scorebook fallback on rejection keep inference outside scoring. Output has to match an outcome-specific clause with server-substituted names.

The opt-in /api/matches/demo/insights/live EventSource shares a 600 ms database refresh per active gateway. Send the latest 128 accepted lines on change and reconnect, yield every 128 listeners and disconnect backed-up readers above 64 KiB. The full feed can also page backwards five times via /insights?before=N. Older missing or invalid lines always have local scorebook text. Neither score cursors nor chat carry these updates. Snapshot bandwidth trades efficiency for recovery of the last update even without another ball.

## Evidence and questions

The server captures one committed snapshot before inference. The model can propose only a typed plan over supported cricket vocabulary. A whole-question parser checks scope and arguments. Only server code reads the immutable sequence window and calculates answers. The reader checks continuity and reconciles runs, wickets and legal balls. Beyond 1,024 round deliveries it declines evidence. Per-IP throttling, bounded shared calculations and three simultaneous model requests per process complement shared daily reservations. Cache up to 64 verified answers for five seconds per gateway keyed by match, round, sequence and intent. A changed round during analysis requires a retry.

A book contains the full selected innings through the pin. Totals include extras, individual scores count numeric outcomes only, and a bye counts as a legal ball. Repeated positions have unique sequence keys. A live score update never changes the book currently open.

## Frozen innings

Migration 008 mirrors the shared finish predicate on each changed score. The transaction stores a unique match, round and innings snapshot and queues summary work exactly when the 120th legal ball, tenth wicket or winning run lands. Tests exercise the SQL mirror against shared scoring, including ties and illegal winning deliveries. The reader checks finished() and the final sequence against stored evidence.

The writer offers scoped, immutable fact IDs and allows a validated three-ID order plus a caption style. Names, clauses, numbers and evidence links come from the scorebook. A failure leaves deterministic highlights. The opt-in stream shares four compact cards per gateway and one connection across the active tab. Only an explicit highlight request fetches its frozen book. This is constrained editorial selection, with no open-ended generated prose.

The Gemma request uses `innings_recap_v1` with required fields `ids` and `style` and no extra properties. Its array has `minItems` and `maxItems` of three and an enum of IDs from that frozen innings. It omits `uniqueItems` as a compatibility precaution. The [Gemma input schema](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/sync-input.json) describes a named schema object without specifying every supported inner keyword. The [Workers AI errors table](https://developers.cloudflare.com/workers-ai/platform/errors/) does not establish which field caused the reported HTTP 400 with code 8007.

The [recap validator](server/recaps.ts) independently requires exactly three distinct strings, each matching a frozen fact, and one of `full` or `short`. It rejects duplicate JSON keys and unexpected properties. Server code builds every statistic and evidence link. A failed attempt yields Scorebook highlights with no validation credit or automatic second request.

## Generation safety and capacity

Both models use the native [Workers AI run endpoint](https://developers.cloudflare.com/api/resources/ai/methods/run/) with fixed model IDs and non-streaming messages. Granite uses max_tokens and Gemma uses max_completion_tokens. Generation remains opt-in and server-only.

The [Granite synchronous output schema](https://developers.cloudflare.com/workers-ai/models/granite-4.0-h-micro/sync-output.json) documents `result.response` inside the REST envelope. Dishant's live Granite check returned HTTP 200, and the diagnostic recognized a choices array without a direct string. The diagnostic did not retain the contents. The unchanged request can therefore reach a response shape that the original commentary reader missed. The [Gemma synchronous output schema](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/sync-output.json) documents `choices`.

After checking HTTP status, success and errors, the [text reader](server/ai-text.ts) accepts `result.choices[0].message.content` for either model. Only commentary also accepts a standalone `result.response`. If both fields appear, their trimmed values must agree. The request asks for one completion. Reject ambiguous choices, non-assistant roles, refusals, tools, unfinished output, empty strings and text beyond 1,800 characters. The adapter caps decoded response bodies at 64 KiB. Extraction never retries or substitutes another model. The outcome, question and recap validators determine whether the candidate is usable.

Dishant's two subsequent Granite checks both reached validation with HTTP 200 and `choices`. One passed in 1,156 ms and one failed with `content_rejected` in 970 ms. Neither tested Ask or summary. The original exact matcher could reject harmless changes such as omitting a period. The rejected words are unknown.

`commentary-v2` supplies clauses for just one committed outcome and rotates two examples by sequence. The [Granite input schema](https://developers.cloudflare.com/workers-ai/models/granite-4.0-h-micro/sync-input.json) permits temperature zero, which reduces sampling variation without guaranteeing identical answers. The model composes a short line with an optional opening, a clause and punctuation. The [validator](server/commentary-line.ts) accepts only a whole licensed line for that outcome after normalizing case, spacing, delimiters, no-ball spelling and terminal punctuation. It binds player placeholders locally. A 120-character limit applies before this normalization. Claim keywords only help categorize rejections. No model text means no upgrade. A safe but unfamiliar synonym can still leave the Scorebook label. This revision has offline evidence only.

Granite advertises JSON object and schema modes. [Workers AI JSON mode](https://developers.cloudflare.com/workers-ai/features/json-mode/) can still fail to match a schema, and JSON alone cannot prove the facts. One short line keeps the tested text transport and 48-token ceiling. Ask uses `ask-v2` for recognized questions. Summary retains `scorebook-v1` for compact verified facts. No accounts, chat history, secrets or database access go to the model. Accepted Ask text is sent to the provider only when enabled. Do not include personal information.

One PostgreSQL transaction reserves calls before the network request. Per UTC day, each unit allows four commentary, two Ask and one summary request. The default is two units. Each task can also have an explicit daily ceiling. Prompt and encoded schema bytes plus 256 overhead units plus a completion ceiling of 48, 120 or 220 must fit 4,096. This conservative work estimate cannot measure provider billing. Timeouts and crashes consume reservations. A 429 pauses new generation across gateways for 60 seconds. Each process runs one writer and admits up to three Ask model calls. Chat retains its own independent fail-closed limits. The two ledgers cannot reserve part of an external account against other Workers. Leave headroom for moderation and account-wide usage. At exhaustion scoring continues and supported Ask questions use the Scorebook. Overload can return 429 and a database failure returns 503. A conflicting plan is discarded. Check account limits before enabling, wait for cooldown or UTC reset and restart with valid settings. Do not clear counters to bypass limits.

At 100,000 readers even a hypothetical 12 KiB insight snapshot every 2.5 seconds would require about 492 MB/s before TLS. A saturated 64 KiB application buffer per reader would add roughly 6.55 GB, excluding sockets, score streams and runtime overhead. Test egress, file descriptors, loop delay, reconnect storms, cache misses and pool waits. Prefer deltas with periodic repair, sharded fan-out and admission controls before scaling. Reverse proxies must support WebSocket upgrades and unbuffered event streams with idle timeouts beyond heartbeat intervals. Keep PostgreSQL, Redis, secrets, TLS and browser origins configured consistently. No public-network or 100,000-reader claim follows from a local run.

### Gemma completions

The [Gemma input schema](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/sync-input.json) defaults thinking on. Ask and recap explicitly disable it and retain `max_completion_tokens` of 120 and 220. Both use non-streaming messages. The provider deadline covers fetch and body consumption after database admission. Smoke elapsed time includes per-task setup. A captured HTTP error survives a stalled body. The [output schema](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/sync-output.json) allows nullable content. Only a complete assistant answer can enter domain validation. Smoke can report bounded finish categories, final text presence, refusal and tool flags and a numeric total. Missing optional metadata is allowed. No reasoning or provider body is logged.

### Team wicket questions

Resolve `wicketsTaken` against the opponent's batting innings and `wicketsLost` against the team's own innings using the pinned match order. The model must agree with both operation and innings. Count stored W events and reconcile against the recorded total. This measures team dismissals and makes no claim about an individual bowler. Evidence includes the pinned book and exact dismissal sequence list, empty for zero. An unstarted innings has no answer yet. A named team without direction needs clarification.

### Ask validation diagnostics

The Ask smoke runs the production parser on a synthetic match. Before admission it independently expects the leader operation, innings 1 and no player. A disagreement yields `smoke_expectation_mismatch` locally. Both Gemma tasks request named JSON schemas using the [Gemma messages schema](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/sync-input.json). Their encoded schemas count towards the 4,096 input estimate. The earlier rejected text was discarded. Dishant's revised Ask smoke passed in 1,074 ms with HTTP 200 at the normal 6,000 ms deadline. The revised summary request remains unverified against the live model.

The adapter reports invalid provider envelope JSON as `invalid_json`. After successful extraction the shared plan checker distinguishes `invalid_plan_json`, `invalid_structure`, `unknown_operation`, `wrong_operation`, `wrong_innings` and `wrong_player`. Only a recognized operation, a one-based innings and an optional exact player are permitted. An unknown operation requires otherwise valid fields. Agreement with the server's interpretation is mandatory. The CLI prints only allowlisted diagnostics. Only a structurally valid disagreement adds expected and observed operation names and innings numbers to the local smoke output. Only the pinned scorebook supplies statistics and evidence.

The Ask prompt describes all twelve operations using the same keys as the JSON schema and the server validator. It includes both simulated rosters in batting order and the default innings. The expected plan stays in the validator. The [Gemma input schema](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/sync-input.json) supports temperature zero and a fixed seed. Ask uses both to reduce variation. A fixed seed offers best-effort reproducibility. A schema can constrain the shape while still allowing the wrong calculation.

The synthetic Ask fixture uses 1,640 prompt bytes including version, 394 schema bytes, 256 overhead units and 120 completion units. Its local reservation is 2,410 of 4,096. A longer prompt may cost more and increase latency. This estimate does not measure tokens or Neurons.

On rejection the API uses the server plan only when the interpreter already resolved the whole question. It checks the stored sequence range, totals and round before returning an answer. A failed evidence read returns 503 and a changed round returns 409. The evidence response names Scorebook, the default endpoint still returns just the answer, and the CLI still fails. Rejection and fallback are counted separately. Equivalent questions can reuse a verified answer at the same sequence for five seconds. A new ball changes the cache key.

### Local follow-up · generation decisions

Automatic generation stays off by default. The worker, Ask endpoint and explicit smoke command share `Generation.generate`. It admits a bounded request, commits the reservation, releases the database client and then starts the task's provider deadline. A successful HTTP response still needs usable final text and a task-specific check. The JSON reader rejects duplicate keys, including escaped equivalents, before the domain checks. It never uses reasoning as the answer.

With `AI_COMMENTARY_MODE=every`, every eligible recent job can compete for the remaining daily reservations. At 2.5 seconds per delivery the default eight attempts can go in about 20 seconds. With `highlights`, only wickets, fours, sixes and deliveries that froze an innings qualify. The first eligible claimant wins. A four can therefore use the slot just before a winning ball. Migration 009 adds `ai_control.next_highlight`. The existing row lock protects its 60-second spacing and the daily allowance in one transaction, even across workers and a UTC boundary. Eight admissions span at least seven minutes. This is spacing, not a guarantee of coverage all day. All automatic workers must use the same settings.

Ordinary and paced-out work finishes as Scorebook under the current claim. There is no deferred queue for these balls. Explicit smokes bypass highlight scheduling but consume the same task reservations and observe cooldown. A crash after admission can cost an attempt without a visible result. A second claim can call only when the previous worker never committed admission. Only the current lease can persist a result.

Ask supports the paired runs and legal deliveries question for one named batter. It checks the player's side against the requested innings. Ambiguous surnames, conflicting scopes and unknown suffixes stop before admission. The public response stays answer-only. With `?evidence=1`, the UI labels provider interpretation separately from computed statistics. A round change cancels stale Ask work in the tab. A deliberately opened frozen replay remains historical. Tied biggest overs link to all equal completed overs. The tab retains at most one extra selected card when it leaves the latest four, until another selection or unmount. A refresh restores the rolling four.

### Provider clocks and job ownership

The smoke CLI validates its arguments before opening a pool. It builds synthetic facts and checks the expected Ask operation. The live server uses the same prompts, adapter, extraction and domain validators. Automatic generation is opt-in. Explicit smoke calls use a separate CLI process and share the UTC ledger in their configured database.

1. Local checks cover input, model, timeout, credentials, concurrency, cooldown and budget. The CLI has a four-second pool connection wait. The API pool has five seconds. These are separate from provider timing and do not bound every SQL statement. The read-only status command uses four-second connection and query timeouts.
2. The transaction locks the control row, reserves the daily attempt and, for worker jobs, checks the exact pending claim and expiry. The worker writes the prompt version and renews its 12-second lease in that transaction. A lost claim rolls back the debit. A worker that dies before admission can be replaced. A pending row with a version has already spent its reservation, so recovery chooses Scorebook. No new column is needed. Use the same revision on every writer.
3. After commit and release, one abort timer covers the whole provider attempt, including request construction, connection setup, headers, stream consumption and envelope extraction. Defaults in milliseconds are `AI_COMMENTARY_TIMEOUT_MS=4000`, `AI_ASK_TIMEOUT_MS=6000` and `AI_SUMMARY_TIMEOUT_MS=8000`. Runtime accepts canonical decimal integers from 1,000 through 8,000. An explicit single-task smoke accepts 1,000 through 15,000 and never runs under a worker lease.
4. Timer expiry aborts fetch and cancels an active reader. The timer and abort listener are cleaned up. A late response cannot update the caller's result. Synchronous JSON parsing cannot be interrupted, so an elapsed-time check rejects late completion. Factual validation, any cooldown update, evidence reads and result persistence occur outside the provider timer. A captured 429 survives an error-body timeout and triggers the shared 60-second cooldown.
5. The longest background wait leaves approximately four seconds of the renewed lease for commit, scheduling, validation and persistence. A severe stall can still expire it. Only an unexpired matching claim can save a result. There is no automatic inference retry and no guarantee about remote execution after cancellation.
6. Ask allows one second of queue wait. Equivalent requests share work within one gateway for the same pin. A five-second result cache starts after computation. The tab waits 12 seconds for the complete HTTP answer, leaving about three seconds beyond the maximum provider and queue waits. Network or database delays can still exceed that margin. Round changes and unmount abort the tab request. One viewer leaving does not cancel a shared computation. Recap evidence has a separate seven-second browser timer. Llama Guard retains its independent 3.5-second default and fail-closed policy.

### Operator evidence

The CLI uses a monotonic clock. `latencyMs` starts at the per-task step, including opening the first session. `admissionMs` covers local checks and reservation through database release. `headersMs` ends when fetch returns headers, including setup and transport. `bodyMs` measures reading through completion or interruption. `validationMs` measures the domain check only. These measurements exclude different work and need not add to the total. Unobserved durations are null. No DNS, TLS or model compute durations are inferred.

`deadlinePhase` distinguishes `before_headers`, `body` and a late `processing` completion. `networkError` classifies only recognized codes or reports unknown. `reserved` is true after a confirmed commit, false before a debit and null if commit acknowledgement is uncertain. Check the ledger in the latter case. A reservation says nothing about actual provider token usage.

`npm.cmd run ai:status` reads shared daily reservations and cooldowns. It cannot confirm provider access, output quality, billing or whether a timed-out call finished remotely. The server logs changed cumulative `Generation totals` once per minute and at graceful shutdown. These per-process counters restart at zero. They contain only task names, counts and fixed reasons. A hard crash can lose unsent totals.

- `reserved` counts committed admissions. `http200` counts observed HTTP 200 responses, including unusable envelopes. A synthetic provider without HTTP contributes no HTTP status.
- `validated` counts accepted outputs before persistence or the final round check. `rejected` groups domain failures. `unavailable` groups admission, transport, envelope and missing-output failures. A conflicting Ask plan returns a clarification.
- `fallback` counts successful worker fallback writes, expiry cleanup and newly computed Scorebook answers when the assistant is enabled. Disabled generation, cached responses, viewers, public errors, stale claims and unserved answers do not increment it. A fallback can overlap a rejection or unavailability. Never add these groups to estimate spending.
