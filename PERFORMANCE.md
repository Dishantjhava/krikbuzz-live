# Krikbuzz Live · Local real-time performance

**25 December 2026 IST · Local loopback only · Healthy 50-client test passed.** Two independent Node processes delivered 200 consecutive simulator balls to 50 continuously connected clients. Every one of the 10,000 expected receipts matched PostgreSQL, arrived in order and met the individual one-second deadline. The slowest corrected receipt was 193.88 ms. The competition's deployed live-link test remains outstanding.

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
