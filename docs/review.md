# Reviewing the post-submission branch

The submission tag points to `6cda502`. The public Render link represents the submitted deployment. The AI follow-up is local work on `main`. Keep the remote and tag unchanged during review.

## Windows setup

Use PowerShell in your local repository with Docker Desktop running and Node 24 installed. Stop any earlier dev server. Check that your ignored `.env` uses **local** PostgreSQL and Redis. Keep all credentials off Git and out of screenshots. Run the following from the new branch.

```powershell
npm.cmd ci
npm.cmd run setup
$env:AI_GENERATION_ENABLED='false'
npm.cmd run build
$env:PORT='3188'
$env:WS_ALLOWED_ORIGINS='http://127.0.0.1:3188'
npm.cmd start
```

Startup installs migrations. Open [the local match](http://127.0.0.1:3188/#live). Wait for a delivery, then ask “Who has the most runs?” and compare the answer to the scorecard for that innings. Try “Top scorer?” before the next delivery. Register your own fan account to submit a prediction. Chat posting requires moderation credentials even when generation is off. Stop with Ctrl+C when finished.

## Offline checks

Use a separate PowerShell terminal in the same repository. The status check reads the migrated database. The burst test creates a disposable schema, opens a loopback port and prints the measurements. Browser tests use Chromium. Install the browser once if needed.

```powershell
npm.cmd run ai:status
npm.cmd test -- --maxWorkers=1
npm.cmd run test:burst
npx.cmd playwright install chromium
npm.cmd run test:browser -- --workers=1
```

The tests exercise adapters with synthetic responses. None of these checks verify access to Cloudflare. For a longer local review, run the following workloads sequentially in a Git checkout. Some save timestamped reports under `benchmarks/`.

### Predictions

```powershell
npm.cmd run test:day3:plain
npm.cmd run test:day3:mixed
npm.cmd run test:day3:faults
```

### Chat and recovery

```powershell
npm.cmd run test:chat -- --maxWorkers=1
npm.cmd run test:day4
npm.cmd run test:ai
npm.cmd run test:ai:faults
```

## Optional live provider check

1. Stop the local server. Add the server-only Cloudflare settings from [the template](../.env.example) to the existing ignored `.env`. Keep its database and secret values intact. Use an account token scoped to Workers AI. Keep generation disabled while checking.
2. Run `npm.cmd run ai:status`. For each task check `issue` is null, `cooldown` is false and `remaining` is positive. The output excludes the secret and does not verify token permissions. Fix the named setting or wait for a UTC reset as appropriate.
3. Verify free allowance and billing settings in the Cloudflare dashboard. A PostgreSQL reservation is an attempt, never a guarantee of free usage. Local and Render databases track separate counters and can draw on one provider account.
4. Only after confirming the allowance, run the following lines **one task at a time**. Each smoke can make one real request with automatic generation off. The flag acknowledges your dashboard check. It cannot guarantee free usage. Stop unless you see `verdict: validated` in the JSON and exit 0. Recheck the dashboard and status before continuing.

```powershell
$env:AI_GENERATION_ENABLED='false'
$env:AI_GENERATION_UNITS='2'
npm.cmd run ai:status

npm.cmd run smoke:ai -- --confirmed-free --task=ask
$LASTEXITCODE
npm.cmd run ai:status

npm.cmd run smoke:ai -- --confirmed-free --task=summary
$LASTEXITCODE
npm.cmd run ai:status

npm.cmd run smoke:ai -- --confirmed-free --task=commentary
$LASTEXITCODE
npm.cmd run ai:status
```

A `budget` result happens before inference. A `deadline` leaves provider processing uncertain. On any failure, keep generation off, retain only redacted diagnostics and review the reason. Do not automatically retry. Keep generation disabled after success until actual costs and quality have been reviewed.

With two units the default UTC daily ceilings are 8 commentary, 4 Ask and 2 summary attempts, including smoke calls. The simulator can exhaust commentary within seconds. Set an individual `AI_*_DAILY_LIMIT` to zero to disable that task. Moderation has its own `AI_DAILY_REQUESTS` limit. Missing moderation settings prevent publication. Never reset the ledger to work around a limit.

For a separately approved demonstration, use a fresh local shell. Start only if each lane has exactly one used attempt today, the default caps apply, cooldowns are clear and the dashboard allows another attempt in each lane. Avoid crossing midnight UTC. Use `AI_COMMENTARY_MODE=highlights` and lower all three daily limits to `2` in that shell. That leaves one more attempt per lane. Start the local server with generation enabled only for the demo. Existing pending work under 90 seconds old may consume the allowance. Stop within ten minutes, close the shell and restart with generation off. Results may stay on Scorebook. Never clear the counters.

## Before a separate staging release

Use dedicated staging services and separate data. Confirm secure WebSocket connections, compare two browsers through a reconnect, verify a prediction settles exactly once, and test approved chat delivery. Check the provider labels beside answers and highlights. Verify actual proxy networks before changing IP trust. Record concurrent viewers, errors, disconnected streams, pool wait and receipt latency separately as traffic increases. Stop on rising errors or exhausted resources. A single free instance has no demonstrated 100,000-viewer capacity.
