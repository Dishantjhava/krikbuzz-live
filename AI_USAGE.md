# AI usage log

## Day 1 · Retrospective

The original README credits Codex with planning, implementation, tests, documentation and debugging. OpenAI image generation supplied the stadium illustration. This entry summarizes that record. The simulator and delivery labels use rules.

## Day 2 · Milestone 1 · 2026-12-24

Dishant approved the overall realtime direction and limited this step to baseline verification and Redis infrastructure. Codex inspected the eight commits, checked local tracking and ran the existing tests before editing. Dishant requested a review before any commit.

Codex added local Redis, a health check, client configuration, dependencies and tests. A fallback URL allows existing Day 1 environments to work unchanged. A temporary TCP endpoint simulates a dropped connection without stopping Redis. A random test channel isolates the Pub/Sub probe from match events.

The sandbox blocked Docker and Vite initially. The checks ran with additional access. Playwright's bundled browser was missing, so both browser runs used installed Chrome via `CHROMIUM_PATH`.

| Local verification        | Before   | After     |
| ------------------------- | -------- | --------- |
| Vitest                    | 9 passed | 11 passed |
| Playwright                | 2 passed | 2 passed  |
| TypeScript and Vite build | Passed   | Passed    |

Setup preserved the existing environment file and PostgreSQL container. The running demo advanced during verification. A read-only query found all 781 original sequence numbers and a contiguous history through 1,787 at the time of the check.

The Redis tests exercise infrastructure only. Live match publication, WebSockets, recovery and load testing remain future work. No realtime latency or capacity was measured.

## Day 2 · Milestone 2 · 24–25 December 2026 IST

Dishant approved Milestone 1 and requested transactional publication, failure testing and an explanation before coding. Codex proposed an insert trigger, short database leases and duplicate-tolerant publication. It implemented the migration, worker, Redis sequence check, lifecycle handling, tests and documentation. The existing development server applied the new migration automatically. The original migration, credentials and HTTP frontend were left in place.

Codex replaced a test helper that required a newer TypeScript library target and verified the project with its original settings. Tests used isolated schemas, channels and child processes. Redis unavailability was simulated with a local endpoint that dropped connections. The shared Redis service stayed up. A forced database acknowledgement failure produced sequences 1, 1, 2. Two independent server processes passed an ordered 12-event test.

The local full run passed 23 Vitest tests, the TypeScript and Vite build and two Playwright tests using installed Chrome. The 20-sample generation-to-Redis measurement and its limits are in the walkthrough. Dishant reserved review and commit approval. WebSocket delivery and fan load testing remain outside this milestone.

### Final review · 25 December 2026 IST

Dishant approved the architecture and authorized one local commit after verification. Codex found that an inconsistent higher Redis sequence could stall a match indefinitely. The fix verifies the current PostgreSQL head and lease, compares the observed Redis value again and requires a real publication before acknowledgement. Five new test cases cover subscriber counts, lost or inconsistent state, a competing Redis write and late success and failure from superseded workers.

The first review run exposed a race between the two running simulators and the test's own writer. Codex changed the process tests to schedule due ticks and observe committed sequences. Both process tests passed in isolation and again in the full run. The final run passed 28 Vitest tests, TypeScript, the production build and two Chrome tests. The recovery delay trade-off is documented in the architecture and walkthrough.

## Day 2 · Milestone 3 · 25 December 2026 IST

Dishant requested only a live native gateway and reserved commit approval. Codex inspected the clean ten-commit baseline and verified 28 Vitest tests, two Playwright tests and the production build. Codex added Fastify upgrade handling, match-specific Redis subscribers, committed-event checks, gap notices, bounded sends, heartbeats, cleanup, a Vite proxy and integration tests. React polling, the transactional outbox and the migration history remained unchanged.

