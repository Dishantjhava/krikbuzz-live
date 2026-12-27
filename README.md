# Krikbuzz Live

A mobile match centre for a **simulated** India vs Australia T20. Watch without an account, inspect both innings and filter the ball history. The match is fictional. All scores come from our own simulator.

Read [the walkthrough](WALKTHROUGH.md) for the interview and [the design notes](ARCHITECTURE.md) for the data flow.

## Open in VS Code

1. Install [VS Code](https://code.visualstudio.com/download), [Git](https://git-scm.com/downloads), [Node.js 24](https://nodejs.org/en/download) and [Docker Desktop](https://www.docker.com/products/docker-desktop/). Linux users can use Docker Engine and Compose v2. Start Docker.
2. In **Extensions** (`Ctrl+Shift+X` or `Cmd+Shift+X`), search for `@id:openai.chatgpt`. Install [Codex by OpenAI](https://marketplace.visualstudio.com/items?itemName=openai.chatgpt) and sign in from its sidebar if you want coding help. No editor extension is required to run this app.
3. Extract the complete ZIP, including the hidden `.git` folder. Use **File → Open Folder** and select `krikbuzz-live`, the folder containing `package.json`. Open **Terminal → New Terminal**. If Windows blocks npm.ps1, select **Command Prompt** from the terminal profile menu.
4. Run each line in order. The first Docker image download can take a few minutes.

```sh
git log --oneline
node --version
docker compose version
npm ci
npm run setup
npm run dev
```

Open **http://localhost:3000**. Check **http://localhost:3000/api/health** for `{"status":"ok"}`. The first ball will appear automatically. Use **Ctrl+C** to stop the servers. Use `docker compose stop` to stop PostgreSQL and Redis. To resume, run `npm run setup` and `npm run dev`. Running setup again keeps the original credentials and volume.

| Command                                                       | Why it exists                                                                                   |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `git log --oneline`                                           | Verify that the ZIP retained the commits. There is no need for another git init.                |
| `npm ci`                                                      | Reproduce the versions recorded in package-lock.json.                                           |
| `npm run setup`                                               | Generate local secrets once and wait for PostgreSQL and Redis to become healthy.                |
| `npm run dev`                                                 | Run Vite on port 3000 and Fastify on 3100. Vite proxies /api and /ws to Fastify.                |
| `npm test`                                                    | Run cricket, PostgreSQL, Redis and API tests. Keep both services running.                       |
| `npm run test:redis`                                          | Verify Node connectivity, a test message and a failed connection.                               |
| `npm run test:outbox`                                         | Test ordering, rollback, retries, restarts, retention and local publication latency.            |
| `npm run test:gateway`                                        | Test real WebSocket clients, two processes, Redis recovery and local delivery latency.          |
| `npm run test:replay`                                         | Exercise ordered recovery and measure 10, 100, 1,000 and 5,000 missed deliveries locally.       |
| `npm run build` then `npm start`                              | Type-check, build the UI and serve everything from one process on port 3000. Stop dev first.    |
| `npx playwright install chromium` then `npm run test:browser` | Install the test browser once, build and test the actual UI with a temporary PostgreSQL schema. |

The tests create and remove dedicated schemas in the configured database. Use a local development database with permission to create schemas. Set CHROMIUM_PATH if you want the tests to use an existing Chromium binary.

## Redis setup for Day 2, Milestone 1

If you already have a Day 1 checkout, stop the development servers and run `npm ci` and `npm run setup`. Keep your existing `.env` and PostgreSQL volume. PostgreSQL stays on `127.0.0.1:55432`. The Node client defaults to `redis://127.0.0.1:56379` when `REDIS_URL` is absent. New setups include this address in `.env`. Set `REDIS_URL` to override the client address.

```sh
docker compose ps
docker compose exec redis redis-cli ping
npm run test:redis
```

Both services should show `healthy`. Expect `PONG` inside Redis and two passing tests from Node. If only the Node check fails, check the host port and `REDIS_URL`. The local Redis service has no password and publishes its port on loopback only. Keep this configuration local.

## Day 2, Milestone 2 · Observe committed deliveries

Run `npm run setup` and `npm run dev` as usual. Fastify applies `002_delivery_outbox.sql` on startup. Keep the existing database and credentials. Only future inserts are queued. The in-process worker runs automatically and the gateway checks PostgreSQL independently during Redis outages.

In another terminal, subscribe to new balls. Press Ctrl+C to exit.

```sh
docker compose exec redis redis-cli SUBSCRIBE match:demo
```

The JSON event includes `matchId` and `seq`. Treat this pair as the identity. A retry can repeat an event. For independent databases sharing Redis, set a distinct `REDIS_CHANNEL_PREFIX` per database (default `match`). Use the same prefix on all servers for one database. The publisher needs permission for Lua scripts, reading and writing its last-sequence key and publishing on the channel.

To inspect recent attempts without changing data, run

```sh
docker compose exec db psql -U krikbuzz -d krikbuzz -c "SELECT match_id, seq, failures, available_at, published_at FROM delivery_outbox ORDER BY created_at DESC LIMIT 10"
```

A blank `published_at` indicates pending or leased work. After repeated failures, recovery probes run every 15–30 seconds to reduce outage traffic. Allow time for the next probe and backlog drain. Check Redis connectivity, permissions and the channel prefix if the oldest pending sequence stays stuck or sequence mismatch warnings recur. A timestamp means Redis accepted the command even if nobody was listening. Published entries expire through batched cleanup after seven days. All balls remain in PostgreSQL.

Run `npm run test:outbox` with both services up. Tests use isolated PostgreSQL schemas and Redis channels. They start temporary Node processes on ephemeral ports and simulate an unreachable Redis endpoint without stopping Docker services.

## Day 2, Milestone 4 · Ordered replay on the public WebSocket gateway

The native endpoint is `/ws?matchId=<id>&since=<seq>`. Run the app normally, open http://localhost:3000 and try this in the browser console. The console example creates an additional, ball-only connection alongside the app.

```js
const { matches } = await fetch('/api/matches').then((res) => res.json());
const demo = matches.find((match) => match.id === 'demo');
const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
const feed = new WebSocket(
  `${scheme}://${location.host}/ws?matchId=demo&since=${Math.max(0, demo.seq - 5)}`,
);
feed.onmessage = (event) => console.log(JSON.parse(event.data));
// Run feed.close() when finished.
```

Connect directly to Fastify on port 3100 in development or through the Vite proxy on 3000. The production server shares port 3000 with HTTP. Use WSS behind a TLS proxy that forwards WebSocket upgrades. Set `WS_ALLOWED_ORIGINS` to a comma-separated list of exact browser origins including scheme and any port. It defaults to `http://localhost:3000,http://127.0.0.1:3000`. Clients without an Origin header can watch publicly. Never put a token or password in the URL. Application messages from clients are forbidden.

The example asks for the last five balls, or all available balls for a new demo. Each frame contains the original stored `ball` plus `matchId`. For `since=100` and a head of 105, expect 101–105 in ascending order, then live ball 106. Use `since=0` for the entire match including earlier rounds. The server pages through history without truncating it. Avoid logging a long history to a browser console.

A cursor is the last contiguous sequence the spectator has **applied**. Keep one per match. Reconnect with that value, ignore identities already applied and never advance past a hole. The server repairs gaps from PostgreSQL automatically, including a missing final notification via a shared 500 ms check per active match per gateway. Recovery can take longer with a backlog or an outage. Network delivery can repeat across reconnects.

Malformed parameters return HTTP 400, rejected origins 403, unknown matches 404 and future cursors 409. Unavailable subscriptions can return 503. A normal HTTP GET to `/ws` returns 426. A spectator sending application data is closed with 1008, oversized messages with 1009. Slow or unresponsive sockets may be terminated without a close frame.

When busy, the gateway can reject an upgrade with 503 or close an interrupted stream with 1013. Retry with jittered backoff from your last applied sequence. A missing history row or failed replay interrupts only the affected replay. A failed shared verification or a full match queue interrupts that match on this gateway. The HTTP history route remains available at `GET /api/matches/demo/balls?since=100`.

Run `npm run test:replay` with PostgreSQL and Redis running. The tests use temporary schemas, separate channels and real WebSocket clients. See [the walkthrough](WALKTHROUGH.md) for the measurements and [the architecture](ARCHITECTURE.md) for limits and failure handling.

## Day 2, Milestone 5 · Browser synchronization

Open DevTools → Network, reload the match centre and select the WS filter. The initial `GET /api/matches` supplies the score and sequence. One socket follows at `/ws?matchId=demo&since=<snapshot.seq>` on the current host. HTTPS pages use WSS. Keep your exact browser origin in `WS_ALLOWED_ORIGINS` when using a different host or port.

The Day 2 React client introduced the `krikbuzz.v1` WebSocket subprotocol. Both v1 and the current v2 receive `catchingUp` and `synced` control messages alongside the original ball frames. The badge turns Live when the synchronization sequence matches the locally applied score. Switching between match views keeps the same connection.

Try Offline in DevTools, wait for a few balls and go online. The previous score stays visible while offline. On return the browser resumes from its last applied ball, shows the restored count briefly and continues live. Retry now restarts the attempt manually. A scoring mismatch triggers an explicit snapshot refresh. There is no recurring HTTP match timer. Authentication and older history still use HTTP.

## Day 2, Milestone 6 · Local verification

Run the following commands individually with local PostgreSQL and Redis running. The load tools launch their own servers on loopback ports and use temporary schemas and Redis namespaces. Keep the main latency measurement separate from other tests. Generated reports in `benchmarks/` replace the corresponding local results.

```sh
npm test
npm run test:browser
npm run test:load -- 200
npm run test:recovery
npm run test:capacity
```

The healthy test defaults to 100 balls if the count is omitted. The 200-ball run takes about nine minutes at normal simulator cadence. The recovery command injects controlled failures and the optional capacity run checks memory before proceeding. See [PERFORMANCE.md](PERFORMANCE.md) for local measurements, limits and the remaining deployed test.

## Day 3, Milestone 1 · Submit a prediction

Start the API normally. Startup applies `003_predictions.sql` once. To verify without running the development simulator, use `npm test -- tests/predictions.test.ts` with local PostgreSQL and Redis running. The tests use temporary schemas and loopback servers.

While over 5 is in progress, an authenticated fan can pick the total runs for over 6. The offer stays open after ball six until the next over starts. Even a wide or no-ball starts it. The request body has exactly three fields. Use integers for innings (1–2) and over (1–20), and one of `0-5`, `6-10`, `11+` for the bucket.

```http
POST /api/matches/demo/predictions HTTP/1.1
Authorization: Bearer <token>
Content-Type: application/json

{"innings":1,"over":6,"bucket":"6-10"}
```

Example HTTP 201 response with illustrative values

```json
{
  "prediction": {
    "matchId": "demo",
    "round": 3,
    "innings": 1,
    "over": 6,
    "bucket": "6-10",
    "submittedAt": "2026-12-26T09:15:00.125Z"
  }
}
```

Send the optional header `X-Prediction-Round: 3` to require target round 3. Keep the original header on retry. A mismatch returns 409 `STALE_ROUND`. The server alone chooses the round. After a finished chase the next opener belongs to the following round, even before the scoreboard resets. Without the guard a delayed request can match an identical offer in a later round.

Invalid fields or guards return 400, missing or invalid authentication 401, and unknown matches 404. A 409 `WINDOW_CLOSED` means the requested over is unavailable. A 409 `DUPLICATE_PREDICTION` includes your original `prediction` for that target round, even after locking while the round is still selected. Compare the receipt after a lost response. A different bucket cannot replace the winner. Refresh match state after a stale round or window conflict. The API offers no historical receipt lookup across rounds.

## Accounts and configuration

- Use **Sign in → New here? Create account**. Choose any test name, an email like `fan@example.test` and a unique local password of 8–128 characters. No shared password or preconfigured admin is shipped.
- For an admin test, sign up a second local account with `admin@example.test`. Run `npm run grant-admin -- admin@example.test` in a new terminal. Sign in again to refresh the displayed role. This command requires direct database access. The public signup API always creates a fan.
- Setup creates `.env` automatically. Keep it private. See [.env.example](.env.example) for variable names. Losing the file while keeping a populated volume will require recovering the original database password.
- Before committing your own work, run `git config user.name` and `git config user.email` locally. Set the correct identity for this repository if needed. Day 1 commits were authored by Codex. Keep meaningful work on its actual day. Avoid rewriting or backdating history.
- No GitHub remote is configured in the ZIP. Once you have reviewed the history and are ready to publish, use **Source Control → Publish to GitHub** in VS Code. Use one repository across workspaces and pull before resuming elsewhere. The competition requires a public repo and a separate public running app by submission.

## Feature status and AI usage

Day 1 includes authentication, role checks, the perpetual demo while the service is running, ordered HTTP replay, a mobile scoreboard, innings tables, delivery filters, account controls and offline feedback. Day 2 adds Redis, a PostgreSQL outbox and a WebSocket gateway with ordered replay. React now follows the socket and automatically resumes after a disconnect. Day 3 adds authenticated predictions, transactional locking, settlement and live round standings in the Predict tab. Day 4 adds moderated fan chat with ordered recovery. AI commentary, Ask, innings highlights, deployment and live-link verification remain planned. See the [AI usage log](AI_USAGE.md).

Codex assisted with planning, code, tests, documentation and debugging. OpenAI image generation supplied the illustrative stadium background. The match centre uses local fonts via Fontsource and flags from flag-icons. All displayed delivery descriptions are deterministic labels. No runtime LLM, API key or paid model call is involved in Day 1.

## Day 3, Milestone 2 · Automatic settlement

Startup applies `004_settlement.sql` and starts a worker per API process. Run `npm test -- tests/settlement.test.ts` with PostgreSQL running. Correct picks earn 10 points, neighbours earn 3 and opposite buckets earn 0. A started over cut short by an innings finish counts. A void pick has no award.

## Day 3, Milestone 3 · Standings

`GET /api/matches/demo/leaderboard?limit=10&offset=0` returns the current round, version, entries, more and me. Limit defaults to 10 (1–50), offset defaults to zero. Send an optional Bearer token for your standing even outside that page. Empty boards return an empty array and null me. Rankings include both innings. Equal totals share rank, for example 1, 2, 2, 4. Restart pagination if round or version changes.

WebSocket clients opting into `krikbuzz.v2` also receive a public top-ten `leaderboard` frame on join and revision changes. Plain clients receive only balls and `krikbuzz.v1` keeps its synchronization markers.

## Day 3, Milestone 4 · Predict on mobile

Open **Predict** or `/#predict`. Choose a runs bucket and submit once. The match remains visible above the offer. Sign in to see your recent picks and own rank. The leaderboard is public. On mobile use **Ranks ↓** to jump to it. Use **Show more** for additional participants. New rounds reset standings.

`GET /api/matches/demo/predictions` returns the snapshot head, current offer (or null) and up to four recent picks belonging only to the verified caller. Without a token recent is empty. Startup applies migration 005 for this lookup. Browser tests use controlled fixtures. Set `CAPTURE_PREDICTIONS=1` before `npm run test:browser` to write review screenshots under ignored `playwright-report/day3/`.

## Day 3, Milestones 5 and 6 · Verify predictions on Windows

For a fresh checkout start Docker Desktop, install Node 24 and run these PowerShell commands in the project root. On an existing install keep the original `.env` and database volume. Startup serializes migrations, applies missing filenames once and preserves the demo snapshot. No migration was added for these milestones.

```powershell
npm.cmd ci
npm.cmd run setup
docker compose ps
npm.cmd run dev
```

Open `http://localhost:3000/#predict`. For isolated checks only Docker PostgreSQL and Redis need to stay running. Skip the dev command when project ports are busy. The test processes bind their own loopback ports. With an existing Chrome installation in the standard Windows location run the commands below. Alternatively install Chromium with `npx.cmd playwright install chromium` and leave CHROMIUM_PATH unset.

```powershell
$env:CHROMIUM_PATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
npm.cmd test
$env:CAPTURE_PREDICTIONS = 'review'
npm.cmd run test:browser
Remove-Item Env:CAPTURE_PREDICTIONS
.\node_modules\.bin\prettier.cmd --check .
git diff --check
```

The browser script runs `tsc --noEmit`, the production Vite build and Playwright. The review flag saves four ignored PNGs under `playwright-report/day3/review-*.png`. See the [two-account demonstration](WALKTHROUGH.md#day-3--recovery-demonstration) and [Day 3 performance report](PERFORMANCE.md#day-3--predictions-and-standings).

Run the following optional measurements **one at a time** on a local test installation. Keep the laptop awake, allow about nine minutes for each live run and avoid concurrent builds. Each run writes a new file under `benchmarks/day3/`. Keep the Day 2 scripts separate because they use fixed report names.

```powershell
npm.cmd run test:day3:plain
npm.cmd run test:day3:mixed
npm.cmd run test:day3:faults
$env:DAY3_BROWSER_REPORT = '1'
.\node_modules\.bin\playwright.cmd test --grep 'measures visible settlement'
Remove-Item Env:DAY3_BROWSER_REPORT
```

For a separate cleanup check run `node --import tsx tests/load/cleanup.ts`. It deliberately exits 1 after a committed delivery. Check the latest injected-failure report for the intentional reason, `schemaGone: true`, zero subscribers and zero watermark. All other acceptance failures also exit unsuccessfully. Keep their reports when investigating.

## Day 4 · Moderated match chat

After setup, configure **server-only** `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` and `AI_MODERATION_MODEL=@cf/meta/llama-guard-3-8b` in the private root environment. Never prefix these with VITE_. Keep the API token scoped to Workers AI. Restart the API to read changes. Migration 006 adds isolated chat tables without changing cricket data. The demo keeps one chat history across rounds.

- Public `GET /api/matches/demo/chat` returns the latest 30 approved messages in ascending order and a more flag. Use a single exclusive `before` or `after` sequence with `limit` from 1 to 50.
- Authenticated `POST /api/matches/demo/chat` takes only `{"text":"What a finish!"}` with Bearer authentication and JSON content type. Send 1–280 Unicode code points after trimming. Hindi and emoji are supported. Sender aliases are match-specific pseudonyms so account names, emails and account IDs stay out of chat. Anyone can read approved text. Avoid posting personal data.
- A committed post returns 201. An optional `Idempotency-Key` (1–96 ASCII letters, digits, dots, underscores, colons or hyphens) scopes retries to a match and account. Repeating a committed key returns the original message with 200 or 409 for different trimmed text. Concurrent first attempts may consume more than one inference. Only one message can commit.
- Invalid input returns 400, missing authentication 401, unknown match 404, denied content 422 and a sixth attempt 429 with Retry-After seconds. PostgreSQL locks a row per account across all matches and gateways, keeping at most five attempts from the last ten seconds. Simultaneous times count separately. Timestamps expire at exactly ten seconds and are pruned on the next admission. Invalid requests, previously committed retries and rate rejections cost no slot. Other valid attempts count, including blocks and outages.
- A dependency failure, ambiguous classification, quota exhaustion or overload returns retryable 503. Four concurrent moderation slots per process have no waiting queue. The shared PostgreSQL request budget defaults to 100 reservations per UTC day, configurable with `AI_DAILY_REQUESTS` on every instance. Zero disables requests. An upstream 429 starts a shared 60-second cooldown. Reservations include failed calls. There are no automatic inference retries. A request cap cannot guarantee a free bill because Cloudflare meters neurons and other apps can share the allocation.
- The [model](https://developers.cloudflare.com/workers-ai/models/llama-guard-3-8b/) receives only the submitted text as a user message. The adapter checks the envelope and [output schema](https://developers.cloudflare.com/workers-ai/models/llama-guard-3-8b/schema-output.json) with a 3.5-second deadline. A targeted local rule catches some direct insults and instruction overrides. It can misread context and miss slang, code-switching or obfuscation. Production always requires an explicit AI allow. Shutdown totals include verdict counts, latency, throttles and returned token counts.

Run `npm.cmd run test:chat` for offline tests. Only after checking [free usage and billing](https://developers.cloudflare.com/workers-ai/platform/pricing/) in your account, run `npm.cmd run smoke:moderation -- --confirmed-free` once. This separate direct model check bypasses the application budget, sends at most two synthetic examples and stops on provider failure. The offline tests establish application behavior only.

### Day 4 review on Windows

Open **Chat** at `/#chat`. A second connection uses `/ws/chat?matchId=demo&since=0` with its own cursor. Enter sends and Shift+Enter inserts a line break. During composition Enter stays with the input method. Account changes discard private drafts. Check the public list before choosing **Retry send** after a lost response. Retries of unchanged text reuse the request key in the current composer. Leaving the tab or reloading discards the draft and key.

The following PowerShell checks use isolated schemas and ephemeral loopback ports. They leave an occupied port 3000 alone. Run each separately with local services available. The UI tests provide their own two accounts, messages and offline moderator. No provider credentials are needed for these checks.

```powershell
npm.cmd run setup
$env:CHROMIUM_PATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
npm.cmd run test:chat -- --maxWorkers=1
$env:CAPTURE_CHAT = '1'
npm.cmd run test:browser -- --grep 'chat '
Remove-Item Env:CAPTURE_CHAT
npm.cmd run test:day4
npm.cmd test -- --maxWorkers=1
npm.cmd run test:browser
.\node_modules\.bin\prettier.cmd --check .
git diff --check
```

The capture flag writes ignored `playwright-report/day4/chat-390.png` and `chat-1440.png`. The optional load command writes a new timestamped JSON under `benchmarks/day4/`. See [the results](PERFORMANCE.md#day-4--chat-and-score-traffic) and [recovery design](ARCHITECTURE.md#day-4--chat-ordering-and-recovery). For an interactive test of quota failure, start a separate local API with `AI_DAILY_REQUESTS=0` in the shell. On a fresh valid attempt expect 503 while the score keeps updating. Ordinary successful posts in the application invoke the real provider, so check billing before sending.

## Delivery commentary

Migration 007 creates a scorebook entry alongside each new ball. Existing balls remain readable without a paid backfill. The feed shows the recorded result immediately. With server generation enabled, one shared writer result can upgrade that row. Scorebook means no verified model line is available. A wicket alone cannot establish how a batter was dismissed.

Generation defaults off. Keep the example model IDs and AI_GENERATION_ENABLED=false for ordinary use. Only the server reads credentials. Chat moderation has its own switch and budget. No generation smoke test or live coverage is implied by local tests.

## Ask the match

Try “Which over cost Australia the most?”, “Gill runs”, “Sabse zyada run kisne banaye?” or “Fastest ball?”. Open **Show the balls** and use the over chart or arrows. Back to live returns focus to the current score. A partial over is excluded from completed-over comparisons. Names and questions outside the small supported vocabulary can require clarification.

Public POST /api/matches/demo/ask accepts `{"question":"Who is the top scorer?"}` and returns `{"answer":"…"}`. Add `?evidence=1` for the pinned book and focus. Disabled generation uses the labelled scorebook parser. When enabled, the model must independently identify the same operation, player and innings. A provider outage returns 503. Retry after a 409 round change or a 429 limit.

## Innings replay

At the break, open any of three highlights to inspect the underlying innings. The selector retains the latest four finishes across rounds. The initial scorebook recap remains usable during an outage. An approved AI selection replaces it in place. In a one-ball chase, three facts may refer to that same delivery.

## Bounded Windows demo

Use Node.js 24 and Docker Desktop. Keep real credentials in the existing private server environment. Do not paste them into a client, question, screenshot or command. Ordinary local development uses the scorebook.

```powershell
$env:AI_GENERATION_ENABLED='false'
npm.cmd ci
npm.cmd run setup
npm.cmd run build
$env:PORT='3188'
$env:WS_ALLOWED_ORIGINS='http://127.0.0.1:3188'
npm.cmd start
```

Open http://127.0.0.1:3188 using an available port and matching origin. Startup runs migrations. Chat posting can independently use the existing live moderation adapter when configured. Avoid live chat and all smoke commands while billing is uncertain. Stop the server with Ctrl+C.

### Optional live verification

**Only after the account owner checks the plan, other Workers usage, remaining daily allowance and token permissions**, use the same PowerShell session and migrated database. These commands send synthetic inputs to the real provider. The flag acknowledges your billing check. It cannot ensure the calls are free. Smoke is independent of the background writer switch. Leave that switch off.

```powershell
$env:AI_GENERATION_ENABLED='false'
$env:AI_GENERATION_UNITS='2'
```

Pick **one** command per manual check and inspect `$LASTEXITCODE` immediately. Each selection permits at most one provider attempt. Invalid flags fail before opening the database. Use only the existing approved limits if lower.

- `npm.cmd run smoke:ai -- --confirmed-free --task=commentary` checks a four against the recorded outcome.
- `npm.cmd run smoke:ai -- --confirmed-free --task=ask` checks the top scorer operation and innings.
- `npm.cmd run smoke:ai -- --confirmed-free --task=summary` checks three fact IDs and style for a synthetic completed innings.

Expect `validated` and `accepted` with exit 0. A rejection or unavailable result exits 1. A commentary rejection can report `outcome_mismatch`, `unsupported_claim`, `unsupported_phrase`, `unexpected_format` or `excessive_length`. These categories never include provider text. A blocked reservation makes no provider call. A failed attempt still consumes its reservation. Stop and inspect the reason before any further spending.

The optional combined demo below tries commentary, Ask and summary in order, stopping at the first failure. It shares reservations with individual checks and the app. Running both spends additional allowance. The demo enables the server only after all three pass.

```powershell
$env:AI_GENERATION_UNITS='2'
npm.cmd run smoke:ai -- --confirmed-free
if ($LASTEXITCODE -eq 0) {
  $env:AI_GENERATION_ENABLED='true'
  try { npm.cmd start } finally { $env:AI_GENERATION_ENABLED='false' }
}
```

Two units allow at most eight commentary calls, four Ask calls and two summary calls per UTC day across identically configured gateways, including smoke attempts. Stop with Ctrl+C and explicitly set `$env:AI_GENERATION_ENABLED='false'` before restarting normally. Use the same caps and flags on all simulators and gateways. No real generation runs as part of automated verification. To reproduce the offline trials, run `npm.cmd run test:ai` alone, then `npm.cmd run test:ai:faults`. Reports have unique names under benchmarks/ai.

After an established connection recovers, expand **While you were away** to inspect up to 128 validated missed deliveries grouped by round and innings. Longer gaps retain the recovery count and ordinary score history. A fresh snapshot alone never implies that we know which balls the fan missed.

### Editing match questions

Ask accepts up to 180 characters. Enter submits, Shift+Enter inserts a line break and the Ask button remains available beside the question. Finish composing Hindi input before submitting. Try “How many wickets did Australia take?” and “How many wickets did Australia lose?” to compare bowling and batting. “Australia wickets?” requests clarification. Show the balls links each recorded dismissal and identifies an empty list when no wickets fell.
