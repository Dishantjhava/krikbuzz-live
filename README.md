# Krikbuzz Live

A real-time match centre for a simulated India vs Australia T20, with live scoring, over predictions, moderated fan chat and match questions.

**Submitted app** · https://krikbuzz-live-n8gq.onrender.com (free hosting, so the first load after idle can be slow)

This branch adds post-submission improvements to Ask, login capacity and AI diagnostics. [Run the new branch locally](docs/review.md) to review them. Create your own fan account to try predictions and chat.

![Krikbuzz Live match centre](docs/screenshots/match-centre.png)

## Overview

Every ball is stored in PostgreSQL and pushed to viewers over WebSockets. A viewer who disconnects receives the missed balls, in order, on reconnect. Built for the India AI Open 2026 (Full Stack).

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

## Verification

| Test | Result |
| --- | --- |
| Branch checks | 182 Vitest tests and 24 Chromium tests passed |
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
