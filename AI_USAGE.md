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
