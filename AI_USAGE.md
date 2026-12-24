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
