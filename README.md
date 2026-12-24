# Krikbuzz Live

A mobile match centre for a **simulated** India vs Australia T20. Watch without an account, inspect both innings and filter the ball history. The match is fictional. All scores come from our own simulator.

Read [the Day 1 walkthrough](WALKTHROUGH.md) for the interview and [the design notes](ARCHITECTURE.md) for the data flow.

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

Open **http://localhost:3000**. Check **http://localhost:3000/api/health** for `{"status":"ok"}`. The first ball will appear automatically. Use **Ctrl+C** to stop the servers. Use `docker compose stop` to pause the database. To resume, run `npm run setup` and `npm run dev`. Running setup again keeps the original credentials and volume.

| Command                                                       | Why it exists                                                                                   |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `git log --oneline`                                           | Verify that the ZIP retained the commits. There is no need for another git init.                |
| `npm ci`                                                      | Reproduce the versions recorded in package-lock.json.                                           |
| `npm run setup`                                               | Generate a local password and signing secret once, then start PostgreSQL 17 on 127.0.0.1:55432. |
| `npm run dev`                                                 | Run Vite on port 3000 and Fastify on 3100. Vite proxies /api to Fastify.                        |
| `npm test`                                                    | Run cricket, PostgreSQL and API tests. Keep Docker running.                                     |
| `npm run build` then `npm start`                              | Type-check, build the UI and serve everything from one process on port 3000. Stop dev first.    |
| `npx playwright install chromium` then `npm run test:browser` | Install the test browser once, build and test the actual UI with a temporary PostgreSQL schema. |

The tests create and remove dedicated schemas in the configured database. Use a local development database with permission to create schemas. Set CHROMIUM_PATH if you want the tests to use an existing Chromium binary.

## Accounts and configuration

- Use **Sign in → New here? Create account**. Choose any test name, an email like `fan@example.test` and a unique local password of 8–128 characters. No shared password or preconfigured admin is shipped.
- For an admin test, sign up a second local account with `admin@example.test`. Run `npm run grant-admin -- admin@example.test` in a new terminal. Sign in again to refresh the displayed role. This command requires direct database access. The public signup API always creates a fan.
- Setup creates `.env` automatically. Keep it private. See [.env.example](.env.example) for variable names. Losing the file while keeping a populated volume will require recovering the original database password.
- Before committing your own work, run `git config user.name` and `git config user.email` locally. Set the correct identity for this repository if needed. Day 1 commits were authored by Codex. Keep meaningful work on its actual day. Avoid rewriting or backdating history.
- No GitHub remote is configured in the ZIP. Once you have reviewed the history and are ready to publish, use **Source Control → Publish to GitHub** in VS Code. Use one repository across workspaces and pull before resuming elsewhere. The competition requires a public repo and a separate public running app by submission.

## Feature status and AI usage

Day 1 includes authentication, role checks, the perpetual demo while the service is running, ordered HTTP replay, a mobile scoreboard, innings tables, delivery filters, account controls and offline feedback. The client temporarily polls for updates. WebSockets, Redis, predictions, leaderboard, moderated chat, AI commentary, Ask, innings highlights, load testing and public deployment are still planned.

Codex assisted with planning, code, tests, documentation and debugging. OpenAI image generation supplied the illustrative stadium background. The match centre uses local fonts via Fontsource and flags from flag-icons. All displayed delivery descriptions are deterministic labels. No runtime LLM, API key or paid model call is involved in Day 1.
