# Krikbuzz Live performance

## Phase 1 · provider deadlines and fallback

**Owner observations at the previous four-second limit.** Two real Gemma Ask smokes ended after 4,180 and 4,127 ms. Both returned `unavailable`, `transport`, `deadline`, no captured HTTP status and exit 1. Total elapsed time included local setup and admission. These are censored waits. They give no successful completion time, network cause, evidence of malformed content or proof of billing. Earlier plan, extraction and grounding failures occurred at different stages.

**Offline verification at `9e85265`.** Synthetic time checks accepted a valid five-second Ask and a 7.9-second recap. Seven seconds missed the normal six-second Ask deadline and passed under the one-off 15-second diagnostic override. A simulated header wait of 900 ms left 100 ms for the body under a one-second limit. These are controlled scenarios, not observed provider performance.

The 60-viewer loopback burst took 15.018 seconds. All 360 scores applied, with zero gaps, duplicates, mismatches or ordering errors. All 60 chat sockets stayed connected. No insight stream dropped. All 20 Scorebook answers and 40 reads succeeded. The login test saw 12 successes and three intended rate limits. Ask p95 was 284.82 ms. Successful login p95 was 461.47 ms.

The local fault report `ai-faults-20261228182949688.json` recorded 24 of 24 score applications, a cross-gateway reconnect to final replay callback of 12.61 ms and three suppressed final notification recoveries of 525.86, 266.75 and 71.32 ms. The slow reader closed. A recovered job used one fixture call and rejected stale ownership. The two-process harness reported no remaining schema, channel subscribers or watermark.

The full repeat `ai-20261229084549769.json` on the same revision used two independent local processes, two Redis subscriptions and 50 score viewers. All 200 deliveries were acknowledged. All 10,000 receipts applied in order with zero missing, duplicate or mismatched frames. Recomputing from the recorded callback times and nearest clock calibration gave median 63.10 ms, p95 128.95 ms, p99 146.92 ms and maximum 237.68 ms. Clock margin was 6.13 ms. The largest generation gap was 2,680 ms. Duration was 517.77 seconds and sampled free memory never fell below 612 MiB.

The existing every-delivery fixture configuration used 350 ms commentary, 450 ms Ask and 700 ms summary delays. All 200 shared lines matched on 50 insight streams, all 40 answers were correct, one recap completed and 1,920 of 1,920 approved chat callbacks arrived. Cleanup passed. This checks scoring alongside ordinary synthetic inference. Separate virtual-time tests cover extreme provider waits. No live inference, browser paint, production network or larger-scale latency is measured here.

## AI follow-up · local verification

At `416934a` the 15.017-second burst applied 360 of 360 scores across 60 viewers with zero missing, duplicated, misordered or mismatched events. All 60 chat connections held and zero insight streams dropped. The server returned 20 of 20 Scorebook answers (p95 258.80 ms), 40 of 40 reads, 12 successful logins (p95 393.69 ms) and three expected login rate limits. The driver and caveats match the earlier comparison below.

The first mixed AI run (`ai-20261228173827516-failed.json`) **failed**. At 241 MiB free, below the 256 MiB memory guard, it stopped after 81 of 200 deliveries. All 4,050 score receipts matched, 17 fixture answers were correct and no recap had run. The partial sample cannot establish full acceptance. No threshold was lowered.

The separate repeat at `a441f0c` (`ai-20261228174844706.json`) passed in 516.71 seconds with a minimum of 589 MiB free. Two processes, 25 viewers each and two Redis subscriptions delivered 10,000 of 10,000 scores from 200 acknowledged balls. Missing, duplicate, out-of-order and mismatched counts were all zero. Recomputing from recorded timestamps and the nearest clock offset gave median 66.97 ms, p95 117.48 ms, p99 232.10 ms and maximum 261.67 ms (5.21 ms margin). The largest generation gap was 2,667 ms. These are loopback client callbacks before rendering.

The repeat used the existing **synthetic** high-capacity test configuration with every-delivery processing. All 200 shared fixture lines matched on 50 streams, all 40 Ask answers checked out, one recap completed and 1,920 of 1,920 approved chat callbacks arrived. There were zero live model calls. This workload does not measure provider latency, highlight-mode frequency, public network performance or capacity beyond the tested fan count. The timestamped reports for this follow-up remain local in `benchmarks/ai/`.

In the separate `ai-faults-20261228174208340.json` run, four viewers applied all 24 scores. Reconnecting to gateway B from sequence 1 took 14.94 ms to the final replay callback. With no subsequent ball, three deliberately suppressed notifications took up to 506.36 ms from before generation to the last callback. The slow reader closed. Both gateways served the same recovered line after one fixture call and rejected the expired claim. Each harness reported cleanup of its disposable schema, subscriptions and watermark.

### Cost planning only

Multiply assumed input and output tokens by the respective Neurons per million tokens in [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/), then divide by one million. Input estimates include formatting overhead. Output estimates use completion caps for generation and an illustrative 64 tokens for moderation.

| Task | Assumed input / output | Neurons per million input / output | Estimated Neurons per attempt |
| --- | ---: | ---: | ---: |
| Granite commentary | 512 / 48 | 1,542 / 10,158 | 1.28 |
| Gemma Ask | 1,024 / 120 | 9,091 / 27,273 | 12.58 |
| Gemma recap | 1,536 / 220 | 9,091 / 27,273 | 19.96 |
| Llama Guard moderation | 1,024 / 64 | 44,003 / 2,730 | 45.23 |