An initial disconnect test raced an immediate Redis reconnect. Codex replaced that timing assumption with a controlled local TCP proxy that holds the subscriber offline during publication. A separate slow-client test simulates a full server buffer on a real socket. The dedicated 14-test gateway run observed 100 of 100 expected local deliveries across ten clients. The walkthrough records timings and limitations. The full run passed 42 Vitest tests, TypeScript, the Vite build and two Playwright tests with installed Chrome. A separate smoke check received a gap and the following ball through both Vite and Fastify. Ordered replay, React integration and the 50-client run remain future work.

### Milestone 3 final review · 25 December 2026

Dishant approved the architecture and requested a final review before a local commit. Codex checked handshake races, bounded verification reads, rejected upgrades into interrupted rooms, made failure reasons explicit, reduced redundant reads and updated shutdown to wait for active work. Five new regression tests cover joining during fan-out, delayed notifications for existing fans, a blocked final lookup, queue overflow and shutdown with a pending upgrade.

The dedicated gateway suite passed 19 tests. Ten clients on two listeners in one process received all 100 expected messages with no missing, duplicate or out-of-order deliveries. Median latency was 57.5 ms, p95 118.3 ms and maximum 135.2 ms. A separate two-process test verified delivery to both servers. The full run passed 47 Vitest tests, TypeScript, the production build and two Playwright tests. These local checks leave ordered replay and competition load testing for later milestones.

## Day 2, Milestone 4 · Ordered replay and automatic gap recovery · 25 December 2026

Dishant requested server-side replay only and reserved commit approval. Codex verified the clean 11-commit baseline and ran 47 Vitest and two browser tests before editing. Codex reviewed the outbox, subscriber lifecycle, permanent history, upgrade flow and tests. The chosen design uses a pending registration before the database boundary, one writer per recovering spectator, shared bounded live frames, keyset pages and a periodic match-level head check. React polling, migrations, simulator and outbox implementation remain unchanged.

Codex implemented the gateway changes, extracted shared test setup, updated the former gap assertions to compare actual balls and added 18 replay tests. Controlled pauses exercise arrivals during replay and draining. Tests also cover overlapping snapshots, Redis loss during replay, independent server handoff, PostgreSQL timeout, cache eviction, cancellation, missing rows, pressure and shutdown. The backpressure and admission tests simulate queue and capacity conditions. Database, Redis and WebSocket integration tests use local services and temporary data.

The first timing comparison included Redis connection startup in the existing spectator's first sample. Codex added a warm-up before the timed probes. The walkthrough reports one subsequent serial run with 6,110 of 6,110 historical deliveries across four sizes and no observed ordering, duplicate or missing events. The full regression run passed 65 Vitest tests, TypeScript, the Vite production build and two Playwright tests using installed Chrome. These measurements do not establish production capacity. Browser WebSocket integration and the competition load test remain future milestones.

### Milestone 4 final review and publication · 25 December 2026

Dishant authorized one Milestone 4 commit and a normal push to GitHub. Codex reviewed the tracked and untracked changes, verified the 65 Vitest and two browser tests, TypeScript, build, formatting, Git state and outgoing files. GitHub main was at Milestone 2. The fast-forward to `33c5a8d` included the existing Milestone 3 parent. A fresh fetch matched local HEAD, origin/main and FETCH_HEAD. No history was rewritten.

## Day 2, Milestone 5 · React WebSocket integration · 25 December 2026

Dishant requested continuous implementation of Milestones 5 and 6 with a combined review before either commit. Codex replaced the one-second match refresh with a root connection hook and moved the deterministic scoring transition into a shared module. Node still chooses random outcomes. The browser compares each reconstructed delivery with its recorded fields, retries gaps from the last applied sequence and reloads the snapshot on a mismatch. The opt-in `krikbuzz.v1` markers distinguish a connected socket from a caught-up score while preserving ball-only clients.

