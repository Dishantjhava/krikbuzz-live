# Scaling Krikbuzz

One Redis subscription per active score room signals committed PostgreSQL data.
The room verifies each ball once, serializes once and yields every 256 fans.
Each fan has a 64 KiB send ceiling. Reconnect with the last applied cursor
after termination. Four reads serve up to 64 concurrent replay writers.
Complete recent ranges now reuse the 128-frame room buffer across reconnects,
including sequential requests that previously missed in-flight SQL sharing.
Any gap falls back to indexed history.

Node 24 synthetic check, 1,000 iterations on a repetitive 525-byte JSON
object, took 1.70 ms serializing, 0.30 ms reusing and 111 ms for independent
sync raw deflates (32 bytes each). This illustrates CPU cost on highly
compressible input. Keep compression off pending realistic wire tests.

## Replicas and recovery

Route upgrades to any healthy replica sharing the JWT key, origins, database
and Redis prefix. Drain before exit. Reconnect elsewhere from the applied
sequence, which spans innings and rounds. Each replica may poll. SKIP LOCKED
and next_due serialize advancement with the snapshot, ball and outbox insert.
Failed polls now back off with jitter up to 4.949 seconds. After recovery
check the head and unpublished rows. Let expired claims retry and rooms
reconcile from SQL. Never reset publication state to repair a socket.
Settlement and generation reservations use database coordination. Admission
limits remain per process, so enforce aggregate limits at ingress.

## Data access

Run `node --import tsx scripts/plans.ts` against local Compose. On 20,000
synthetic rows PostgreSQL used balls_pkey forward for 128 events (0.189 ms)
and backward for the latest 48 (0.104 ms). No extra index or migration.
100 same-turn snapshot calls took 305.26 ms individually and 9.08 ms
batched in one local run including pool warmup. This measures burst completion,
not HTTP latency. Sharing ends before SQL starts and excludes prediction writes.
Budget replicas times PG_POOL_MAX (default 10), plus migration/operator headroom.
Three replicas at PG_POOL_MAX=6 use up to 18 application connections.
Production pool acquisition times out at 5 seconds and statements at 30 seconds.
Check large upgrades separately for this deadline.

## Stadium

The gateway extrapolates database time for 30 seconds. Browsers refresh at
60–75 seconds and on visibility recovery. Live position uses monotonic time
plus midpoint offset minus the recorded timestamp and 500 ms buffer. A frame
skip therefore costs visual detail without accumulating clock drift.
The browser test compares calculated starts, not physical scanout.
Auto steps down at 12 pressure points. Intervals over 38 ms add two,
those over 30 ms add one and faster frames remove one. Recovery requires
120 intervals below 24 ms.
Low targets 30 fps at 60% linear resolution. Inspect data-frame-ms and
data-scale on .viewer locally. Hidden tabs and offscreen panels stop drawing.

## Operations

Use /api/health for liveness and /api/ready for SQL and Redis probes shared
for five seconds. GET /api/admin/metrics requires an admin bearer token.
Counters reset per process. Compare successive CPU microsecond readings.
Check waiting pool requests against event loop p99, simulator lastPollMs and
publication delays. Histogram buckets are disjoint with upper bounds 1, 10,
100, 500 ms and overflow. Resumed means a positive cursor, including new
viewers with snapshots. Redis readiness reflects the last probe only.
The browser Performance measure stadium-clock retains one sample. Half RTT
is an uncertainty estimate and excludes gateway calibration error.

## Verification

Use Node 24, local Compose, an existing local .env and Playwright Chromium.
Run `npm run verify:scale`. The build includes type checking. Vitest runs
once with a single worker, followed by Playwright, burst traffic, fault
injection, continuous deliveries and socket ramps. The former
`npm run verify:stadium` entry point remains available. Missing or empty
REDIS_URL defaults to redis://127.0.0.1:56379. Use simple loopback URLs
without query overrides. All provider calls must be fixtures.

`npm run verify:scale:extended` also exercises authenticated mixed traffic,
prediction contention, moderation and AI fixtures before opting into 2,500,
5,000 and 10,000 sockets. Run only on a dedicated machine. The regular
ramp uses 100, 250, 500 and 1,000 sockets, split across two Node processes.
Each batch adds up to 50 fans with clock probes. Each completed stage sends
ten balls spaced at least 500 ms apart. Check test-results/scale for
live.json, recovery.json and capacity.json. The suite compares test schema
names before and after. Run one suite at a time. If interrupted, inspect
only schemas belonging to the abandoned run. Never flush Redis.

The load generator and gateways compete for the same machine. Keep 768 MiB
free plus 320 MiB startup allowance and 0.25 MiB per planned socket.
Stop adding work at 180 seconds per stage or 1 GiB generator RSS.
These are cooperative limits checked between batches, excluding cleanup.
The generator CPU and event loop readings cover the ramp to date. Server
metrics are sampled via IPC. A missing or aborted stage is incomplete.
The tests do not model WAN latency, TLS, a proxy, 10,000 browsers or
continuous operation over days.