Using unrounded rates, one smoke per generation task would total about 33.82 Neurons. One further demo attempt each would bring that to 67.65. Eight commentary, four Ask and two recap attempts would be about 100.47 per database per UTC day. A separate 100 moderation attempts would add about 4,523.38. Generation left off consumes no automatic generation allowance. Local and hosted attempts can share the same provider account. The published free allowance is 10,000 Neurons per day. On Workers Paid excess usage is listed at $0.011 per 1,000 Neurons. These are estimates. Only provider reporting can verify actual account use, including other applications and timeouts.

## Mixed traffic on loopback · 28 December 2026

The same [burst driver](tests/load/burst.ts) ran on the submitted source and on the new server changes. Run `npm run test:burst` with local PostgreSQL and Redis. One ephemeral Node process held 60 score sockets, 60 chat sockets and 60 insights streams for 15 seconds. Six fixture deliveries came from the test database. Gateway reconciliation delivered the updates. This exercise bypasses the usual simulator and outbox publisher. AI generation was off.

| Observation | [Submitted 6cda502](benchmarks/submitted-burst.json) | [Updated dca65c9](benchmarks/post-submission-burst.json) |
| --- | ---: | ---: |
| Score receipts applied in order | 360/360 | 360/360 |
| Chat connections held / insights disconnects | 60 / 0 | 60 / 0 |
| Nonempty Scorebook answers | 18/20 | 20/20 |
| Ask p95 across all responses | 189.87 ms | 150.58 ms |
| Prediction and leaderboard reads | 40/40 | 40/40 |
| Successful logins / intentional HTTP 429s | 12 / 3 | 12 / 3 |
| Successful login p95 | 508.84 ms | 198.75 ms |

Each run issued ten question phrasings twice, including “Who has the most runs?”. The baseline failed the 20-answer assertion. The counter requires HTTP 200, a nonempty answer and the Scorebook source. Separate tests check the answer content. Login came from one IP, so the last three attempts exceeded the per-minute allowance by design. Each column records one run. These timings are samples, and the test measures chat connectivity only. It cannot establish sustained throughput, production latency or 100,000-viewer capacity.

A [repeat on 7ed9647](benchmarks/review-burst.json) after the AI and browser changes also passed all acceptance checks. Ask p95 was 145.98 ms and successful login p95 was 242.38 ms. The differing timings illustrate run-to-run variability.

The branch passed the production build, 182 Vitest tests and 24 Playwright tests on Chromium. This Linux environment used Node 24.22.3 and existing local PostgreSQL and Redis containers with isolated test schemas. A fresh Docker setup ran out of disk space. The checks used an existing installation of the locked dependencies. A clean-machine install still needs verification.

## Earlier public deployment · 27 December 2026

The original deployment at `80ed676` was measured before this branch. The [Render receipt log](benchmarks/render-50-2026-12-27.json) contains 50 viewers and ten consecutive deliveries, sequences 233–242. Each viewer recorded each sequence once in order. The driver also reported two recovered deliveries in a separate reconnect check after the 500 live receipts. Raw receipt lag was 149 ms at p95, 153 ms at p99 and 365 ms at maximum. The largest generation interval was 2,626 ms. The clocks were uncalibrated and measurement ended at the client callback. Clock skew and browser rendering prevent a precise end-to-end guarantee.

Dishant also supplied a separate Antigravity agent report covering 60 simulated fans, 180 connections and 15 seconds of mixed traffic. It reported no score gaps or stream drops, nine HTTP 429 responses in 20 Ask requests and login latency up to 1,696 ms. The original request trace is unavailable here. Its workload and network differ from the loopback comparison. A repeat on a separate deployed staging instance is still needed to assess the new branch over HTTPS and WSS.

## Original local real-time measurement

**25 December 2026 IST · Local loopback only · Healthy 50-client test passed.** Two independent Node processes delivered 200 consecutive simulator balls to 50 continuously connected clients. Every one of the 10,000 expected receipts matched PostgreSQL, arrived in order and met the individual one-second deadline. The slowest corrected receipt was 193.88 ms. See the later public measurement above.

## Environment

| Component    | Recorded value                                                                                 |
| ------------ | ---------------------------------------------------------------------------------------------- |
| Host         | Windows NT 10.0.26300 x64                                                                      |
| CPU          | Intel Core Ultra 5 125H, 18 logical processors available to Node                               |
| Physical RAM | 15,805 MiB                                                                                     |
| Services     | Local Docker PostgreSQL 17.12 and Redis 7.4.12                                                 |
| Runtime      | Node v24.14.1, Fastify and ws from the project lockfile                                        |
| Network      | Loopback WebSockets without TLS, one load driver on the same machine                           |
| Sample       | 25 clients per server, real simulator cadence, 517.45 s including the final observation window |

## Healthy run

[Machine-readable results and clock samples](benchmarks/live.json)

| Check                                               |                   Result |
| --------------------------------------------------- | -----------------------: |
| Requested / connected / failed                      |              50 / 50 / 0 |
| Time until all sockets opened                       |                 75.62 ms |
| Committed / outbox acknowledged                     |                200 / 200 |
| Expected / received / applied                       | 10,000 / 10,000 / 10,000 |
| Missing / reordered / altered / invalid             |            0 / 0 / 0 / 0 |
| Raw duplicate frames / suppressed / applied twice   |                0 / 0 / 0 |
| Receipts at or above 1,000 ms / affected deliveries |                    0 / 0 |
| Unexpected disconnects                              |                        0 |
| Redis channel subscribers during run / after close  |                    2 / 0 |