Codex added status feedback, retry controls, required rate, free-hit feedback, reading-position preservation, bounded recent events and one render at replay completion. Tests cover interrupted handshakes, offline cycles, a restarted gateway, navigation, reload, cleanup, auth, responsive layouts, innings and round transitions. Browser tests inject a duplicate, an inconsistent score and a synthetic 1013 close. A real PostgreSQL history of 1,000 additional balls exercises the browser render path. An initial type check found an implicitly typed event array in that test. Codex typed it as `Ball[]` and reran the checks.

## Day 2, Milestone 6 · Local load and failure verification · 25 December 2026

Codex built loopback-only tools with isolated database schemas, namespaced Redis channels, two independent Node workers and actual client receipt timestamps. The primary run used the normal simulator cadence for 200 balls, checked clock offsets and compared every frame with committed history. All 10,000 receipts arrived in order. The highest corrected latency was 193.88 ms. Host free memory dipped to 399 MiB. Secondary capacity runs were kept separate and protected with a memory guard.

Controlled tests used local Redis proxies, a paused writer, a paused reader, reconnect groups, an application restart and a cross-gateway round transition. They observed all 13,200 expected receipts. The optional 100, 250, 500 and 1,000-client stages each ran for ten deliveries. The combined regression run passed 70 Vitest and seven Playwright tests plus TypeScript and the production build. See [PERFORMANCE.md](PERFORMANCE.md) and the sanitized JSON reports for timing boundaries and limitations. The deployed link is untested. No external traffic test or Day 3 feature was requested or implemented.

## Day 3, Milestone 1 · Prediction admission · 26 December 2026 IST

Dishant requested persistent predictions, a strict authenticated API and transactional locking, with human review before staging. Codex inspected the clean 14-commit baseline at `4abdea4`, verified 70 Vitest and seven browser tests, and proposed shared admission locks with conflicting score updates. Codex wrote migration 003, the Fastify route, documentation and 14 tests. The optional round header guards stale requests without changing the required body. Settlement, points, leaderboards and UI remain future work.

An outbox fixture imported a score before its history. Codex adjusted initialization to leave that match unavailable and added regression coverage. Codex also corrected a test that sent an undefined header instead of omitting it. The upgrade test used 2,407 deliveries. Controlled PostgreSQL barriers covered both race orders and rollbacks. The focused two-process loopback run issued 30 concurrent HTTP requests across 20 accounts. All responses arrived in 164.95 ms from burst start, with 20 acceptances, ten duplicate conflicts and 20 distinct stored picks. This excludes signup and worker startup. No capacity claim follows from this sample.

The complete Vitest run passed 84 tests, and TypeScript and the production build passed. One browser fixture teardown timed out during the corrupted-score test. Three unchanged repetitions and the full seven-test Playwright rerun passed. The cause was not reproduced. Tests used isolated schemas and left the Day 2 benchmark files unchanged.

Dishant verified migration 003, window behaviour, round isolation, the deliberate rollback and all 14 tests locally. His two-process check recorded 20 accepted and ten duplicate responses in 168.72 ms. He authorized separate local commits for Milestones 1–4 and reserved push approval.

## Day 3, Milestone 2 · Settlement

Dishant authorized sequential local commits. Codex added the durable over queue, 256-pick worker, award history, startup recovery and isolated tests. The tests cover the scoring matrix, extras, final and interrupted overs, upgrade, concurrency, forced failure and replaying a completed job. No Day 2 benchmark was regenerated.

## Day 3, Milestone 3 · Standings

Codex derived versioned rankings from completed awards, added the public HTTP route and opted-in shared WebSocket feed, and extended the isolated worker to run settlement. The mixed scenario uses two independent processes, real signup, four socket streams, deterministic deliveries, retry, replay, process restart and missed notifications.

## Day 3, Milestone 4 · Browser experience

