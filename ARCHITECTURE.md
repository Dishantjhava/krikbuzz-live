# Krikbuzz Live architecture · Day 2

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
                            polling React UI         lease and commit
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

**Delivery semantics.** A successful Redis command with zero subscribers still counts as published. A crash after Redis accepts a message and before PostgreSQL records success can produce a duplicate. This provides retryable publication with at-least-once attempts and no exactly-once network guarantee. Pub/Sub has no offline mailbox. Future gateways must subscribe and buffer first, replay from PostgreSQL after the last contiguous sequence through a captured boundary, then drain buffered events in order. Ignore repeated identities, repair gaps and reconcile after subscriber outages even if no later event arrives.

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
| POST /api/matches/:id/simulate      | An authenticated admin may request one due tick of the continuously running demo. If no tick is due, ball is null. |

The server issues an eight-hour signed token containing the user ID. The browser keeps it in sessionStorage for reloads in the same tab. Signing out clears this tab’s copy. Immediate token revocation and hardened browser session handling are future work. A role change is effective on the next protected request because the role is read from PostgreSQL. Login and signup limits are per instance today.

## Trade-offs to explain

The simulator uses one-run wides, no-balls or byes, regular batting outcomes and bowled dismissals. A free hit prevents a bowled dismissal. Five bowlers rotate. There are no run-outs, injury substitutions, rain rules or super overs. India always bats first. This is a controlled simulation for testing.

The frontend requests snapshots roughly once per second. It can miss the one-second fan delivery target, and 100,000 polling viewers could approach 100,000 HTTP requests per second. WebSocket gateways and the 50-client delivery test remain future work. Time to a Redis subscriber covers only part of the future delivery path.