## Planning estimates

```mermaid
flowchart LR
  Viewers <-->|HTTPS and WebSocket| Edge
  Edge <--> Gateways
  Gateways -->|snapshots and replay| PostgreSQL
  Workers -->|simulator and settlement| PostgreSQL
  PostgreSQL -->|leased outbox| Publisher
  Publisher --> Redis
  Redis -->|sequence hints| Gateways
```

These are logical roles in the same application today. For a future staging
trial assume 1,000 active sockets per gateway as a planning variable only.
At 80% planned occupancy, 50k and 100k viewers require 63 and 125 gateways.
At 100 KiB per connection, socket allocations alone would total roughly
4.8 and 9.5 GiB plus process heaps, kernel buffers, TLS and redundancy.
At 1 KiB per ball every 2.5 s, score payloads alone require 164 and 328
Mbit/s respectively. Delivering a ball within 500 ms needs 819 Mbit/s
and 1.64 Gbit/s during the burst. Add framing, chat, boards and retries.

Even six SQL connections per replica would allow 378 or 750 connections.
Do not point that fleet at a small database. First budget a transaction
pooler against measured SQL concurrency and test session settings.
Separate worker scheduling from gateway count before scaling to avoid
multiplying idle polls. Measure Redis fan-out, proxy connection and file
descriptor limits, shared rate limits, replay storms and egress. Require
authorized distributed staging generators, multiple failure zones, a soak
and rolling restarts before accepting any viewer target.

## Local evidence on 30 December 2026

Windows, Node 24.14.1, local Docker PostgreSQL and Redis. The regular run
passed all four stages including 10,000 receipts at 1,000 connections
(p95 213.26 ms, max 250.87 ms). The historical tracked capacity report
shows 194.97 and 206.07 ms respectively, without equivalent clock probe
data. Run-to-run variation precludes a latency improvement claim.

Separate opt-in ramp from capacity-extended.json, latencies in milliseconds

| Peak sockets | Receipts | Median | p95 | p99 | Maximum | Clock error p95 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 1,000 | 64.85 | 118.87 | 120.69 | 120.94 | 37.96 |
| 250 | 2,500 | 68.54 | 126.60 | 129.68 | 131.28 | 18.02 |
| 500 | 5,000 | 74.41 | 150.51 | 157.14 | 159.34 | 14.60 |
| 1,000 | 10,000 | 72.66 | 183.90 | 202.74 | 207.63 | 9.08 |
| 2,500 | 25,000 | 121.11 | 183.44 | 199.77 | 205.17 | 9.43 |
| 5,000 | 50,000 | 153.41 | 279.57 | 318.50 | 343.84 | 10.51 |

Every completed stage matched the committed history with no missing,
duplicate, invalid or out-of-order events. At 5,000 all attempts connected,
handshake p95 was 71.75 ms, two subscriptions served the room and cleanup
completed. Gateways sampled CPU 30.38/28.80%, peak RSS 213/234 MiB,
loop p99 34.5/36.7 ms and three SQL connections each, two busy at peak.
Generator CPU was 28.92%, peak RSS 364 MiB and heap grew 115 MiB during
that stage while retaining receipts. The 10,000 stage was incomplete.
Only 2,369 MiB was free against 3,588 required. This is a host resource
limit. Server saturation was not measured.

The 50-fan continuous run delivered 5,000/5,000 with 137.33 ms p95 and
183.58 ms maximum. Eleven recovery scenarios delivered 13,050/13,050,
including 235 missed balls across a round change and gateway migration.
Subscriber recovery took 306 ms, publisher recovery 245 ms and gateway
restart including 25 reconnects 3.72 seconds. The browser clock test
measured 11 ms calculated start difference with 950 ms artificial delay
and one hour of wall clock error. Separate headless WebGL samples averaged
33 fps Auto and 29 fps Low across 87 and 69 intervals. Desktop target missed.
No hardware phone, long GPU soak, production or staging tests were run.

The first mixed run stopped after 124 balls with 50 unexpected disconnects
and a four-hour gap between clock samples. Its failed report is retained
locally. The unchanged rerun passed 200 balls (10,000 receipts), 1,147 picks,
1,073 awards, 74 pending picks, 29 completed settlements, no partial
settlements and no missed leaderboard revisions. The moderation fixture
workload passed 30 balls (1,500 score receipts). Both removed schemas,
subscriptions and publication watermarks.

For rollback, redeploy the previous application build and drain gateways.
No database changes or new production settings are required. Keep the same
JWT key and channel prefix. Confirm readiness, replay and outbox progress.