Codex integrated the existing account dialog and scoreboard with a Predict tab, guarded submissions, private receipt recovery, outcome history and a paged live board. Codex added the user-history index and Playwright fixtures with deterministic cricket outcomes, signed-in browser contexts, simulated lost responses and offline recovery. Review screenshots use test fans and are kept outside tracked files. Dishant reserved combined review and push approval.

Before the combined run, the closure check passed 14 prediction tests, the settlement check passed 43 tests, and the standings check passed 52 tests. These groups overlap. Each build passed. Four focused Chrome scenarios passed after the UI review, including 320–1440 px checks, tied pagination and the lost-response flow.

## Day 3, Milestone 5 · Mixed load and checkpoint recovery · 26 December 2026 IST

Dishant reported a successful manual prediction check and requested separate evidence for live balls, awards and standings. Codex inspected the scorer, admission trigger, worker, browser and gateway, extended the isolated two-process harness and added independent scoring, ordering and latency checks. Long runs are opt-in. The driver uses test signups, normal authorization and disposable schemas. The browser test measures a frame following a DOM change and holds private responses across an account switch.

The original baseline at b6e1d77 passed 99 Vitest and 11 Playwright tests locally. The plain run and controlled batch tests passed. The first mixed run stopped at 117 deliveries with 167 MiB free, a 164,214 ms generation gap and a clock discontinuity. Windows recorded sleep and resume. Codex retained the failure, summarized the repeated clock flags by client and sequence range and requested temporary sleep prevention for a fresh full run. No deadline, memory threshold or application behavior was changed.

The full repeat passed with 10,000 of 10,000 matching callbacks. The deliberate failure after a committed ball returned exit code 1 and left no schema, subscriptions or watermark. Focused verification passed 34 Vitest tests, the build and the account-switch Chrome scenario. Codex added JSON formatting after measurement and checked parsed data equality. The reports record the uncommitted source at run time. Only local behavior was measured.

## Day 3 · Shutdown correction during integration review

The first integration run passed 102 Vitest tests but two of 13 Chrome tests timed out during server restart or teardown. Codex repeated both scenarios four times, reproduced a stall and observed an open connection with no bytes read or written after WebSocket shutdown. A focused TCP regression failed on the original server. Codex changed Fastify shutdown to release unused preconnections while preserving active HTTP responses. The regression, related gateway and replay checks passed (39 tests) and both affected browser scenarios passed four consecutive repetitions each. No timeouts were extended. The M5 load results precede this lifecycle fix.

## Day 3, Milestone 6 · Integration and walkthrough · 26 December 2026 IST

Codex reviewed the existing admission, settlement, migration, replay and privacy checks. It extended Playwright to route a real v2 reconnect to a second process on loopback while keeping authenticated HTTP on the original origin. The fixture controls deliveries and settlement. It checks tied users, a third fan's late submission, an offline award, a first-delivery no-ball, a delayed old-round frame and the opening-wide screenshots. The two focused browser checks passed. The separate account-switch fixture delays private HTTP responses after they arrive.

Codex wrote the reproduction instructions, measurement boundaries, limitations and interview prompts. Review images stay in ignored output. The only runtime change was the separately committed shutdown correction. Roles, design and migrations stayed unchanged. Dishant's earlier manual check is separate from this automated evidence. Push and deployed-link verification remain pending.

Final local checks passed 103 Vitest tests across 13 files, all 13 Playwright tests, type checking, Vite build and Prettier. Codex inspected four review screenshots, verified the original Day 2 benchmark hashes and observed zero isolated PostgreSQL schemas, temporary Redis channels or test watermarks after the suite. Both Compose services were healthy.

## Day 4 · Milestone 1 · Moderated chat

Codex verified the 711137a baseline with 103 Vitest and 13 Playwright tests. It checked the Cloudflare model contract and linked schema, implemented authenticated posting, public paged history, a database-clock rolling limit, a shared budget and strict classification. Test workers use an injected deterministic moderator. The focused API, chat and prediction run passed 21 tests including simultaneous cross-process requests. Credential presence was checked without reading values into the report. Available free quota and billing could not be established, so no live model inference was run.

