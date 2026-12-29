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
Auto steps down after six intervals over 38 ms and up after 120 below 24 ms.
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
