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