## Day 4 · Milestone 2 · Live chat

Codex extended the existing upgrade handler with a separate chat cursor, shared room reads, Redis hints and database repair. The isolated tests use two processes, a loopback Redis proxy, delayed and rolled-back writes, dropped and repeated notifications, a paused join and a simulated full output buffer on one real socket. A TypeScript cleanup callback mismatch was corrected. A parallel run hit the existing free-memory guard during signup. With one Vitest worker the production build and 48 focused tests passed, retaining independent gateways and simultaneous requests.

## Day 4 · Milestone 3 · Mobile integration and mixed traffic

Codex added the Chat tab, bounded history, private composer, manual idempotent retries and cross-gateway browser tests. The test routes one browser's sockets and chat HTTP through the second process. Local Chrome checks cover offline catch-up, account changes, scroll anchoring, keyboard composition and six viewport widths. Codex inspected the 390 and 1440 px screenshots saved outside tracked source.

Codex ran the separate 30-delivery workload on two Node gateways. All 1,500 ball callbacks and 288 chat receipts matched. The full-buffer socket used an injected buffered amount on a real connection. Slow inference, block and outage cases also used deterministic fixtures. The Cloudflare smoke command was left unrun because free quota and billing status could not be confirmed. No live moderation accuracy or internet performance is claimed.

Final integration passed 111 Vitest tests with one worker, 16 Playwright tests, type checking and production build. The initial formatting check flagged the new performance table. The test schemas, Redis channels and watermarks were absent after cleanup. All nine previous reports and existing migrations were preserved. Human review and push remain separate.

## Day 4 · Delivery lines

Codex implemented and tested migration 007, the worker, provider boundary and feed. A review removed unsupported dismissal and free-hit wording. Local fixtures cover valid and invented lines, expired ownership, rollback, reconnect and shutdown. No generation calls were made. Separately, Dishant previously observed two synthetic moderation decisions matching expectations with HTTP 200 at 1300 and 270 ms, migration 006 applied and eight chat tests passing. Those observations cover moderation only.

## Day 4 · Ask and evidence

Codex used the supplied mobile and desktop layouts as references, wired React to recorded balls and added a strict plan boundary with local doubles. No scripted reference results ship. The first browser expectation counted the fixture wide twice. Its 57/1 already included that wide, so three sixes and a four take the live total to 79/1. The pinned over still includes all seven deliveries.

## Day 4 · Innings replay

Codex wired the final score trigger, verified fact selection, history selector and linked evidence. Tests cover the exact finish without a successor, a stale lease, replay after rollover, malformed ID lists and provider failure. A deterministic provider selected test IDs. Genuine model quality and latency remain unmeasured.

## Day 4 · Integration and review

Codex extended the existing independent-process harness, added offline fixture timing, smoke tooling and a bounded recovery breakdown, and checked the public Cloudflare documentation. The benchmark uses deterministic delays. All live generation candidates remain unverified. No billing-sensitive smoke was run. The design references remain outside Git. The optional recovery breakdown uses only validated replay events, separates rounds and innings and suppresses partial ranges. Human review, live billing approval and public-link validation are separate steps.

The mixed run matched 10,000 score callbacks and 10,000 commentary observations from 200 fixture lines. Fault recovery without a final hint took 1,734.64 ms. The 127-test Vitest run passed. I added a browser regression after the first full run to check that late line updates preserve keyboard focus, reading position and reload behavior at 320 px. No screenshots or raw provider content are staged.

## Day 4 · Smoke diagnostics

Dishant reported a single unavailable commentary result. Codex inspected the committed adapter, public model schemas and local aggregate reservations. The ledger is consistent with one commentary attempt and cannot establish an HTTP outcome. Added CLI-only diagnostics and a guarded commentary filter. Verification used synthetic fetch responses and an in-memory budget. A stalled error-body test caught a possible loss of the 429 cooldown in the new diagnostic path. The original failure remains undiagnosed. No live inference or quota reset was performed during diagnosis.

