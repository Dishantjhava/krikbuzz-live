# Match analysis

The live page lazy-loads analysis on demand and shares the round history.
Only recorded vectors count as shots. The contact origin is (lineM, −8.5 m).
Positive X is leg side, positive Z points up the map. The rope is 63 m.
Every action uses the delivery sequence, including repeated illegal balls.

The pitch map samples replay at pitchTime. lineM is measured at contact.
Length is measured from the striker’s stumps. Full is below 4 m, good
is 4 to below 6 m and short starts at 6 m. Density cells span 0.5 m
laterally and 1 m in length. Outside points remain in the list and totals.
Zone selection narrows the list while the plot retains all filtered balls.

Momentum uses the selected prefix. The projection is runs × 120 / legal
balls, frozen at completion. Boundaries and wickets mark turning points.
The worker computes independent win and tie recurrences, rolling legal-ball
layers over wickets and runs needed. Illegal deliveries reduce the deficit
without consuming a ball. Free hits suppress wickets. A deficit of one at
exhaustion is a tie. Whole percentages allocate the remaining share to loss.
These are simulator probabilities, uncalibrated against real matches.

Player totals use the official scorecard. Dots are scoreless legal balls.
Partnerships require continuous history from the innings start, matching
striker, over and official totals. Byes change ends but are not conceded
by the bowler. Penalty extras leave the strike unchanged. Strike switches
again at each completed over, after replacing a dismissed striker.

Director pushes toward release and cuts 55 ms after recorded contact.
It uses the posed ball, including the bowler’s hand, then pans toward the
fielding play or frames the wicket and keeper. Seeking reconstructs the
camera from sequence and playhead. No timing or simulator changes are needed.

## Using the views

Open Match analysis below the stadium. Pick an innings and choose a view.
Shot wheel uses contact-to-endpoint lines. Pitch map offers individual
points and cell counts. Select a row by keyboard or touch to separate
overlapping marks. The selected sequence follows you between views.
An unavailable vector has no substitute. Use the Replay button beside
the selected details, then Go live to return to shared playback.

Player buttons open filtered maps. Momentum uses the last twelve legal
balls or fewer, including intervening extras. Select a turning point
or move the slider one delivery at a time. The chase worker uses the
same 27 equiprobable slots as the simulator. Byes score one legal run.
Wides retain free-hit state and no-balls set it. A free-hit wicket
becomes a dot. The calculation stops at a 1,024-run deficit and reports
larger inputs as unavailable. No history is inferred for a truncated feed.
The worker is terminated on completion, tab hide or unmount.

## Local measurement

Node 24.14.1 on Windows with Docker PostgreSQL and Redis and single-worker
Playwright Chromium. The reference was 6d34fe977f473f142e1e38235d7130c62c33f9ff.
Production bundle sizes in decimal kB are from Vite.

| Asset | Reference raw / gzip | Phase 3 raw / gzip |
| --- | ---: | ---: |
| Initial JS | 303.29 / 97.43 | 304.39 / 97.92 |
| Initial CSS | 37.22 / 9.51 | 39.20 / 9.92 |
| Lazy stadium | 497.04 / 126.74 | 497.78 / 127.06 |
| Lazy analysis JS | — | 15.34 / 6.03 |
| Lazy analysis CSS | — | 2.25 / 0.92 |
| Chase worker | — | 0.98 / unreported |

The first reference run took 2,153 ms from navigation to the fixture's
visible-viewer check, with 33 fps Auto and 30 fps Low. An intermediate
build took 3,060 ms and 22/18 fps. Auto now accumulates uneven frame
pressure, the pose reuses the current trajectory and the tracer reuses
adjacent endpoints. The caption no longer requires backdrop blur.
Rebuilding the reference and testing both builds consecutively with the
same fixture yielded 1,310 vs 1,080 ms and 24/30 vs 41/30 fps. Single
3.2-second samples vary with host load. The browser records draw intervals,
not physical presentation or a guaranteed improvement. No mobile hardware
benchmark or long-duration GPU memory soak was performed.

The final full browser run measured 1,437 ms to the visible viewer and
47/30 fps across 128/73 intervals. A previous run found the camera menu
absent while WebGL was loading. Camera selection now works during setup,
with playback disabled until ready. The two-context clock fixture delays
the complete ordered stream by 950 ms and skews the phone clock one hour.
Delaying only balls in the original fixture allowed the replay sync marker
to overtake them. With ordered delay, both contexts showed the same sequence
with 10 ms sampled playhead difference and 2 ms estimated start difference.
That fixture substitutes a lightweight renderer to isolate timeline logic.

Final verification passed 239 Vitest cases and 34 browser cases. The
11 recovery scenarios delivered 12,450/12,450 updates. Regular capacity
stages at 100, 250, 500 and 1,000 sockets passed. At 1,000 sockets, receipt
latency was 155.84 ms p95 and 193.79 ms maximum across 10,000 receipts.
Free memory reached 789 MiB. The extended ramp was not requested or run.
Local test schema and subscribed test channel counts were zero before and
after. These measurements describe local simulation only.

## Windows CMD verification

Use a local .env, installed Playwright Chromium and the Compose services.
Keep the computer awake. Confirm PostgreSQL points to local Compose before
running individual test scripts. Generated files stay in ignored paths.

```cmd
docker compose up -d --wait
set AI_GENERATION_ENABLED=false
set REDIS_URL=redis://127.0.0.1:56379
set KRIKBUZZ_TEST_REPORTS=local
set DAY3_BROWSER_REPORT=0
set SCALE_EXTENDED=0
npm.cmd run build
npm.cmd test -- --maxWorkers=1
npm.cmd run test:browser -- --workers=1
npm.cmd run test:recovery
npm.cmd run test:capacity
```

The combined Phase 2 verification remains available as `npm.cmd run verify:scale`.
Browser screenshots are in `playwright-report/phase3` and recovery and
capacity reports are in `test-results/scale`. Playwright clears its test
output on startup, so run the socket checks last.
