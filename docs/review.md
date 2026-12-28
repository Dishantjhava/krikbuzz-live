# Reviewing the post-submission branch

The submitted Git baseline is `6cda502`. The public Render link represents the submitted deployment. Work here stays on `post-submission`. Keep the remote main branch unchanged during judging.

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
4. Only after confirming the allowance, use the following in the setup terminal. The smoke command uses synthetic cricket facts and makes up to three real requests, stopping at the first failure. The local start below also permits automatic generation until the limits are reached.

```powershell
$env:AI_GENERATION_ENABLED='false'
$env:AI_GENERATION_UNITS='2'
npm.cmd run smoke:ai -- --confirmed-free
if ($LASTEXITCODE -eq 0) {
    $env:AI_GENERATION_ENABLED='true'
    try { npm.cmd start } finally { $env:AI_GENERATION_ENABLED='false' }
}
```

Expect three `validated` results and exit code 0. A `budget` result happens before inference. A `deadline` leaves provider processing uncertain. For `invalid_plan_json` or other validation failures, keep generation off, retain only redacted diagnostics, and keep the validation rules intact. To test just Ask after a correction, append `--task=ask` to the smoke command.

With two units the default UTC daily ceilings are 8 commentary, 4 Ask and 2 summary attempts, including smoke calls. The simulator can exhaust commentary within seconds. Set an individual `AI_*_DAILY_LIMIT` to zero to disable that task. Moderation has its own `AI_DAILY_REQUESTS` limit. Missing moderation settings prevent publication. Never reset the ledger to work around a limit.

## Before a separate staging release

Use dedicated staging services and separate data. Confirm secure WebSocket connections, compare two browsers through a reconnect, verify a prediction settles exactly once, and test approved chat delivery. Check the provider labels beside answers and highlights. Verify actual proxy networks before changing IP trust. Record concurrent viewers, errors, disconnected streams, pool wait and receipt latency separately as traffic increases. Stop on rising errors or exhausted resources. A single free instance has no demonstrated 100,000-viewer capacity.