Separate follow-ups remain open for Australia's wickets taken versus wickets lost, the 1,734.64 ms suppressed score notification and the 768 px highlight number wrapping.

## Day 4 · Cloudflare text compatibility

Dishant provided a second Granite diagnostic with HTTP 200, a choices-shaped result, missing text and 1,583 ms elapsed. He also confirmed provider usage. This identifies a limitation in the old commentary reader. It cannot establish whether that particular response contained usable commentary. Codex reproduced the failure with a synthetic valid choice before adding the shared text reader. Tests cover both formats, conflict and refusal handling, bounded output, redacted errors, single attempts and the original factual checks. No real inference was run by Codex. Live acceptance remains unverified.

## Day 4 · Commentary validation

After the compatibility change, Dishant reported two genuine Granite commentary checks. Both returned HTTP 200 with `choices` at validation. The first was `validated / accepted` in 1,156 ms (exit 0). The second was `rejected / content_rejected` in 970 ms (exit 1). The combined check stopped there. Ask and summary were untested. No rejected text was retained, so the cause of that individual rejection is unknown.

Codex reviewed the prompt and Cloudflare schema, added commentary-only temperature zero, outcome-specific examples, whole-line validation and sanitized failure categories. Local fixtures exercise all ten outcomes, invented facts, fallback and delayed generation. No live Cloudflare call was made by Codex. Acceptance of the revised prompt still needs independent verification.

## Day 4 · Independent generation checks

Codex extended the guarded smoke runner to select commentary, Ask or summary independently. Tests use synthetic responses and a simulated reservation ledger to check task isolation, admission, rate limits, failure exits and combined ordering. The existing database-backed generation tests exercise shared limits separately. No real smoke was executed for this change. The two owner-reported checks above predate this revision and provide no live Ask or recap evidence.

## Day 4 · Gemma investigation

Dishant reported four genuine invocations across three tasks. Granite commentary v2 returned HTTP 200 with choices, validated and accepted in 1,645 ms (exit 0). Gemma Ask reached the transport deadline in 4,121 ms without a captured HTTP status (exit 1). The first Gemma summary returned HTTP 200 with choices and output reason `non_text` in 3,835 ms. Its exit code was not recorded separately. The second summary hit the transport deadline in 4,112 ms without a captured HTTP status (exit 1).

No evidence identifies a specific cause, 429 or credential failure. Timeouts do not establish processing or billing. Codex checked public schemas, read aggregate reservations and disabled thinking only for the two short Gemma tasks. Offline fixtures cover request serialization, incomplete responses, redaction and cancellation. No live rerun.

## Day 4 · Wicket direction

Codex reproduced the wrong Australia answer in an isolated all-out match and added distinct bowling and batting operations, dismissal links and fixture checks for model disagreement and rollover. No live inference.

## Day 4 · Missed final score notification

Codex reproduced a 1,501.40 ms missed final notification, changed shared reconciliation to 500 ms, tested timer phases and recorded new isolated two-process trials. The slowest measured recovery was 468.50 ms. All 10,000 healthy score callbacks matched. The mixed workload used injected generation and moderation fixtures only. See PERFORMANCE.md for raw evidence and pool measurements.

## Day 4 · Recap reflow and question editing

Codex reproduced a two-line 26 at 768 CSS pixels and added layout checks at six widths for two- and three-digit highlights. Browser automation covered question editing, focus, reduced viewport height, simulated Hindi composition and delivery evidence. Screenshots stay in the ignored playwright-report/day4-fixes directory. A physical phone keyboard remains unverified.

## Day 4 · Ask plan diagnostics

