# Dishant’s Krikbuzz Live walkthrough

## A short demonstration of the follow-up branch

**Why did a 4,000 ms timer yield 4,180 and 4,127 ms?** The owner timed the whole Ask operation. The provider clock started after setup and the reservation. Both attempts ended without a recorded HTTP status. Those observations cannot distinguish a slow connection, provider queue, inference or a delayed response.

**Why did a fast HTTP 200 fail?** The owner received a complete response in 1,088 ms. The model chose a different operation from the one the question required. For example, a team total and the leading batter both involve runs but answer different questions. The old diagnostics cannot tell us which alternative it chose.

**Why can the fan still get an answer?** The server identifies a supported calculation before contacting Gemma. If Gemma disagrees, the server discards its interpretation, checks the pinned deliveries and labels the result Scorebook. An ambiguous question still needs clarification. The smoke command fails on the same disagreement because it tests model agreement. Show `ai:status` first and use the [manual check](docs/review.md#optional-live-provider-check) only with approval. Never retry automatically.

**How can Ask pass while a recap fails on the same model?** The revised Ask check passed in 1,074 ms. It asks Gemma for one operation. The recap asks for a list of three fact IDs and a style. The recap request returned HTTP 400 before the validator received a selection. We removed one array constraint from the provider request. The server still verifies that every selection contains exactly three distinct facts from the frozen innings.

**What if the worker disappears?** Once the reservation commits, the pending job records its prompt version. A replacement keeps the verified Scorebook instead of spending twice. Meanwhile the separate WebSocket path continues delivering scores.

**Local review.** The submitted deployment has generation off. Use the isolated browser fixtures to demonstrate optional upgrades without contacting a model. A `Fixture` label identifies synthetic output.

- Watch one numbered delivery. Scorebook appears immediately. A later line may change the words on that row. PostgreSQL keeps the score and the worker can only bind the recorded batter and bowler. Highlight mode leaves ordinary deliveries alone.
- Ask “How many runs did Suryakumar Yadav score in the first innings, and how many legal deliveries did he face?” after he has batted. Open **Show the balls**. A wide adds to the team, a bye counts as a legal delivery and neither credits the batter with runs. Compare “Yadav runs” to see why a full name matters.
- Select a previous innings. Open all three highlights by keyboard and check the round, innings and final sequence. The model may order fact IDs. The scorebook supplies their values, links and wording. **Back to live** focuses the current score.
- A reservation records permission to try. HTTP 200 records a reply. Validation records a usable choice. A stale worker can still lose the right to save it. Show these differences in the [operator notes](ARCHITECTURE.md#operator-evidence).

### Other review checks

1. Ask “Who has the most runs?” and open **Show the balls**. Compare the answer to the batting card. The match, round, sequence and question plan identify the answer. A new ball changes the key. Each fan can request a different evidence format.
2. Ask “Fastest ball?” The simulator records no speed measurement. Explain why the answer must say so. A valid model response can confirm a supported calculation. The server computes the numbers.
3. Show the [burst comparison](PERFORMANCE.md). The server can share repeated questions. The same IP still has a limit. When the server sends 429 the app keeps the draft and waits before allowing a manual retry. Scores continue independently.
4. Show `npm run ai:status`. Explain the difference between a local attempt reservation and actual provider usage. Scorebook answers can continue when the budget runs out. Chat stays unpublished if moderation is unavailable.
5. Explain the next capacity test. Measure a staged ramp with real network latency and reconnects. Separate a socket that merely stays open from one that receives every delivery on time.

## Open with one real delivery

Open **Match centre**, then **Ball by ball** and select **Extras**. Pick a wide. It earned one team run, it occupied a sequence number, and the next legal ball still has the same delivery position. That single event explains why the app needs separate counters for delivery history and legal balls.

Use VS Code’s file search (`Ctrl+P` or `Cmd+P`) to visit each file below. Run `git show 0422219` in the terminal to inspect a specific change. Use `q` to exit the Git viewer.

## Explain the commits in order

| Commit  | Start here                                     | What to show and why                                                                                                                                                                 |
| ------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 19c40ec | scripts/setup.mjs and compose.yaml             | Each checkout creates its own secrets. A named Docker volume keeps PostgreSQL data when the container stops. The lockfile keeps dependencies reproducible.                           |
| 0422219 | server/engine.ts and shared/cricket.ts         | The engine takes the previous state, a proposed outcome and a timestamp. It returns a new state and an event. Random selection is separate, so tests can choose exact deliveries.    |
| 4d6828f | server/matches.ts and server/database.ts       | Under a lock, one writer inserts the ball and updates the scoreboard in one transaction. On failure both changes roll back.                                                          |
| a8c3ee4 | server/auth.ts and server/api.ts               | Signup hashes the password. A signed bearer token identifies the caller. A fresh database lookup checks authorization. Fans cannot promote themselves.                               |
| 2288a4b | web/useMatch.ts, web/Hero.tsx and web/Feed.tsx | The UI renders the server’s score. The history tab requests earlier balls when the initial 48 are insufficient. Keeping polling in one hook makes the next transport change smaller. |
| 3ddac06 | tests/fan.e2e.ts                               | A real browser reads a controlled match through the real API. A wide opens over ten, so the score shows 9.0 overs while the current bowler has changed.                              |
| 9ac6aea | tests/engine.test.ts and web/styles.css        | Verify runs, wickets, legal balls and sequence boundaries after every step of a 1,000-delivery test. Check the narrow layout with long scores.                                       |

The last Day 1 documentation commit records the setup, trade-offs and interview guide. The commits document work done with Codex. Explain what you reviewed, what you verified yourself and which features are still planned.

## Practice these questions

**Why is 2.5 overs different from 2.5 in a calculator?**

Two complete overs and five legal balls equal 17 balls. At 34 runs the run rate is 34 × 6 ÷ 17 = 12.00. A wide adds one to the score while the legal-ball count stays 17.

**What prevents two simulator instances from generating the same ball?**

Open `advance()`. The first transaction locks the due row. A competing transaction skips the lock. After commit the row is no longer due. A unique match-and-sequence key also prevents duplicate stored events. The database test races 12 calls for one due tick and expects a single winner.

**What happens when the second database write fails?**

Open the forced check-constraint failure in tests/database.test.ts. The ball insert succeeds inside the transaction, then the scoreboard update fails. After rollback the replay query has no sixth ball and the snapshot remains on five.

**Why does a token from a former admin stop granting admin access?**

The token proves identity. The protected request reads the current database role. Open tests/api.test.ts and follow the same token through a role change. A missing or invalid bearer token returns 401. A signed-in fan gets 403.

**How do you recover missed balls?**

Today the phone retains its last visible score during a connection failure. A new snapshot restores the view. The HTTP endpoint returns the full ordered history after any sequence. In Day 2 the socket will buffer live events, fetch 81–83 for a client at 80, discard a duplicate 83, then deliver 84. Showing that every event reaches a reconnecting socket is a separate test.

**How do you avoid invented AI stats?**

That feature is planned. The model will choose a supported question type. The backend will compute the result from recorded delivery data and format the answer with a sequence boundary. Unsupported statistics get an explicit refusal. Today’s ball labels are generated by rules.

**What would break at 100,000 viewers?**

The Day 1 polling path can send approximately one query per viewer each second. For a popular match, deliver one compact event to each gateway and let it distribute the event to connected phones. Test warm connections separately from simultaneous new connections. Later, chat traffic and AI provider quotas need independent limits.

## Show the evidence

1. In one terminal run `npm run dev`. In another run `npm test`. Point to the engine tests and the transaction rollback.
2. Open http://localhost:3000/api/matches and note the latest seq. Visit http://localhost:3000/api/matches/demo/balls?since=0 and replace zero with the sequence you recorded. Refresh after a few seconds. Every returned event must have a larger sequence.
3. Stop the app with Ctrl+C and restart it using `npm run dev`. Check that the saved score and sequence continue. Keep the database volume.
4. In the browser's developer tools, set Network to Offline. The last score stays on screen with an offline label. Restore the network and check for Live. This is partial offline handling. Reloading while disconnected is outside Day 1.
5. Run `npm run test:browser` after installing Chromium. Show the filter and mobile account flows.

In the local Day 1 run the server restarted after sequence 165. The next saved ball was 166. The first 169 events were contiguous and the largest gap between database delivery timestamps was 2.895 seconds. This is one local observation of simulator cadence. WebSocket delivery latency and 100,000-user capacity remain unmeasured.

## Day 2, Milestone 1 · Show that Redis is reachable

1. Run `docker compose ps` and `docker compose exec redis redis-cli ping`. Explain that `PONG` proves Redis responds inside its container.
2. Run `npm run test:redis`. Open `tests/redis.test.ts` and show how two Node connections exchange a probe over the mapped host port. The subscriber waits for Redis to confirm the subscription before the publisher sends anything.
3. Show the second test. A temporary TCP endpoint drops the connection so the test can verify failure handling without disturbing the running Redis service.
4. Explain why losing a notification matters. If a gateway misses sequence 83, the saved ball in PostgreSQL will allow replay. The original Day 1 UI used HTTP polling. Milestone 5 consumes this recovery through the socket.

## Day 2, Milestone 2 · Follow ball 83 through a failure

Run `npm run dev`, subscribe with `docker compose exec redis redis-cli SUBSCRIBE match:demo` and compare an incoming sequence with the outbox query in the README. Use `npm run test:outbox` for repeatable fault demonstrations. The numbers below illustrate the algorithm.

**Why save a reminder?** If the process dies after saving 83, the next worker still knows what to announce. Show the trigger in `002_delivery_outbox.sql` and the transaction in `advance()`. A second database connection sees neither the reminder nor the ball before commit. Show the forced rollback test.

**Why does 84 wait?** Open `claim()` in `server/outbox.ts`. First choose the oldest pending sequence for each match. Then check when it is due. The UUID lease lets other workers process other matches while the database releases its row lock. A five-second expiry lets another process recover a crashed attempt.

**What if Redis goes offline?** The scoreboard keeps advancing. The worker records a retry time, using increasing delays and randomness to spread retries. After five fast retries it probes every 15–30 seconds. That reduces outage traffic but can delay the first recovery attempt by almost 30 seconds after Redis returns. Catching up takes additional time. Show the same-worker reconnection test and the separate server restart test.

**Can 83 arrive twice?** Yes. In the failed acknowledgement test, Redis accepts 83 before PostgreSQL can mark it published. The test forces the lease to expire and observes the equivalent of 83, 83, 84. Show the Redis script in `server/publication.ts`. If Redis remembers 84 but PostgreSQL still needs 83, the worker checks its live claim and verifies that Redis has not changed before actually sending 83. A late worker that lost ownership cannot perform this repair.

**How will a fan catch up?** A subscriber that disconnected at 82 can miss 83 entirely. The gateway buffers arrivals while it replays committed balls after 82, then drains the buffer in order. Deduplicate by match and sequence. A successful publication only confirms that Redis accepted the command.

### Local measurement

In the 25 December 2026 full test run, two independent server processes shared an isolated schema and delivered sequences 1–12 in order to one Redis subscriber. A separate single-worker test forced 20 successive deliveries due, waiting for receipt between each. It used the same process's monotonic clock immediately before `advance()` and inside the subscriber callback. Median 73.9 ms, nearest-rank p95 106.1 ms, maximum 197.6 ms. This includes scoring, database work, worker scheduling and Redis. It excludes WebSockets, internet traffic and browser rendering. A 50-fan test is still needed.

## Day 2, Milestone 3 · Demonstrate the public gateway

1. Start the app and open the browser console example from the README. In Network, filter by WS and inspect the `/ws` request. Show HTTP 101 and successive JSON frames on the same connection. The React connection also requests synchronization markers.
2. Reconnect manually with `since=80` after ball 83. Milestone 4 now sends balls 81–83 in place of the temporary Milestone 3 gap frame. Compare them with the HTTP history route.
3. Run `npm run test:gateway`. In `tests/gateway.test.ts`, show the six-spectator test. Redis reports one subscription for the match and the test observes a single recorded-ball query. Closing the last fan releases that subscription.
4. Open `server/live.ts`. Follow one notification through the ordered work queue, PostgreSQL lookup, shared JSON string and socket writes. A duplicate sequence is skipped. A slow spectator loses its socket before the queue grows past the limit.
5. Show the heartbeat and proxy outage tests. One client disables automatic pong responses. A local proxy holds only one test subscriber offline while the outbox publishes. After reconnection the gateway replays the missing ball and sends the next live ball.

### Local gateway measurements · 25 December 2026

The dedicated gateway run used 10 local Node `ws` clients, five on each of two Fastify listeners in one test process. The test marked each delivery due, started a monotonic clock immediately before `advance()` and timed each client message after JSON parsing. It waited for one delivery to reach the clients before starting the next. The path included PostgreSQL, the actual outbox worker, Redis, gateway reads, serialization and loopback WebSockets.

| Dedicated run | Deliveries | Expected | Received | Missing | Duplicate | Out of order | Median  | P95      | Maximum  |
| ------------- | ---------- | -------- | -------- | ------- | --------- | ------------ | ------- | -------- | -------- |
| Initial       | 10         | 100      | 100      | 0       | 0         | 0            | 54.7 ms | 106.7 ms | 118.7 ms |
| Final review  | 10         | 100      | 100      | 0       | 0         | 0            | 57.5 ms | 118.3 ms | 135.2 ms |

The counts are per client and sequence. P95 uses nearest rank across all 100 receipts. A separate test started two independent Node server processes, confirmed two Redis subscriptions and compared the same committed delivery at both clients. The latency run excludes internet routing, TLS, browser rendering and reconnect storms. It cannot establish 50-client or 100,000-fan performance.

### Demonstrate the failure cases

**What if two balls arrive while I join?** The handshake test pauses after reading sequence 0. The existing fan receives balls 1 and 2. The joining fan receives the same two balls, then receives ball 3. Registration checks both the database boundary and the latest verified broadcast. A new fan's boundary cannot hide a delayed notification from earlier fans.

**What if the final lookup stalls?** The test locks the isolated balls table. The gateway times out the read, leaves the fan's cursor at 0 and closes with 1013. After the lock is released, reconnecting from 0 recovers ball 1 without another delivery. Keep the last contiguous sequence locally until the missing history is recovered.

**What if the queue fills?** With the first lookup blocked, the 257th notification interrupts the room. The test observes one ball query, close code 1013 and HTTP 503 for a paused upgrade. A fresh connection receives all 257 balls in three pages. This bounds work and makes the interruption visible.

## Day 2, Milestone 4 · Show an ordered reconnect

Open the [sequence diagram](ARCHITECTURE.md#milestone-4--ordered-websocket-replay). Run `npm run test:replay`. Start with the test that connects to a different gateway after applying ball 100. It checks the complete stored objects for 101–105 and the following live ball 106. Then demonstrate the tests that hold the first historical send and the first buffered send. The existing spectator continues to receive balls during both pauses.

### Seven interview questions

**1. Why use a sequence cursor?**

- **Beginner.** A fan who has processed ball 100 asks for everything after 100. A wide can repeat an over position and a new round starts the score again. The sequence keeps counting.
- **Senior.** The identity is `(matchId, seq)`. Ordering is per match. The server queues only the next contiguous event. The client should apply each identity idempotently and persist its last contiguous applied sequence. Socket writes can be lost after queuing, so retries across connections can repeat events.

**2. What if 106 arrives while history is loading?**

- **Beginner.** Record that the fan needs 106, finish 101–105 and send 106 next.
- **Senior.** Register before the boundary query. Only one writer can advance the cursor. A verified notification raises its target while the writer is busy. Drain through that target, checking again after each await. The final comparison and live transition run in one synchronous turn. Test both the pending upgrade and the drain race.

**3. What happens when Redis sends 104 before 101–103?**

- **Beginner.** Look up the missing balls in the scorebook before showing 104. Later copies of those balls are already covered.
- **Senior.** PostgreSQL verifies 104 and supplies the ordered prefix. The gateway retains a bounded shared buffer of live frames. If 104 has been evicted by the time the writer reaches it, a keyset query still returns the original. Equal in-flight pages are shared across spectators.

**4. What if Redis misses the last ball?**

- **Beginner.** No later ball can reveal the gap. Each gateway checks the saved score for each active match.
- **Senior.** Pub/Sub has no offline queue. The outbox retries publication but cannot prove subscriber receipt. On Redis recovery and every 500 ms while watched, the gateway compares the PostgreSQL head against its verified target. Only one check can be queued or running per match, even during bursts. This costs about two scheduled queries per second per gateway for that match. Timer scheduling and outages can extend recovery.

**5. How can a small send queue handle 5,000 deliveries?**

- **Beginner.** Read one page, pause when the socket backs up and continue when it drains. The queue only needs room for the current writes.
- **Senior.** The composite index seeks past the last sequence. Read at most 128 rows, release the database connection and validate continuity. Pause above 32 KiB, yield every 32 frames and retain the 64 KiB hard cap. For H missed balls, sending takes O(H) work with bounded page memory. Live writes still cost O(F) for F fans.

**6. How do failures stay visible?**

- **Beginner.** A missing page stops the affected fan. The fan can reconnect from the last processed ball. Other viewers can keep watching.
- **Senior.** Replay failures close with 1013. A shared lookup failure or notification queue overflow affects the room. A busy upgrade can get HTTP 503. Cancellation stops future page reads, while in-flight queries finish or time out. Shutdown waits for writers. Show the PostgreSQL lock test and the test with a deliberately absent row.

**7. What happens if 100,000 fans reconnect together?**

- **Beginner.** The gateway has limited places for new handshakes and catch-up work. Clients should spread retries over time.
- **Senior.** A single gateway will hit its admission limits early. Multiple gateways help distribute sockets but can multiply database traffic. This version allows 1,024 pending handshakes, 64 active replay writers and four simultaneous replay queries per gateway. A match-wide gap requiring many writers can cause 1013 for excess spectators. Test TLS, database contention, outbound bandwidth, memory and event-loop delay before raising limits. Client backoff with jitter belongs to later frontend work.

### Local replay measurements · 25 December 2026

Run `npm run test:gateway -- --no-file-parallelism` with the local database and Redis running. Each size used two Node WebSocket clients on a single Fastify listener. An isolated schema contained engine-generated fixtures, and one real publication warmed the publisher before timing. The reconnecting fan requested `since=0`. Its first decoded frame triggered a new delivery through `advance()` and a direct `publishNext()` outbox attempt. This excludes background worker scheduling. Another delivery after catch-up supplied the control.

| Expected | Received | Missing | Duplicates | Out of order | First | Last historical | Next live | Existing fan | Control |
| -------: | -------: | ------: | ---------: | -----------: | ----: | --------------: | --------: | -----------: | ------: |
|       10 |       10 |       0 |          0 |            0 |   5.6 |             5.7 |      29.2 |         23.5 |    20.9 |
|      100 |      100 |       0 |          0 |            0 |   7.5 |             9.2 |      31.0 |         23.3 |    16.1 |
|    1,000 |    1,000 |       0 |          0 |            0 |   9.1 |            58.5 |      58.5 |         18.2 |    22.3 |
|    5,000 |    5,000 |       0 |          0 |            0 |   7.4 |           210.7 |     210.7 |         29.7 |    20.5 |

All times are milliseconds. The first three timers start before opening the replay socket and stop after parsing the indicated message. Next live includes waiting for the generated ball. Equal rounded times indicate adjacent receipts. Existing fan and control start immediately before the respective `advance()` calls. In the two larger cases, the existing fan received the new delivery before catch-up completed. The smaller replays finished first. Each row is a single local observation. Differences from the control cannot establish a general performance penalty.

Separately, the ordinary live test used the background worker, ten local clients and two gateway listeners in one process. All 100 expected messages arrived with no missing, duplicate or out-of-order deliveries. Median latency was 81.3 ms, p95 110.6 ms and maximum 123.3 ms. The independent two-process test also moved a spectator from one server to the other and verified replay there. No timing claim applies to that test or to production.

## Day 2 · End-to-end demonstration

1. In the browser network panel, reload the page. Show the snapshot sequence, the matching `since` in the socket URL and `krikbuzz.v1`. Wait for several deliveries while switching views. Point out the absence of recurring match requests.
2. Go offline, observe the retained score, wait for three or more deliveries and go online. Inspect replayed ball sequences and the final `synced` frame. The recovery count is measured from applied balls. The current score can move again immediately.
3. Open `tests/fan.e2e.ts` to demonstrate a captured HTTP response held while the database advances. Show how the browser restores the prefix even during first load. The integration tests also exercise a real gateway restart and client fault injection.
4. Open `benchmarks/live.json` beside [PERFORMANCE.md](PERFORMANCE.md). Explain the connection barrier, the client receipt timestamp, the isolated PostgreSQL history and why every latency sample matters. Separate the healthy run from fault injection and the optional capacity stages.

### Fifteen walkthrough questions

**1. Why start with HTTP?**

**Simple.** It gives us the complete scoreboard immediately. **Engineering.** The snapshot includes a sequence boundary. A single query gives the score and recent events from a consistent view, then ordered replay covers subsequent commits.

**2. Can a delivery disappear while the browser connects?**

**Simple.** The server keeps permanent ball history. **Engineering.** The socket supplies the snapshot cursor. The gateway subscribes and registers a pending spectator before reading the committed boundary, then drains arrivals in order.

**3. Why distinguish connected from live?**

**Simple.** An open socket can still have hundreds of balls left to send. **Engineering.** Clients requesting `krikbuzz.v1` wait for a `synced` control frame with the same sequence as their applied model. The default contract stays ball-only.

**4. How does React prevent duplicate sockets?**

**Simple.** One component owns the connection for every match view. **Engineering.** The root effect defers startup, aborts obsolete fetches, removes listeners and timers and closes the previous socket. Strict Mode can dispose its first setup before the scheduled connection starts.

**5. Why share the engine?**

**Simple.** Both sides should agree on what a wide, free hit or wicket means. **Engineering.** The server generates outcomes. The deterministic transition reconstructs batting, bowling and innings state in both runtimes. The client checks recorded event fields before advancing and requests a fresh snapshot on disagreement.

**6. How do you stop a duplicate from adding runs twice?**

**Simple.** Remember the last ball successfully applied. **Engineering.** Event identity is match and sequence. Ignore covered events. A jump restarts recovery from the contiguous cursor. A server send cannot prove the client applied an event.

**7. What happens after a 1013 close?**

**Simple.** Keep the score visible and retry after a short delay. **Engineering.** The upper retry delay doubles from 500 ms to 15 seconds. A randomized delay in the upper half of that interval spreads retries. Recovery starts at the applied cursor.

**8. What if everybody reconnects together?**

**Simple.** Thousands of identical retries can overwhelm the system. **Engineering.** Jitter spreads demand. Each gateway bounds pending upgrades, concurrent writers and page queries. Identical in-flight history requests can share work. Overload is explicit through 503 or 1013.

**9. What protects a slow fan and everyone else?**

**Simple.** Pause catch-up when that connection is backed up. **Engineering.** Replay checks the 32 KiB allowance before each write. Other fans continue independently. A persistent stall or the 64 KiB hard send limit interrupts the affected stream.

**10. How do you handle a very long replay in the browser?**

**Simple.** Compute each ball in order and show the result when caught up. **Engineering.** Each WebSocket message is a browser task. The hook advances its private validated snapshot with a bounded recent list. It avoids a component render and screen-reader announcement per historical ball.

**11. Why can Redis lose the last ball?**

**Simple.** Pub/Sub has no inbox for disconnected listeners. **Engineering.** Checks on subscriber recovery and an idle match-level timer compare the gateway target to PostgreSQL. Delayed Redis retries get deduplicated. The fallback can exceed one second.

**12. How do you know the load test is fair?**

**Simple.** We count every expected fan and ball. **Engineering.** Two independent processes share a schema and channel. The primary simulator runs continuously without waiting for client receipts. Compare the complete received payloads with independently queried committed rows and reject missing, duplicate, reordered or late messages.

**13. How are latency and percentiles calculated?**

**Simple.** Measure from when the database records a ball until the client receives it. **Engineering.** Estimate clock offset from round-trip midpoint samples. P95 and p99 are nearest ranks in sorted receipts. The maximum is the single slowest receipt. A strict per-receipt deadline requires inspecting that maximum.

**14. How do database pooling and event-loop delay affect a fan?**

**Simple.** A busy database or blocked server makes updates wait. **Engineering.** Pool connections are reused and released before socket waits. Replay admission protects ordinary queries. The loop histogram measures timer scheduling delay at 10 ms resolution. It includes sampling overhead and is separate from delivery latency.

**15. What would you change for 100,000 fans?**

**Simple.** Split spectators across machines and measure the limits under real traffic. **Engineering.** A WebSocket-aware balancer distributes long-lived connections. Budget TLS, file descriptors, per-socket memory, bandwidth and event-loop time. Additional gateways multiply Redis subscriptions and verification reads. Measure reconnect bursts, hot matches and database saturation independently before selecting a fleet size.

### Combined review checklist

- Confirm plain WebSocket clients receive only balls and the React subprotocol reports actual synchronization.
- Inspect a browser network trace across navigation, offline recovery, tab restoration and a full refresh.
- Compare the detailed scorecard, free hits, targets, required rate and delivery history before and after a round transition.
- Confirm only temporary schemas, Redis namespaces and loopback ports are used by the load tools.
- Compare the saved healthy, recovery and capacity reports against the documented commands and deadlines.
- Keep the browser integration and load harness changes separate when approving the next two commits.

## Day 3, Milestone 1 · Race the scorer

Run `npm test -- tests/predictions.test.ts --reporter=verbose` with Docker services up. Open `tests/predictions.test.ts` and show the three blocked inserts. All three have reached the insert while the scorer waits. Release the barrier and point to two winners, one duplicate and the locked window. Then show the inverse test with COMMIT and ROLLBACK. The forced commit failure intentionally produces an API error log. The test checks a generic 500 response and zero stored picks.

Follow the [lock diagram](ARCHITECTURE.md#day-3-milestone-1--prediction-admission). Explain the decision in everyday language first, then show the mechanism in SQL or TypeScript.

1. **Why a unique constraint?** Two tabs can both see an empty slot. The composite primary key lets PostgreSQL arbitrate simultaneous inserts across every backend.
2. **What is a race condition?** The answer changes depending on which operation runs first. A separate eligibility check followed by an unlocked insert would allow a delivery to commit in between.
3. **What if two tabs pick different buckets?** One pick wins and cannot be replaced. The conflicting insert returns 409 with the stored receipt, scoped by the verified account.
4. **Can a fan wait to see the first ball?** A visible ball already has a closed window. The snapshot trigger runs before commit, and WebSocket gateways verify committed history. A reply can arrive late even if admission won earlier.
5. **Why does a wide count?** The fan has already learned part of the score. The stored event identifies the new over even when the legal count is unchanged.
6. **Why include the round?** The demo repeats the same overs. Round and innings distinguish each occurrence, while delivery sequences continue increasing.
7. **Why PostgreSQL over an in-memory flag?** A local flag disappears on restart. Window rows survive restarts and PostgreSQL coordinates shared admission locks with conflicting updates.
8. **How do two servers agree?** Both use the same database. Show the real two-process HTTP test, including different buckets for one fan, a restart and the next WebSocket delivery.
9. **What rolls back?** A failed prediction leaves the slot available. Failed scoring restores the prior snapshot and offer, removing the ball and its outbox entry together.
10. **What happens at 100,000 simultaneous submissions?** Requests can queue for database connections, then contend on window locks, indexes and durable writes. Measure scoring delays and pool waits under realistic bursts before choosing capacity or rate limits.

## Resume in the VS Code extension

Open this project folder, select the local workspace in Codex and begin a new conversation with the following prompt.

> Read README.md, ARCHITECTURE.md, WALKTHROUGH.md and git log. Explain Day 1 to me using a single delivery and ask me to predict what happens on a wide. Before changing anything, summarize which Round 2 features remain. For Day 2, preserve the existing HTTP contracts and increasing sequence across demo rounds. Explain each change, add a test and make a meaningful commit after verification.

## Day 3, Milestone 2 · Explain settlement

1. **How do we calculate the total?** Sum each stored team-runs field from the first delivery through the finishing sequence, checking the match, round, innings, over and count.
2. **What about extras and partial overs?** Runs already include penalties and byes. Settle a started over on innings completion and leave never-started picks void.
3. **What is idempotency?** Running the same work again leaves the same awards.
4. **Why no double points?** A unique prediction identity permits one award, including an explicit zero for an incorrect pick.
5. **What if a worker crashes?** PostgreSQL rolls back its unfinished page. Another worker resumes from the last committed cursor.
6. **How do servers coordinate?** A row lock protects each job. Other workers skip it and can settle another over.
7. **Why asynchronous work?** Scoring thousands of fans inside the delivery transaction would delay the next ball and publication.
8. **Why PostgreSQL?** It durably stores deliveries, predictions, job progress and award history together. Redis notifications can be missed.

## Day 3, Milestone 3 · Show the public board

9. **How are ties scored?** SQL RANK gives equal totals the same rank and skips the next place. A private UUID stabilizes display order.
10. **How do gateways agree?** Each checks the same committed settlement revision and broadcasts a bounded public snapshot to v2 sockets.
11. **What if Redis misses an event?** A shared database probe catches even the final change. The mixed test holds back outbox publication for an over.
12. **How does an offline fan recover?** Reconnect for a fresh public board and fetch authenticated state from the database.
13. **How are stale updates rejected?** Compare the round and completed-over count in that order. Keep those numbers independent of the ball cursor.
14. **What about ordinary WebSockets?** Extra data requires v2 opt-in. The compatibility test observes plain, v1 and v2 sockets together.
15. **What breaks at 100,000 fans?** Database writes, ranking sorts, private reads and network fan-out need separate measurements. One public board per gateway limits duplicate work.

## Day 3, Milestone 4 · Demonstrate a fan journey

Open Predict, show the target, choose a bucket, sign in and submit explicitly. Reload to recover the saved receipt. Show a wide locking the pick before the legal count advances. In the browser tests point to three signed-in spectators, a disconnected winner and two other outcomes. Explain why a missing response triggers a private receipt lookup instead of another POST. Show the rank tie at 320 px and compare a v2 leaderboard frame with a ball frame. Only the latter advances the delivery cursor.

## Day 3 · Recovery demonstration

Use the [Windows review commands](docs/review.md#predictions) and the [measured results](PERFORMANCE.md#day-3--predictions-and-standings). The reproducible walkthrough lives in [fan.e2e.ts](tests/fan.e2e.ts). It drives actual browser sessions with controlled cricket events.

1. Show `review-mobile-offer.png`. At 57/1 after 9.0 legal overs, the wide already started over 10. **This over** shows the extra. The next available pick is over 11. Use Tab and Space to select a bucket and show the enabled submit button and acceptance feedback. Refresh once to prove the pick was saved.
2. In the two-fan test, choose 0–5 in each account. A no-ball starts over 11 and closes the window. The late request from a third account gets 409. Take one fan offline, finish the over with six dots and settle. The remaining spectator sees the tie.
3. Restore connectivity. The fixture routes the reconnect to the second process, preserving `/ws?matchId=demo&since=62`. It leaves HTTP on the original origin. Both fans reach 58/1 at 11.0, #1 and 10 points without another reload. Show `review-mobile-over12.png`. Submit for over 12, then start it with a no-ball. Check the new lock and offer for 13. Move to round 2 and inject a delayed round 1 board with version 40.
4. Compare `review-mobile-standings.png` and `review-desktop-standings.png` from the separate three-fan test. Show +10, +3 and 0. Show the tied second page at 320 px. A lost POST response triggers a read. A delayed private response after switching accounts must leave the next fan unranked with no inherited receipt.

### A 90-second explanation

A wide illustrates the whole design. It changes team runs and gets a delivery sequence even when the legal over counter stays still. That first recorded delivery closes the prediction window. Fans can submit together because they share a lock on the open window. The scorer needs a conflicting update, so PostgreSQL settles a race at the cutoff.

At over completion the scorer leaves a job. Workers read the recorded team runs, award 10 for an exact bucket, 3 for a neighbour and 0 for a miss. A started over counts even if the innings ends early. An unopened over is void. Workers save awards and progress together, up to 256 fans at a time. A unique key makes retries safe. Readers only count completed jobs, so nobody sees half a result.

Redis tells both gateways about committed balls. A returning browser resumes from its last delivery sequence using database history. The v2 public board has its own round and version. Private receipts and personal rank require authenticated HTTP.

In our complete mixed run all 10,000 local ball callbacks matched. The slowest took about 240 ms. Personal rank could take two seconds after settlement. We saw 1,200 private ranking queries across two gateways. That is where I would investigate database scaling first. The deployed link still needs an external test.

### Follow-up questions

1. **Could two requests beat the deadline?** [Admission](server/predictions.ts) uses a shared window lock. Other fans can join it. A unique prediction key chooses one winner per fan. A scorer that gets the conflicting lock first closes the window before a waiting request rechecks it.
2. **Why test 256 and 257?** [Settlement](server/settlement.ts) finishes on a short page. Exactly 256 needs an empty check. With 257, the second worker resumes after the first 256. Progress and awards commit together and the award key rejects repeats.
3. **Why can't a partially scored fan see their points?** Both the receipt and [ranking query](server/leaderboard.ts) require completed jobs. SQL RANK gives ties equal positions while private UUID ordering stabilizes pages.
4. **Does a board update change replay?** [The client](web/useMatch.ts) keeps board revision separate. Plain sockets receive balls, v1 adds synchronization and v2 also carries public standings. Only validated balls advance the cursor. A periodic shared database check repairs a missed board change.
5. **What would you test first at 100,000 fans?** Measure pool queues and repeated per-account ranking work under synchronized bursts. Compare revision snapshots or indexed totals. Also test socket memory, egress and reconnect rates through the actual deployment. The laptop result cannot establish that capacity.

## Day 4 · Demonstrate moderated fan chat

Use the [PowerShell checks](docs/review.md#chat-and-recovery) with the deterministic test adapter for a quota-free demonstration. The two signed-in browser contexts send chat traffic via different gateways. Show the public messages, a Hindi post, offline catch-up, a rejected message and the score advancing after an injected outage. Then show the sixth-attempt countdown and a lost response. An explicit retry uses the same key. No pending draft appears on another fan's screen.

### 90-second explanation

A fan can watch chat without signing in. To post, they send text and authenticate over HTTP. The server resolves the account and displays a match-specific alias. The limit follows the fan across gateways. PostgreSQL locks one small row and uses its own clock to count the last ten seconds. Five attempts fit.

We catch some targeted insults locally. A message still needs a clear allow verdict from Llama Guard before storage. The provider sees only the message. We release database connections before waiting, limit concurrent calls and share a daily request budget. If moderation fails, posting pauses and cricket continues.

After approval the server locks the chat counter for that match. The message and sequence commit together. Redis tells gateways to check the database. A periodic check repairs a lost final notification, even if the room goes quiet. Reconnecting fans resume from their last chat sequence. The score and leaderboard use independent state.

I used AI assistance to develop the adapter, stress cases and recovery tests. The local run used two gateway processes and an offline moderator. All 1,500 ball callbacks and 288 chat callbacks matched. I would verify the real model on labeled multilingual examples and test the deployed network before making production claims.

### Five deeper questions

1. **Why a rolling limit?** A fixed bucket admits bursts on both sides of a boundary. Migration 006 counts the open-left ten-second window under a row lock. Equal timestamps still represent distinct attempts.
2. **What if Cloudflare returns HTTP 200 with an ambiguous result?** [The adapter](server/moderation.ts) requires a successful envelope and explicit verdict. Malformed or contradictory results produce 503. Provider throttling triggers a shared cooldown. The fan's 429 has a separate Retry-After.
3. **Why serialize chat commits?** Allocations can complete out of order. A transactional per-match counter prevents readers skipping a lower sequence still in progress. Approval happens before the lock.
4. **Can retries double-post?** [The API](server/chat.ts) checks the account, match and key again under the lock. The browser renders only committed history and contiguous frames. After an uncertain response the fan chooses whether to retry. The client never automatically resends.
5. **What breaks first at 100,000 fans?** For writers test inference capacity, cost, the shared reservation row and per-match contention. For viewers test egress, replay reads, buffer memory and event-loop delay. One subscriber per active gateway and room reduces Redis work. Delivery still requires one write per reader.

## Day 4 · Show the evidence

Start as a guest. Disconnect the browser while the simulator continues, reconnect, then expand the recovered interval. Ask which over cost Australia the most. Show the difference between a legal position and a delivery sequence on a wide. Inspect the over while another ball arrives. Return to live and ask about speed. The honest answer is that the simulator never measured it. At the break, follow each highlight back to a frozen innings. Distinguish Scorebook, Fixture and validated Workers AI.

For a 20-minute walkthrough, budget three minutes for the fan journey, four for the score transaction and replay, three for predictions and standings, three for chat safety, four for model boundaries and evidence, and three for measurements, AI assistance and limitations. Judge against the competition rubric separately from internal milestone numbers.

1. **Why can a model outage leave the feed live?** The ball, outbox and work item commit together. Only the worker waits on generation. The scorebook is immediate.
2. **What stops an old response from winning?** The writer updates only an unexpired claim. A prompt version on a pending job records that the attempt was reserved. A new worker falls back instead of repeating an uncertain request.
3. **How do you prevent a believable wrong answer?** Require agreement on the full question and typed plan. The server computes all runs, wickets and names from a verified book. A refusal is preferable to guessing.
4. **Why can a wide end the chase?** It adds a team run without advancing the legal count. A final score trigger freezes the target crossing immediately.
5. **What does a local load test miss?** It exercises real storage, sockets and independent gateways. The external model, mobile radio, public TLS proxy and regional latency still need separate verification.

### After Day 5 implementation

Schedule the cross-product polish pass before submission. Compare the public release candidate with the competition brief on a real phone, verify guest and signed-in flows, reconnect across boundaries, all five tabs, accessibility, error handling, budgets and evidence links. Capture comparable before and after screenshots and rerun acceptance checks. Keep deployment and publishing subject to owner review.

### Recap layout and input review

At 768 CSS pixels, inherited wrapping let a flex item split 26 across two lines. Reserve the numeral's intrinsic width and allow the label to wrap. The browser test measures actual text rectangles after fonts load. Compare the local before and after screenshots in `playwright-report/day4-fixes/`. At 320 CSS pixels the layout exercises equivalent reflow to 640 pixels at 200% zoom.

The question field grows with content on supporting browsers and otherwise provides a resizable multiline field. Its bounded height leaves room for the Ask button. Enter submits outside composition, Shift+Enter adds a line, and keyboard focus remains visible. Verify a physical Hindi keyboard and its suggestion strip separately.