| Milliseconds            | Minimum |  Mean | Median |    P95 |    P99 | Maximum |
| ----------------------- | ------: | ----: | -----: | -----: | -----: | ------: |
| Per-client handshake    |   65.42 | 67.14 |  67.72 |  69.09 |  69.86 |   69.86 |
| Uncorrected receipt     |   12.57 | 58.09 |  54.32 | 110.12 | 173.83 |  197.37 |
| Clock-corrected receipt |   13.45 | 58.40 |  54.73 | 106.63 | 174.91 |  193.88 |

Across 22 calibration windows the selected offset ranged from −3.49 to +1.62 ms and the largest selected round trip was 8.35 ms. The estimated 10.29 ms allowance puts the worst corrected receipt at 204.17 ms for the pass check.

| Process       | CPU % | Peak RSS MiB | Loop p99 ms | Loop max ms | Peak pool / busy |
| ------------- | ----: | -----------: | ----------: | ----------: | ---------------- |
| Gateway A     |  1.85 |       173.55 |       21.53 |      392.69 | 3 / 3            |
| Gateway B     |  2.05 |       173.40 |       21.27 |      279.97 | 3 / 3            |
| Client driver |  0.70 |       133.57 |       20.32 |      286.26 | Excluded         |

Free host memory reached 399 MiB. The loop peaks show scheduling stalls even though the receipt deadline held. The timing data do not establish the cause of those stalls. Keep headroom and inspect scheduling, garbage collection and host memory under representative deployment traffic.

## Recovery runs

[Machine-readable scenario results](benchmarks/recovery.json)

The separate two-process fault suite produced 264 committed deliveries and **13,200 of 13,200** expected receipts across 50 spectators. No missing, duplicated, reordered, malformed or changed balls, failed connections or unexpected closes were observed. Final Redis subscriptions were zero. These are coordinated recovery durations, separate from ordinary live latency.

| Scenario                            | Timed interval                                                        |       ms |
| ----------------------------------- | --------------------------------------------------------------------- | -------: |
| Reconnect 1 fan                     | Start reconnect to both missing balls recovered                       |    28.54 |
| Reconnect 10                        | Same, slowest fan determines completion                               |    41.50 |
| Reconnect 25                        | Same                                                                  |    58.64 |
| Reconnect all 50                    | Same                                                                  |   104.19 |
| New ball during replay              | Reconnect, pause before first write, deliver to 49, release, catch up |   154.55 |
| Subscriber interruption             | Restore proxy through two subscriptions and complete receipt          |   295.40 |
| Publisher interruption              | Restore proxy through retry, SQL acknowledgement and receipt          |   154.57 |
| Duplicate announcement              | Inject duplicate through verified successor at all fans               |   103.16 |
| Slow reader                         | Resume through five buffered deliveries                               |    31.12 |
| Restart A                           | Start replacement process through 25 recovered fans                   | 2,697.35 |
| Round transition and gateway switch | Reconnect A’s spectator to B and recover 238 deliveries               |    30.83 |

Fault tests use the real scoring transaction with manually advanced due times. They wait for controlled barriers and check completion at roughly 20 ms intervals. The round length varies with outcomes. One subscriber and both publishers use separate loopback proxies for isolation. The deliberate writer pause exists only in the fault worker. A paused client proves isolation for a short backlog. The gateway tests separately simulate the 64 KiB send threshold. A restart includes process startup and can exceed one second even while healthy clients on the other server continue. The driver initiates these reconnects explicitly. Browser retry behaviour is covered in Playwright.

## Reproduction

Install the locked dependencies with `npm ci` and start the existing PostgreSQL and Redis services with `npm run setup`. Use the local configuration from the README. Close unrelated workloads if possible and run these commands separately.

```sh
npm run test:load -- 200
npm run test:recovery
npm run test:capacity
npm run test:gateway -- --no-file-parallelism
npm run test:browser
```

Omitting the count runs 100 balls. The load tools accept loopback services only. Each run creates an isolated temporary PostgreSQL schema, namespaced Redis channel and ordering key, plus two Node processes listening on ephemeral loopback ports. Normal teardown closes clients, workers and Redis connections, removes the test key and drops the test schema. Rerunning a command replaces its local JSON report. Keep a copy when comparing experiments.

```text
                  Two Node processes
           A                                B
    simulator + outbox               simulator + outbox
           └─────────────┬──────────────────┘
                  PostgreSQL
             balls, score, outbox
                         │
              leased publication
                         ↓
               Redis match channel
                 ↙               ↘
          A subscriber          B subscriber
          verify in SQL         verify in SQL
                 ↓                 ↓
             25 sockets        25 sockets
                 └───────┬─────────┘
              Node driver timestamps
              Compare with SQL history
```

## What the primary test measures

The driver starts an empty match with its next tick suspended. It requires 50 successful WebSocket upgrades at sequence zero, two channel subscriptions and no early disconnect. Each process runs the application simulator, outbox, Fastify API and WebSocket gateway. Releasing the next due time starts normal 2.5-second scheduling with the existing simulator checks and PostgreSQL arbitration. A separate monitor checks committed progress every 400 ms. The generator never waits for fan acknowledgements.

At the target the driver suspends the next tick, queries the full permanent ball history, allows three seconds for late receipts and closes the clients. It compares every original field and match identity per spectator and checks sequence coverage, duplicate frames, consumer suppression, ordering, malformed data, connection failures and unexpected closes. It also checks the outbox acknowledgement count and subscription cleanup. The baseline uses plain ball-only sockets. Browser scoring and DOM rendering are measured separately by functional tests.

### Timing and decision rule