**Owner observations at c42dece.** Dishant reported an Ask response in 883 ms with HTTP 200, choices, a stop finish, final text present, no refusal or tool call and 124 total tokens. Validation returned `content_rejected` and exit 1. Total usage does not identify the completion length. The candidate was discarded. A separate summary check returned `budget` at admission in 31 ms with no HTTP status and exit 1. Both summary reservations had been consumed. This attempt made no summary inference.

**Offline evidence.** Codex traced the fixture and endpoint to the same top-scorer operation and first innings. Two failing regression assertions showed that malformed plan JSON and an incorrect operation both collapsed to the same generic rejection. Synthetic completions now exercise separate diagnostics and the independent pre-admission fixture check. The original rejection remains unexplained. No live smoke, model setting, budget or summary change was made.

## Release and post-submission review · 27–28 December 2026

Dishant reported that Claude in claude.ai helped check the release and Git steps, rewrote the submitted README, cropped screenshots and helped draft the submission summary. Claude did no application coding. The Claude agent in VS Code failed authentication and made no changes. Codex assisted with planning, implementation, debugging, testing, documentation and deployment guidance.

The Antigravity Gemini Hydrogen agent ran a separate 60-bot test and reported no project file changes or pushes. Its observations motivated the new burst test. See [performance evidence](PERFORMANCE.md) for the distinction between public and loopback measurements.

Dishant's later Gemma Ask smoke reached HTTP 200 in 1,291 ms. The validator rejected the result with `invalid_plan_json`. The release includes structured response requests for Gemma and a Scorebook fallback when the provider is unavailable. The earlier Granite success covers commentary alone. Chat moderation uses a separate Llama Guard integration. No successful live check of all three generation tasks on this branch has been recorded.

After submission, Codex reproduced unsupported wording, duplicate model work and overload under concurrent requests. Codex implemented per-delivery work sharing, bounded password verification, configurable capacity, a retry countdown and redacted AI status reporting. Local tests used temporary PostgreSQL schemas, Redis, Chromium and synthetic Cloudflare responses. They exercised the provider adapter, validation, source labels, budget exhaustion and fallback. No live model calls or public deployment changes were made for this branch.

## Local AI follow-up · 28 December 2026

Dishant requested one offline review of shared inference, commentary, Ask and frozen recaps from `f40bfae`. Codex checked the public Workers AI schemas and pricing, traced live and smoke paths, reproduced a blank-input reservation, conflicting JSON keys, unpaced admission, unsupported batter wording, conflicting team scope and missing tied-over evidence. Codex implemented the changes and tests, including migration 009, redacted per-process diagnostics, optional highlight spacing and a bounded selected recap. The API still computes every statistic from committed balls.

Codex corrected the browser fixture's chase boundary after the winning single closed the next innings. A stalled test wrapper was stopped and the browser checks ran separately. The first full Vitest run passed 190 of 191. The mixed leaderboard test assumed that every delivery arrived directly. The corrected test checks every control cursor and forces a separate complete replay. The rerun passed all 191. The Chromium suite passed 26 of 26. The first AI load run hit the memory guard. A separate full repeat and the fault suite passed with unchanged thresholds. See [measurements and assumptions](PERFORMANCE.md).

No genuine inference, account changes, limit increases, counter resets, deployment, push or tag changes took place. Local status showed zero reservations before and after the checks. Historical owner observations of Granite success and rejection, Gemma invalid JSON, missing final text, deadline and budget denial are separate from this work. No successful live run of the current three tasks is claimed. Human review of the code, dashboard and actual model behavior remains pending.

## Phase 1 · corrective provider work · 28–29 December 2026

Dishant reported two genuine Gemma Ask attempts after the previous review. They ended in 4,180 and 4,127 ms with `unavailable`, transport deadline, null HTTP status and exit 1. The former deadline fired before the adapter recorded headers. There is no evidence to assign a network or provider cause. These outcomes are distinct from previous invalid plan JSON, non-text output and factual rejection.

