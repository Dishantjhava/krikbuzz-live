# Krikbuzz Live

See [Phase 3 match analysis](docs/phase-3.md) for the interactive shot wheel,
pitch density, chase estimates, partnerships and Director camera.

See [scalability and recovery](docs/scalability.md) for local verification,
capacity limits, operational diagnostics and replica planning.

A real-time match centre for a simulated India vs Australia T20, with live scoring, over predictions, moderated fan chat and match questions.

**Submitted app** · https://krikbuzz-live-n8gq.onrender.com (free hosting, so the first load after idle can be slow)

This checkout includes local improvements since the submission tag at `6cda502`. [Review locally](docs/review.md) to try them. Create your own fan account to try predictions and chat.

![Krikbuzz Live match centre](docs/screenshots/match-centre.png)

## Overview

Every ball is stored in PostgreSQL and pushed to viewers over WebSockets. A viewer who disconnects receives the missed balls, in order, on reconnect. Built for the India AI Open 2026 (Full Stack).

## Stadium view

Open **Match centre** to follow the latest delivery in 3D. Pick an over in **Runs per over**, then select a ball for a replay. **Go live** returns to the newest ball. The scoreboard continues updating throughout. The camera menu offers Broadcast, Side on and Aerial views. Pause or scrub to inspect a particular moment.

The scoreboard spans the page above the replay. In **Delivery analysis**, choose **Shot** for direction and distance or **Pitch** for the bounce point. Speeds, paths and dismissals come from the simulated delivery. Older balls without tracking retain their original scores and an illustrative replay. [Stadium review guide](docs/stadium.md)

## Features

- **Live scoring:** scoreboard, both innings, filtered ball-by-ball history and innings highlights
- **Predictions:** one pick per fan per over, locked on the first delivery, with a live leaderboard
- **Fan chat:** rate limited, AI moderated and recoverable after reconnect
- **Ask the match:** answers computed from stored balls, with supporting evidence
- **Accounts:** JWT authentication, Argon2 password hashing and server-enforced roles

## Architecture

```mermaid
flowchart LR
    S[Simulator] --> P[(PostgreSQL)]
    P --> O[Outbox publisher]
    O --> R[(Redis Pub/Sub)]
    R --> G[WebSocket gateway]
    P --> G
    G --> B[React client]
```

PostgreSQL is the source of truth. Redis only signals that something changed, and the gateway repairs any gap from the database.

## Engineering decisions

| Concern | Approach |
| --- | --- |
| Saved but unannounced balls | Ball, score and outbox entry commit in one transaction |
| Missed messages | Sequence-numbered replay from PostgreSQL |
| Late predictions | Database row locks order each pick against the first delivery |
| Settlement failures | Paged, resumable and idempotent processing |
| Invented statistics | The server validates model output and computes all numbers |

## AI

| Task | Model (Cloudflare Workers AI) | Production |
| --- | --- | --- |
| Chat moderation | `llama-guard-3-8b` | Enabled, fails closed |
| Commentary | `granite-4.0-h-micro` | Disabled |
| Ask and summary | `gemma-4-26b-a4b-it` | Disabled |

Generation is disabled to stay within a free budget. Commentary, Ask and highlights currently use deterministic scorebook logic.

**Local AI follow-up.** Automatic generation still defaults to off. After migration 009, `AI_COMMENTARY_MODE=highlights` lets the worker try at most one eligible wicket, four, six or innings finish per minute. The default `every` policy attempts recent deliveries while capacity remains. Both use the same UTC ledger as the optional smoke CLI. Two units allow eight commentary, four Ask and two summary reservations per day.

Try “How many runs did Suryakumar Yadav score in the first innings, and how many legal deliveries did he face?” and open **Show the balls**. Statistics always come from stored deliveries. The UI distinguishes interpretation from the Scorebook calculation. A selected recap stays pinned while newer innings arrive. [Review the counters and limits](ARCHITECTURE.md#operator-evidence) before considering a live provider check. Synthetic fixture results cannot verify Cloudflare access or cost.

### Local provider deadlines

Automatic generation remains off. The local defaults are 4,000 ms for commentary, 6,000 ms for Ask and 8,000 ms for a recap. Each timeout accepts whole milliseconds from 1,000 to 8,000. A malformed value blocks that task before spending. Run `npm.cmd run ai:status` to check the effective runtime values and the current database day without calling a model.

Dishant's revised Ask smoke passed in 1,074 ms at the normal six-second deadline. A separate summary smoke failed with HTTP 400 and code 8007 before validation. The smaller recap schema still needs a [single-task check](docs/review.md#summary-only-verification). Each admitted smoke spends a real reservation even with automatic generation disabled.

When the server independently recognizes the whole question, a rejected interpretation still permits a verified **Scorebook** answer. Only an exact match earns the provider label. Ambiguous and unsupported questions stop before inference. The smoke command tests the model itself and fails on disagreement.

## Verification

| Test | Result |
| --- | --- |
| Phase 1 local checks | 204 Vitest tests and 27 Chromium tests passed |
| Two local gateways with synthetic AI at `9e85265` | 10,000 of 10,000 score receipts, p95 128.95 ms |
| Local mixed burst on this branch | 60 viewers, 360/360 score receipts, 20/20 Scorebook answers |
| Local, 50 clients and 200 balls | 10,000 of 10,000 receipts, max 193.88 ms |
| Deployed, 50 clients and 10 balls (external test) | 500 of 500 receipts, P95 149 ms |

These are small samples and do not establish large-scale capacity. See [the scaling design](ARCHITECTURE.md) for the 100,000-viewer target.

## Getting started

Requires Git, Node.js 24 and Docker.

```bash
npm ci
npm run setup   # creates .env and starts PostgreSQL and Redis
npm run dev     # http://localhost:3000
# In a second terminal after startup
npm run ai:status
npm test -- --maxWorkers=1
npm run test:burst
```

On Windows PowerShell use `npm.cmd` if `npm` is blocked. See `.env.example` for configuration.

To create a local admin, sign up as `admin@example.test`, run `npm run grant-admin -- admin@example.test` and sign in again.

## Screenshots

<details>
<summary>Ask the match, predictions and fan chat</summary>

![Ask the match and scorecard](docs/screenshots/ask-and-scorecard.png)
![Predictions and leaderboard](docs/screenshots/predictions.png)
![Fan chat](docs/screenshots/fan-chat.png)

</details>

## Documentation

- [Architecture](ARCHITECTURE.md)
- [Performance](PERFORMANCE.md)
- [Walkthrough](WALKTHROUGH.md)
- [AI usage and contributions](AI_USAGE.md)
- [Windows setup, offline checks and optional live model checks](docs/review.md)