1. The simulator captures PostgreSQL `clock_timestamp()` when selecting a due match before scoring, persistence and commit. The stored ISO time has millisecond precision. Latency includes scoring, SQL, the outbox, Redis, gateway verification, fan-out, loopback transport and dispatch to the Node client callback. It excludes waiting for the next scheduled tick, JSON decoding and rendering.
2. The receiver records `performance.timeOrigin + performance.now()` on entry to the WebSocket message callback. Seven database UTC probes run before generation, every ten deliveries and after the final observation window. Each calibration retains the smallest round trip. Offset equals database epoch minus the midpoint of client send and receive times. Add the nearest offset to receipt time before subtracting the stored generation time. No independent process uptime clocks are compared.
3. The uncertainty allowance adds 1 ms for timestamp precision, half the largest selected round trip and the range of selected offsets. This estimates local uncertainty. Network asymmetry and clock steps between probes remain possible. The report includes raw and corrected distributions.
4. Every corrected receipt plus its allowance and every raw receipt must stay strictly below 1,000 ms. An implausibly negative corrected latency also fails. P95 and p99 are nearest ranks over all receipts. Median averages the central pair when needed. No slow clients are trimmed.

### Resource methodology

CPU is cumulative user plus system time divided by elapsed measurement time as a percentage of a single logical CPU. Peak RSS uses the Node process high-water mark. Node monitors event-loop delay at 10 ms resolution, so values include the timer baseline and OS scheduling. Each worker samples PostgreSQL pool size and busy connections every 500 ms. Those sampled peaks can miss short queries and exclude the driver and unrelated database clients. Subscription counts are sampled with Redis NUMSUB on the test channel. The worker process includes both application and instrumentation costs.

## Additional local capacity

[Per-stage CPU, pool, memory and latency data](benchmarks/capacity.json)

| Clients | Receipts / expected | Median ms | P95 ms | P99 ms | Max ms | Lowest free MiB |
| ------: | ------------------: | --------: | -----: | -----: | -----: | --------------: |
|     100 |       1,000 / 1,000 |     50.68 | 185.36 | 185.87 | 185.97 |           1,450 |
|     250 |       2,500 / 2,500 |     77.09 | 126.14 | 128.34 | 129.51 |           1,659 |
|     500 |       5,000 / 5,000 |     51.99 |  70.37 |  77.16 |  79.21 |           1,586 |
|   1,000 |     10,000 / 10,000 |     81.22 | 194.97 | 203.50 | 206.07 |           1,487 |

Each stage used fresh application workers and an empty isolated match, gradual admission in groups of 50 and ten manually scheduled deliveries with 500 ms between ticks. Each used one seven-probe calibration. Every stage had two subscriptions, zero missing, duplicate or reordered messages, zero payload errors and zero unexpected disconnects. At 1,000 clients the two workers reported 201.60 and 204.20 MiB peak RSS, 7.96% and 9.40% CPU, and loop p99 of 31.18 and 35.52 ms. Each sampled pool peaked at two connections.

The driver checks a 768 MiB free-memory reserve plus startup and audience headroom before each stage and stops adding load at the reserve. It also stops escalation on a failed stage or a worker loop p99 above 100 ms. Each stage is brief. Scheduling noise, different random balls and small samples explain why these values should not be read as a scaling curve. A longer sustained run and synchronized large reconnects are separate experiments.

## What changed and what remains

| Earlier evidence                                                                                                              | Current evidence                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Day 1 used a one-second HTTP refresh per viewer. No comparable end-to-end percentile was measured.                            | Playwright observed one snapshot through a session with view changes and multiple live updates. Reload and deliberate state repair can request another snapshot.                                                |
| Milestone 4 recorded 100 receipts at ten clients on two listeners in one process. Median 81.3 ms, p95 110.6 ms, max 123.3 ms. | The two-process run recorded 10,000 receipts with median 54.73 ms, p95 106.63 ms and max 193.88 ms. The different clocks, sample sizes and schedules preclude attributing these differences to an optimization. |
| The local 5,000-ball replay took 210.7 ms for a single returning spectator.                                                   | A separate group of 50 recovered two balls each in 104.19 ms. These are different workloads.                                                                                                                    |

One shared subscription and verified live frame per active gateway and match limit repeated work. Replay uses shared in-flight pages, four concurrent history reads per gateway, bounded buffers and per-spectator pacing. The browser skips intermediate replay renders. These choices reduce work without requiring a new service. The 50-client result does not quantify React rendering cost.

### Scaling towards 100,000 fans

The measured two subscriptions for up to 1,000 clients illustrate sharing within each gateway. Writes still scale with audience size. On one gateway the current 1,024 pending handshake or 64 active replay limits would reject excess concurrent work during a major reconnect. A 64 KiB outgoing allowance across 100,000 fully backed-up sockets would approach 6.1 GiB before socket, TLS and process overhead. This is a buffer budget calculation, not an observed allocation.

Plan gateway counts from sustained measurements with TLS, file descriptor budgets, memory, egress, hot-match skew and event-loop headroom. Distribute connections using a WebSocket-capable load balancer and drain gateways on rollout. Introduce regional load drivers and jittered reconnects. Monitor Redis fan-out, database pool wait time and the extra verification reads added by each gateway. Consider cached immutable pages or read replicas only after measuring a database bottleneck and defining how to handle replication lag.

No 100,000-client test, external load or deployment was performed. Repeat the 50-client test on the deployed link with independent calibrated client clocks, real network routes and production proxy settings before making a competition claim.

## Day 3 · Predictions and standings

**26 December 2026 IST, local loopback.** Both complete runs met the individual ball deadline and generation interval. The first mixed attempt failed and is recorded below. Public internet verification remains pending.

