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

1. Stop the local server. Use the existing server-only configuration and the migrated local PostgreSQL database. Keep automatic generation off. The following commands are a manual plan only.
2. Run `npm.cmd run ai:status`. For each task check `issue` is null, `cooldown` is false and `remaining` is positive. The output excludes the secret and does not verify token permissions. Fix the named setting or wait for a UTC reset as appropriate.
3. Verify free allowance and billing settings in the Cloudflare dashboard. A PostgreSQL reservation is an attempt, never a guarantee of free usage. Local and Render databases track separate counters and can draw on one provider account.
4. After confirming allowance and remaining attempts, run **one** Ask diagnostic at the normal deadline. The flag acknowledges your check. It cannot guarantee free usage. Omit the optional diagnostic override for this review.

```powershell
$env:AI_GENERATION_ENABLED='false'
npm.cmd run ai:status
```

Stop if Ask has an issue, a cooldown, no remaining reservation or a `timeoutMs` other than 6000. After reviewing the dashboard and the local status, execute once.

```powershell
npm.cmd run smoke:ai -- --confirmed-free --task=ask
$askExit = $LASTEXITCODE
npm.cmd run ai:status
$askExit
```

Require `validated`, `accepted`, HTTP 200 and exit 0. The six-second deadline covers the provider attempt. Setup and admission also contribute to total time. Check the dashboard and the ledger again. Never paste prompts, account information or raw responses into a report.

| Observation | Action |
| --- | --- |
| No JSON and exit 1 | Check exact flag order, allowed bounds and CLI startup. |
| Configuration, local or admission failure | Check `issue`, the task limit, credentials, pool or queue. A cooldown pauses generation across replicas. Wait for UTC rollover on exhaustion. If `reserved` is null, verify the database before proceeding. |
| Deadline before headers | No response status was observed. The request may still have reached the provider. Check service availability, network and billing. |
| Body or processing deadline | Review the observed HTTP status and elapsed body time. Discard partial output. |
| DNS, TLS, connection or unknown transport | Inspect the indicated local network layer. Keep certificate validation enabled. |
| 429, other HTTP errors | Respect cooldown on 429. Check authorization for 401/403, schema for 400 and service availability for 5xx. |
| Envelope, output or validation failure | Inspect only the sanitized reason, shape, finish flags and token count. A missing final answer, invalid plan and contradictory operation require separate diagnosis. Keep the validators intact. |
| Semantic mismatch | Compare `expectedOperation` and `observedOperation`, then `expectedInnings` and `observedInnings`. The smoke expects `leader` in innings 1. The CLI omits player values even for `wrong_player`. A Scorebook fallback in the application cannot pass the smoke. |

### Summary-only verification

Dishant already reported a successful Ask check at six seconds. There is no need to repeat it to verify the recap. After human approval, check the Cloudflare dashboard for allowance and billing, then check the local ledger.

```powershell
$env:AI_GENERATION_ENABLED='false'
npm.cmd run ai:status
```

Stop unless status succeeds, generation is disabled and summary shows `timeoutMs: 8000`, a positive remaining count, no issue and no cooldown. A single admitted request can use the final summary attempt even on HTTP 400. Run once without a timeout override.

```powershell
npm.cmd run smoke:ai -- --confirmed-free --task=summary
$summaryExit = $LASTEXITCODE
npm.cmd run ai:status
$summaryExit
```

Expect HTTP 200, `validated`, `accepted` and exit 0. A Scorebook fallback cannot pass this command. Stop for review on failure. For a summary HTTP 400, the optional `summaryHint` reports only whether the first error message mentions uniqueness, item bounds or the schema format. A hint cannot establish the cause. Never copy the message itself.

### Separate commentary check

Use only with separate approval and a fresh allowance check.

```powershell
npm.cmd run smoke:ai -- --confirmed-free --task=commentary
$LASTEXITCODE
npm.cmd run ai:status
```

A `budget` result happens before inference. A `deadline` leaves provider processing uncertain. On any failure, keep generation off, retain only redacted diagnostics and review the reason. Do not automatically retry. Keep generation disabled after success until actual costs and quality have been reviewed.

With two units the default UTC daily ceilings are 8 commentary, 4 Ask and 2 summary attempts, including smoke calls. The simulator can exhaust commentary within seconds. Set an individual `AI_*_DAILY_LIMIT` to zero to disable that task. Moderation has its own `AI_DAILY_REQUESTS` limit. Missing moderation settings prevent publication. Never reset the ledger to work around a limit.

### Rollback after a future release

Keep `AI_GENERATION_ENABLED=false` on all instances during review. If an approved deployment later has trouble, disable generation on every replica, restart, verify Scorebook and live scores and check reservations have stopped rising. To restore the previous wait policy set all three generation timeouts to 4,000 ms. If necessary redeploy the previous known-good application revision with generation off. Keep the same database and moderation settings. No schema reversal is required. Do not reset counters or mix old and new enabled workers.

## Before a separate staging release

Use dedicated staging services and separate data. Confirm secure WebSocket connections, compare two browsers through a reconnect, verify a prediction settles exactly once, and test approved chat delivery. Check the provider labels beside answers and highlights. Verify actual proxy networks before changing IP trust. Record concurrent viewers, errors, disconnected streams, pool wait and receipt latency separately as traffic increases. Stop on rising errors or exhausted resources. A single free instance has no demonstrated 100,000-viewer capacity.
