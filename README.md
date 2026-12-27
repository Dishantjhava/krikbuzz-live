<div align="center">

# 🏏 Krikbuzz Live

### No ball gets lost, even when the connection does

A real-time match centre for a simulated India vs Australia T20

[![Live demo](https://img.shields.io/badge/Live_demo-open-e63946?style=for-the-badge)](https://krikbuzz-live-n8gq.onrender.com)

![Tests](https://img.shields.io/badge/tests-171_passing-2ea44f) ![TypeScript](https://img.shields.io/badge/TypeScript-3178c6) ![PostgreSQL](https://img.shields.io/badge/PostgreSQL-336791) ![Redis](https://img.shields.io/badge/Redis-d82c20) ![WebSockets](https://img.shields.io/badge/WebSockets-444)

[Features](#-features) · [How it works](#-how-it-works) · [Results](#-measured-results) · [Run locally](#-run-locally)

<img src="docs/screenshots/match-centre.png" alt="Live match centre" width="100%">

</div>

> Built for the India AI Open 2026 (Full Stack). No account is needed to watch. On Render's free tier, the first visit after an idle period can be slow.

**Docs:** [Architecture](ARCHITECTURE.md) · [Performance](PERFORMANCE.md) · [AI usage](AI_USAGE.md) · [Walkthrough](WALKTHROUGH.md)

---

## ✨ Features

- **Live scoring:** scoreboard, both innings, ball-by-ball history with filters, innings replay highlights
- **Predictions:** one pick per fan per over, locked on the first delivery, 10 / 3 / 0 points, live leaderboard
- **Fan chat:** rate limited, AI moderated, recovers missed messages
- **Ask the match:** answers computed from stored balls, with the balls shown as evidence
- **Accounts:** signup, JWT login, Argon2 password hashing, server-enforced fan and admin roles

<table>
<tr><th width="50%">Ask the match</th><th width="50%">Over predictions</th></tr>
<tr><td><img src="docs/screenshots/ask-and-scorecard.png" alt="Ask the match and scorecard"></td><td><img src="docs/screenshots/predictions.png" alt="Predictions and leaderboard"></td></tr>
<tr><th colspan="2">Moderated fan chat</th></tr>
<tr><td colspan="2" align="center"><img src="docs/screenshots/fan-chat.png" alt="Fan chat" width="70%"></td></tr>
</table>

## ▶️ Try it in 60 seconds

1. Watch the score update ball by ball.
2. Go offline in DevTools, wait a few balls, then reconnect. The missed balls are replayed in order.
3. Create a fan account and predict the runs in the next over.
4. Post in the fan chat.
5. Use **Ask the match**: "Top scorer?" or "Biggest over?"

---

## 🔄 How it works

```mermaid
flowchart LR
    S[Simulator] -->|one transaction| P[(PostgreSQL<br/>ball + score + outbox)]
    P --> O[Outbox publisher]
    O --> R[(Redis Pub/Sub)]
    R --> G[WebSocket gateway]
    P -->|verify and replay| G
    G --> B[React client]
    B -.->|reconnect with last sequence| G
```

PostgreSQL is the source of truth. Redis only says that something changed. If Redis drops a message, the gateway finds the gap in PostgreSQL and fills it.

## 🧩 Problems solved

| Problem | Solution |
| --- | --- |
| A score could be saved but never announced | Ball, score and outbox entry commit in one transaction |
| Redis Pub/Sub keeps nothing for offline fans | Sequence-numbered replay from PostgreSQL |
| A lost final notification left fans one ball behind (1,501 ms in a test) | Shared 500 ms reconciliation check; slowest measured recovery fell to 468.50 ms |
| A pick could race the first delivery | Database row locks decide who was first |
| A crash during settlement could double-award points | Paged, resumable, idempotent settlement |
| Chat messages could commit out of order and be skipped | Sequence allocated under a locked row |
| "Wickets Australia took" was confused with wickets lost | Separate bowling and batting operations, checked against stored balls |

## 🤖 AI that cannot invent the score

The model never calculates statistics. It may only propose a typed plan or pick from supplied facts. The server validates that output and computes every number from the database. If validation fails, the app falls back to the **Scorebook**.

| Task | Model (Cloudflare Workers AI) | Production status |
| --- | --- | --- |
| Chat moderation | `@cf/meta/llama-guard-3-8b` | **On**, fails closed |
| Commentary | `@cf/ibm-granite/granite-4.0-h-micro` | Off |
| Ask and summary | `@cf/google/gemma-4-26b-a4b-it` | Off |

Generation is switched off in production (`AI_GENERATION_ENABLED=false`) to stay within a free budget, so commentary, Ask and highlights are currently served by the Scorebook. When enabled, database-backed daily limits cap the calls.

---

## 📊 Measured results

| Test | Result |
| --- | --- |
| Automated tests (27 December 2026) | 171 of 171 passed across 20 files |
| Local: 50 clients, 200 balls, 2 server processes | 10,000 of 10,000 receipts, 0 missing, 0 duplicates, max 193.88 ms |
| Local: replay of 5,000 missed balls | All recovered in order in about 0.9 s |
| Live Render app: 50 connections, 10 balls (external test) | 500 of 500 receipts, P95 149 ms, P99 153 ms, max 365 ms |

Local figures use loopback without TLS. The live figure is one small sample from a warm deployment with uncalibrated clocks. Neither proves large-scale capacity.

## 📈 Scaling to 100,000 fans (design, not tested)

Fan-out still costs one write per viewer. The plan is more gateways behind a WebSocket-aware load balancer, jittered reconnects, and measuring database pool waits, memory and bandwidth before adding caches or read replicas. Details are in [ARCHITECTURE.md](ARCHITECTURE.md).

---

## 🛠️ Tech stack

TypeScript · React 19 · Vite · Fastify 5 · WebSockets · PostgreSQL · Redis · Zod · Vitest · Playwright · Docker

## 💻 Run locally

<details>
<summary><b>Show setup steps</b></summary>

Requires Git, Node.js 24 and Docker. Clone this repository, then:

```bash
npm ci
npm run setup   # creates .env and starts PostgreSQL and Redis
npm run dev     # http://localhost:3000
npm test
```

On Windows PowerShell use `npm.cmd` if `npm` is blocked. See `.env.example` for configuration and never commit `.env`.

For a local admin, sign up `admin@example.test`, run `npm run grant-admin -- admin@example.test`, then sign in again.

</details>

## 🤝 Built with AI

Codex assisted with planning, code, tests, documentation and debugging. Claude helped with this README and release checks. The stadium image was generated with OpenAI image generation. Real provider failures and corrections are recorded in [AI_USAGE.md](AI_USAGE.md).