Codex checked the official model schemas, followed the request through the CLI and server, reproduced failing deadline, timing, browser and worker cases, and implemented task-specific limits, a guarded single-task override and redacted timing fields. Codex also corrected duplicate spending after a worker lost its lease. The pending job now records its prompt version in the admission transaction. The browser allows 12 seconds for the full answer and retains manual retry.

The production build, 204 Vitest cases, 27 Chromium cases, burst and fault workload passed locally. Validation used synthetic HTTP replies, virtual time and isolated local database and Redis resources. The two December 28 Ask reservations remained stored across UTC rollover. No live smoke, quota increase, counter reset, model change, automatic activation, push or deployment was performed by Codex. Current provider behaviour still requires separate human review.

After the worker reservation change, Codex reran the two-gateway workload with fixtures. All 10,000 scores applied and 40 of 40 Ask answers checked out. Codex recomputed timing percentiles from callback timestamps. Both new reports remain local alongside the three unchanged earlier reports.

## Phase 1B · Ask semantic reliability · 29 December 2026

Dishant reported one genuine Gemma Ask response at the 15,000 ms diagnostic setting. HTTP 200 arrived with final text, finish reason `stop` and 156 total tokens. Elapsed time was 1,088 ms, including 32.06 ms admission, 1,046.14 ms to headers, 2.37 ms reading the body and 1.71 ms validating. Neither deadline nor rate limit fired. The validator rejected `wrong_operation`. The expected operation was `leader` in innings 1. The original diagnostics cannot identify the returned operation or innings.

Codex reviewed the public Gemma schema, added local comparison fields for well-formed disagreements, separated the Ask prompt version, supplied all operation definitions and both simulated rosters, and set temperature zero and a fixed seed for Ask. The server computes supported answers from the pinned scorebook when the proposed plan fails. The smoke command still fails on disagreement. Offline tests use synthetic replies through the production adapter. A test for missing evidence now uses an isolated view because database integrity checks blocked the first two fixture setups.

Codex reviewed five untracked fixture reports referenced in PERFORMANCE.md. They include a failed partial run and four passes. They predate the classifier change and cannot establish live interpretation quality.

The final offline run passed 71 focused tests, 208 tests in the full Vitest suite and 27 Chromium tests. TypeScript, production build and formatting of changed TypeScript files passed. The local UTC ledger still showed one Ask attempt used and three left. Commentary, summary and moderation had eight, two and one hundred left respectively. Automatic generation remained disabled. Codex made no live inference calls, configuration changes to Render, limit increases, counter resets, pushes or deployments.

## Phase 1C · Gemma recap compatibility · 29 December 2026

Dishant reported a genuine Ask acceptance at the 6,000 ms deadline with HTTP 200, elapsed time 1,074 ms and exit 0. His separate Gemma summary check reserved an attempt and returned HTTP 400, code 8007, `provider` and `http_error` in 474 ms. Headers took 435.77 ms. Validation did not run. There was no timeout or rate limit and the command exited 1.

Codex reviewed Cloudflare's Gemma input schema, JSON mode and error documentation. An offline comparison through the smoke fixtures and real serializer showed the Ask body stayed identical at 2,255 bytes. The summary body went from 994 to 975 bytes with only `uniqueItems` removed. The original provider error does not identify a specific keyword. The new optional summary hint uses fixed categories only. The server still rejects repeated IDs and IDs outside the frozen innings.

Codex used synthetic responses and isolated database schemas to test request construction, validation, attribution and one-attempt failure recovery. No genuine provider calls were made. The revised summary request still needs owner verification.

All 84 focused tests, 215 full-suite Vitest tests and 27 Chromium tests passed. TypeScript, the production build and formatting of the changed TypeScript files passed. Read-only status checks before and after showed one remaining summary attempt, two Ask, eight commentary and 100 moderation. Automatic generation stayed disabled.