Use the [Windows commands](docs/review.md#predictions) sequentially. Source was `b6e1d77` with an uncommitted harness, committed subsequently as `1597760`. Each Node report records the base revision and a SHA-256 fingerprint over the harness, server and shared source at invocation. The plain run preceded completion of the mixed and checkpoint scripts. A final callback drain applies only to mixed traffic. Report formatting was added after the measurements. The Chrome fixture records the base and working-tree flag separately.

### Two live runs

Windows NT 10.0.26300, Core Ultra 5 125H, 15,805 MiB, Node 24.14.1, Docker PostgreSQL 17.12 and Redis 7.4.12. One local driver, two independent Node processes, a fresh schema and Redis namespace per run, ephemeral ports and two Redis subscriptions. No TLS. Each run required 25 open sockets per process before starting. Both simulator timers ran normally without waiting for acknowledgments or HTTP activity. Each run finished with 200 committed deliveries and 200 outbox acknowledgments.

| Workload                                                     | Plain / v1 / v2 | Matched / expected | p50 / p95 / p99 / max ms         | Worst client / seq | Raw max ms | Margin ms | Largest generation gap ms / ending seq |
| ------------------------------------------------------------ | --------------- | ------------------ | -------------------------------- | ------------------ | ---------: | --------: | -------------------------------------- |
| [Plain](benchmarks/day3/plain-20261226131518942.json)        | 50 / 0 / 0      | 10,000 / 10,000    | 65.89 / 126.72 / 149.83 / 182.99 | 48 / 61            |     179.95 |      5.60 | 2,682 / 3                              |
| [Mixed repeat](benchmarks/day3/mixed-20261226133543955.json) | 5 / 5 / 40      | 10,000 / 10,000    | 64.44 / 142.58 / 186.93 / 239.89 | 48 / 115           |     239.05 |      9.14 | 2,683 / 182                            |

Zero missing, altered, raw duplicate, out-of-order or invalid frames and zero unexpected disconnects. Control frames counted separately were 0 in plain and 45 sync markers plus 1,240 public snapshots in mixed. Every protocol spanned both processes. Only v2 received standings. Forty initial boards and 40 per completed revision matched the independent oracle. Every ball was compared individually with the recorded event plus match ID. Client indices start at zero.

Time runs from the database generation timestamp to the Node message callback before JSON parsing. Use the nearest calibration sample, retaining the fastest of seven database clock probes at startup, every ten deliveries and after the drain. Require both raw elapsed and corrected elapsed plus 1 ms, half the largest retained RTT and the full observed offset range to stay below 1,000 ms. Require each of 199 consecutive generation gaps to be positive and at most 3,000 ms. Durations including drain were 517.72 s and 517.20 s. Within one delivery of a cutoff or over finish, including the event itself, these were the maxima.

| Workload | Cutoff latency / gap ms | Over finish latency / gap ms |
| -------- | ----------------------- | ---------------------------- |
| Plain    | 182.99 / 2,671          | 171.33 / 2,671               |
| Mixed    | 186.93 / 2,671          | 159.13 / 2,683               |

### HTTP and database work

Forty disposable accounts used real signup and Bearer authentication over HTTP. Tokens never enter the socket URL. The driver follows one v2 stream for over transitions. It issues offer reads, sends the round guard, checks accepted receipts, schedules outstanding results after 1–2.5 s and staggers personal rank reads after nonempty revisions. It also exercises conflicting retries near cutoffs and late requests from three non-pickers. This models the browser's request patterns with synchronized bursts. It omits React rendering, browser connection scheduling and user think time.

| Mixed HTTP outcome | Count | p50 ms | p95 ms | p99 ms | Max ms |
| ------------------ | ----: | -----: | -----: | -----: | -----: |
| Offer              | 1,320 |  74.98 | 148.20 | 195.49 | 211.95 |
| Accepted 201       | 1,184 |  48.75 | 118.76 | 147.57 | 148.76 |
| Duplicate 409      |   183 |  17.11 |  79.95 | 103.91 | 104.38 |
| Late 409           |    93 | 109.05 | 180.33 | 230.53 | 230.53 |
| Saved receipt      | 1,184 |  24.19 |  45.11 |  66.78 |  78.15 |
| Result read        | 1,110 |   7.12 |  23.89 |  58.24 | 117.77 |
| Personal standing  | 1,200 |   7.63 |  26.84 |  56.34 | 154.22 |

Request times include fetching and decoding the JSON. No unexpected HTTP errors. Each of 32 bursts accepted 37 picks. Dividing 1,184 by the sum of burst durations gives **535.72 accepted requests/s** during bursts, ranging from 246.43 to 1,021.33 per burst. This is a short-window rate. All accepted picks persisted once. The rejected requests created no extra rows. At the fixed 200-ball stop, 1,110 awards were due and present, with 74 picks for the current and upcoming overs still pending. There were 30 completed jobs, 23 extras and all nine bucket pairings.

| Mixed timing                       |     n |   p50 ms |   p95 ms |   p99 ms |   Max ms |
| ---------------------------------- | ----: | -------: | -------: | -------: | -------: |
| Final delivery to settlement       |    30 |   133.26 |   352.48 |   513.02 |   513.02 |
| Completion to public callback A    |   600 |   579.79 |   989.09 |   994.34 |   994.62 |
| Completion to public callback B    |   600 |   511.27 | 1,003.01 | 1,008.09 | 1,008.52 |
| Completion to personal HTTP result | 1,200 | 1,092.31 | 1,759.99 | 1,915.33 | 2,003.26 |

The database sets `completed_at` immediately before the final transaction commits. It is a proxy for durable completion. Clock-corrected board times include the shared revision check and personal results also include randomized scheduling. The one-second criterion applies to live balls. A 150 ms probe saw at most one pending job in each run and could miss shorter spikes. The harness observes the close lock directly only in the controlled test.

| Mixed resource                         | Gateway A              | Gateway B              |
| -------------------------------------- | ---------------------- | ---------------------- |
| Public ranking queries, p95 / max ms   | 31, 11.66 / 20.74      | 31, 20.74 / 25.08      |
| Personal ranking queries, p95 / max ms | 600, 11.08 / 50.97     | 600, 11.70 / 36.57     |
| Pool checkout p95 / max ms             | 17.22 / 161.97         | 18.50 / 153.88         |
| Sampled busy / pool peak               | 10 / 10                | 10 / 10                |
| CPU / peak RSS MiB / event loop p99 ms | 3.44% / 237.60 / 21.58 | 3.27% / 237.61 / 21.54 |

Query time includes pool wait and driver overhead. Checkout includes new connections. The process probe samples pool size every 500 ms. The driver peaked at 141.31 MiB RSS. Minimum free host memory was 759 MiB plain and 847 MiB mixed. The harness requires over 768 MiB at startup, checks for over 512 MiB during signup and stops live generation below 256 MiB or after twelve minutes. No production tuning was applied. Per-user aggregation, admission bursts, socket egress and reconnect queues merit separate profiling before scaling. These runs establish no 100,000-fan capacity.

### Recovery, Chrome and failed runs

- [Controlled checkpoints](benchmarks/day3/checkpoints-20261226132620493.json) used 257 gradual signups and submissions in groups of up to 32. Totals at 255, 256 and 257 needed 1, 2 and 2 pages. The exact 256 case required an empty confirmation. After 256 of 257, the public board and private points stayed unchanged. Killing A, finishing on B and reconnecting took 418.25 ms. Retrying from the beginning preserved the awards and standings. A's resource samples only cover its restarted process. The 4,337.26 ms maximum settlement here includes deliberate disruption.
- Independent grouping of recorded team runs, per-round totals across innings and tie sorting agreed on 786 picks, 783 awards, three voids, four partial overs and all nine bucket pairs, including a chase won with an opening wide. Checked 26 pages and the user at position 201. Parallel groups of 5, 20 and 40 personal reads took 46.91, 102.09 and 63.97 ms overall, with p95 of 45.07, 97.45 and 47.58 ms. These single bursts do not establish a scaling curve.
- With publication for sequence 37 withheld, both boards converged in 439.35 ms from triggering settlement without a successor ball. A larger old-round revision lost to the newer round. A scorer observed blocked on the window took 101.23 ms through commit including an intentional 80 ms hold. The [admission tests](tests/predictions.test.ts) force both transaction orders.
- [Single Chrome observation](benchmarks/day3/browser-20261226134519207.json) used a deterministic fixture. The worker drain took 26 ms. The first animation frame following each DOM change occurred 115 ms later for the public board, 396 ms for the personal rank and 1,146 ms for the receipt, relative to drain return. This estimates visibility before paint. It excludes real internet transport. The fixture held two real private responses through an account change.
- [Failed mixed attempt](benchmarks/day3/mixed-20261226132708893-failed-summary.json) stopped at 117 of 200 with 167 MiB free. Windows recorded sleep and resume. The generation gap at 117 was 164,214 ms and the offset jump invalidated all 5,850 callbacks under the conservative check. Raw max was 5,741.17 ms. Ranges encode the repeated flags, with a hash of the locally retained raw file. The successful repeat used a fresh schema and a temporary Windows keep-awake request, with the same limits.
- [Intentional failure](benchmarks/day3/injected-failure-20261226134437827-failed.json) verified exit 1 after a committed ball. All Node runs verified removal of their own schema, Redis subscriber count zero and no sequence watermark. The original three Day 2 reports remain unchanged.

The deployed live-link test is pending. Repeat with TLS, the intended proxy, calibrated external clients, network interruptions and representative browser devices.

### Integration rerun

The load samples above precede shutdown fix `1399f32`. The first end-to-end suite stalled twice while closing servers. A focused TCP test reproduced a zero-byte browser connection blocking shutdown. After the correction, all eight serial repetitions of the two affected scenarios passed with unchanged timeouts. The fix concerns the connection lifecycle. The benchmark data remains attributed to its original source.

The final local rerun passed 103 Vitest tests and 13 Playwright scenarios. The same Chrome test printed a 22 ms drain and frame offsets of 363 ms for the board, 1,223 ms for the personal rank and 2,672 ms for the private receipt. The original focused run's JSON remains separate. The shared revision timer and staggered private reads can land at different times on each run. These individual observations are too few to infer browser percentiles.

## Day 4 · Chat and score traffic

[Local mixed evidence](benchmarks/day4/chat-20261226183947058.json) was captured on Windows on 27 December 2026 IST with Node 24.14.1, PostgreSQL 17.12 and Redis 7.4.12. The base was `35e899c` with uncommitted harness changes, fingerprinted in the report. Run `npm.cmd run test:day4` on loopback after setup with the machine awake and no concurrent build or other benchmark. The 78.26-second run includes a drain period. A deterministic moderator handled every request. No Cloudflare call or public-network test was made.

Two independent Node processes hosted 25 score spectators each, split across 5 plain, 5 v1 and 40 v2 sockets in total. Thirty normal-cadence deliveries produced 1,500 of 1,500 required callbacks. Each original payload matched PostgreSQL. Missing, duplicate, reordered, invalid and unexpected disconnect counts were all zero. There were 45 sync markers and 200 public board frames counted separately. The driver submitted 40 predictions, verified 32 awards across four jobs and left eight picks pending at the stop. Peak sampled pending jobs was one.

| Local measurement                                      |     n | p50 ms | p95 ms | Max ms |
| ------------------------------------------------------ | ----: | -----: | -----: | -----: |
| Ball generation to corrected Node callback             | 1,500 |  71.01 | 129.41 | 138.28 |
| Normal chat POST start to receiving Node callback      |   240 | 113.76 | 181.10 | 183.81 |
| Injected 700 ms delay to chat callback from POST start |    48 | 833.03 | 870.70 | 870.82 |
| Normal chat HTTP responses                             |    30 | 109.76 | 178.75 | 179.29 |
| Injected delay HTTP responses                          |     6 | 829.55 | 866.36 | 866.36 |
| Injected blocked 422                                   |     6 |  89.70 | 131.29 | 131.29 |
| Injected unavailable 503                               |     6 |  81.86 | 138.62 | 138.62 |
| Database checkout A                                    | 2,581 |   0.15 |   0.32 |  52.56 |
| Database checkout B                                    | 2,584 |   0.15 |   0.31 |  44.20 |

The maximum generation gap was 2,644 ms ending at sequence 24. The worst corrected receipt was client 48 at sequence 15. Raw maximum was 138.84 ms. Every receipt passed both raw and calibrated tests, including a conservative 5.17 ms allowance using the Day 3 method. Each gateway peaked at ten pool connections and three sampled busy. Checkout includes connection setup. Gateway peak RSS was 213.07 and 250.80 MiB.

Eight test accounts posted in six waves. Eight healthy chat readers received all 288 expected deliveries of 36 approved messages in order. The ninth chat socket had a simulated 65,536-byte outgoing buffer after synchronization. It was disconnected while healthy streams continued. The test also verifies skipped messages never enter the public log. Controlled proxy outages, termination, handoff and lost hints are covered separately by [gateway tests](tests/chat-live.test.ts).

These timings end at Node callbacks or decoded HTTP responses. They exclude browser painting, external network latency and real inference cost. The request budget limits requests rather than neurons. Measure provider availability and quality with permission and known quota, then test transport, history growth, admission contention and delivery fan-out externally. This bounded experiment cannot establish capacity for 100,000 fans.

## Day 4 · Model budget estimates

Cloudflare lists [Granite](https://developers.cloudflare.com/workers-ai/models/granite-4.0-h-micro/) and [Gemma](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/). The [Workers AI price table](https://developers.cloudflare.com/workers-ai/platform/pricing/) lists a shared 10,000-neuron daily allocation. Paid overage is $0.011 per thousand neurons. Check current prices and account usage before enabling a demo.

| Candidate           | USD per million input / output tokens | Neurons per million input / output |
| ------------------- | ------------------------------------- | ---------------------------------- |
| Granite 4.0 H Micro | 0.017 / 0.112                         | 1,542 / 10,158                     |
| Gemma 4 26B A4B IT  | 0.100 / 0.300                         | 9,091 / 27,273                     |

One match at exactly 2.5 seconds gives 34,560 deliveries per day. At an illustrative 100 input and 20 output tokens per call, uninterrupted Granite commentary would need about 12,350 neurons or $0.136 at list rates before any allowance. At an illustrative 250 input and 64 output tokens, each Gemma request would need about 4.02 neurons or $0.000044. For the current default 8 commentary, 4 Ask and 2 recap reservations this example works out to about 27 neurons in total, before moderation, retries charged as separate calls and other account activity. Actual template overhead, output length, failed requests and pricing may differ. These are estimates with zero live generation samples. The default cap can cover at most 8 of 34,560 daily balls, approximately 0.023%. Continuous genuine AI coverage is unproven and exceeds the free allocation under the example.

### How to interpret the offline mixed test

The two Node processes run independent score gateways and share Redis and PostgreSQL. Five plain, five v1 and forty v2 clients connect before simulation. Another 50 EventSource readers inspect commentary. The driver verifies the full content and sequence of every ball against PostgreSQL. It also checks persisted fixture lines, question scope, submitted picks, awards, board versions and approved chat callbacks. One extra chat client has its buffered byte count forced high. This specifically tests the backpressure policy.

The clock starts at the PostgreSQL generation timestamp inside the scoring transaction. The end is entry to the Node WebSocket message callback. The harness records both raw elapsed times and times aligned to the closest low-round-trip clock calibration. It includes a conservative margin for timestamp rounding, clock spread and network uncertainty. An individual miss fails acceptance. Gaps use consecutive generation timestamps. Browser paint and public network travel are outside this local measurement. Ask timing includes the HTTP response body. Pool checkout includes opening connections. A quarter-second sample can miss a brief queue peak. The fault run separately measures reconnect initiation to the last replay callback, then suppresses a final Redis hint in an isolated test schema and times recovery from immediately before generation.

### Recorded Day 4 results

[Mixed traffic report](benchmarks/ai/ai-20261227011555413.json) · Windows, Node 24.14.1, PostgreSQL 17.12, Redis 7.4.12, loopback. The local run lasted 515.11 seconds. All 200 generated rows were acknowledged. Both gateways had 25 score viewers each, with two Redis subscriptions in total. All 10,000 callbacks matched and applied once. Missing, duplicate, misordered and mismatched messages were all zero. The maximum of 199 generation gaps was 2,672 ms at sequence 67.

| Metric, ms                | Samples | Median |    P95 |    P99 |    Max |
| ------------------------- | ------: | -----: | -----: | -----: | -----: |
| Raw live score            |  10,000 |  70.93 | 134.57 | 165.43 | 231.10 |
| Clock-adjusted live score |  10,000 |  71.06 | 133.51 | 166.94 | 230.93 |
| Gateway A pool checkout   |  20,879 |   0.14 |   0.29 |  26.91 | 104.10 |
| Gateway B pool checkout   |  20,758 |   0.14 |   0.27 |  22.24 | 103.35 |
| Ask with fixture          |      40 | 560.16 | 599.98 | 632.22 | 632.22 |

All live receipts passed the one-second gate including the 5.19 ms clock margin. Both pools peaked at ten connections. Sampled pending work peaked at two generation jobs and one settlement. The 350 ms commentary fixture produced 200 shared lines, verified by 50 readers for 10,000 matches. One 700 ms recap and 40 correct 450 ms Ask calls used fixtures. There were zero scorebook fallbacks among the 201 background jobs and zero real generation calls. Eight readers received 1,920 of 1,920 approved chat callbacks, with 40 denied and 40 unavailable requests excluded. The extra 65,536-byte slow reader closed. The audit checked 248 picks, 240 awards, eight still pending and 1,280 board frames.

[Separate recovery report](benchmarks/ai/ai-faults-20261227013206998.json) · A fan switched from A to B after sequence 1 and received through 3 in 16.89 ms. With the sequence 4 hint suppressed, the last callback arrived 1,734.64 ms after the start of the forced tick, with no successor. This exceeds one second during the fault and reflects the two-second reconciliation interval. All eight expected receipts across two fans matched. The abandoned line was reclaimed, its old write rejected and its replacement readable on both gateways with one fixture call. Both reports verified isolated resource cleanup. Their source digests differ because the fault script was added separately during the mixed trial. Both record the pre-commit revision and the uncommitted harness.

The offline generation suite also injects invalid envelopes, fabricated claims, a timeout at 30 ms, simultaneous quota competition and a provider 429. The short deadline is a test setting. That revision used four seconds for all generation tasks. These are correctness trials and are excluded from the healthy latency distribution.

## Day 4 · Score reconciliation correction

The [repeat at the previous two-second interval](benchmarks/ai/ai-faults-20261227092647286.json) recovered the suppressed final ball in 1,501.40 ms. This failed the one-second target. The original harness pass flag checked correctness only. The earlier 1,734.64 ms observation remains intact.

The [500 ms fault trial](benchmarks/ai/ai-faults-20261227093212775.json) used two independent gateway processes. Each test marked the relevant isolated outbox row published at insertion. No successor or delayed duplicate was sent until all four healthy fans had received the missing delivery. The timer below runs from immediately before the forced tick to the last healthy WebSocket callback. It includes the commit. Gateway A supplied a phase reference over IPC. The gateways have independent timers.

| Sequence | Measured start after A's completed check | Last healthy callback |
| -------- | ---------------------------------------: | --------------------: |
| 4        |                                 42.76 ms |             468.50 ms |
| 5        |                                259.07 ms |             255.91 ms |
| 6        |                                456.15 ms |              54.63 ms |

Each unrounded recovery passed the 1,000 ms gate. Median 255.91 ms, p95, p99 and max 468.50 ms across only three trials. All 24 expected receipts matched in order with no duplicates, including after delayed hints. A fifth client with a simulated full outgoing buffer closed. Separately, reconnect from gateway A to B with cursor 1 recovered through 3 in 10.06 ms. These measurements exclude a deliberate database outage and provide no production latency guarantee.

The idle window recorded 12 shared head reads over 3,011.81 ms, about 3.98 per second across both gateways. Across the entire fault trial each gateway issued 13 reconciliation reads, two other head reads and six single-ball reads. Only B needed a replay page. Both pools peaked at two connections. The test probe counts score SQL in the gateway workers, excluding the driver and unrelated ranking queries.

### Mixed traffic with the 500 ms check

The [new local run](benchmarks/ai/ai-20261227093240170.json) took 517.49 seconds. Two independent processes each served 25 score viewers with one Redis subscription. All 200 normal-pace deliveries were acknowledged. Each of 10,000 receipts matched PostgreSQL in order, with zero missing or duplicate frames. Median 64.34 ms, p95 153.88 ms, p99 261.06 ms, maximum 371.17 ms at sequence 146. Raw maximum 369.60 ms. The 11.23 ms clock margin kept the worst aligned receipt under one second. All 199 generation gaps passed, with a maximum of 2,784 ms at sequence 102. The previous healthy maximum was 230.93 ms. Separate runs cannot isolate the effect of a single change.

Each event includes the generation epoch and callback epochs in fan order, rounded to 0.01 ms. Subtract generation from callback, add the nearest calibration offset and use nearest rank for percentiles. The timing measures local callbacks before browser rendering. A separate recomputation matched both percentiles, the maximum and the largest generation gap.

Gateway A and B made 1,019 and 1,018 reconciliation reads, one other head read each, 200 single-ball reads each and no replay page reads. Both pools reached ten busy connections. Checkout p99 was 25.89 and 16.99 ms, with peaks of 225.85 and 235.61 ms. Monitor contention before deployment. The SQL counters span worker startup through measurement, slightly wider than the normal-pace clock.

Concurrent traffic included predictions, 1,240 board frames, 1,920 of 1,920 approved chat callbacks and offline providers for 40 correct Ask operations, 200 commentary lines and one recap. All 50 commentary streams matched the 200 stored lines. No provider billing or public deployment inference follows from these results. All three new reports verified cleanup.
