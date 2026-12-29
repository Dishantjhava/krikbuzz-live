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
