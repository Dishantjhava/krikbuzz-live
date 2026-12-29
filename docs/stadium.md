# Reviewing the stadium

Open the [local match centre](http://127.0.0.1:3188/#live) after following the [local setup](review.md#windows-setup). The scene runs entirely in the browser. It needs WebGL 2 and no API key. To review without generation calls, leave AI generation disabled locally.

## What to try

1. Watch a few balls in Broadcast. Switch to Side on to inspect the release and to Aerial to see the shot in the field. Pause, move the time slider, then choose Go live. Fullscreen is available in supporting browsers.
2. Select a bar under Runs per over. Its height includes extras, and a red dot indicates at least one wicket. Each ball beneath the chart is a separate delivery, including wides and no-balls. Pick one to hold the replay while the score advances.
3. After the chase starts, switch between IND and AUS. Focus the run breakdown rows to inspect each percentage. Running includes only bat runs from singles, doubles and triples. Percentages are rounded independently.
4. Verify the score, charts and match tabs remain accessible with WebGL 2 unavailable. With reduced motion on, the animation starts paused.
5. Toggle **Shot** and **Pitch** in Delivery analysis. The shot map looks from striker to bowler with the off side on the left. The pitch map looks from the bowler towards the striker and labels the distance from the striker’s stumps. The shot option is disabled when there was no bat contact.

## Data and performance

The scoreboard and match stream still own all scoring. The viewer reads the latest committed event and skips intermediate frames during catch-up. A historical selection stays separate from the live snapshot. A new round discards the local selection. The chart merges the recent window with a backfill from the existing deliveries endpoint when needed, deduplicates by sequence and never displays events past the live cursor.

After resolving free hits, the scoring engine adds versioned tracking to each new delivery. The existing PostgreSQL JSON event stores the bowling style, release speed, length, line, shot angle and distance where applicable, and dismissal method. A sequence seed makes these simulated values repeatable. The viewer reads the same event for live playback and replay. Older events retain their illustrative path and display a tracking unavailable message.

Pace slots bowl at 124–149 km/h and spin slots at 76–99 km/h. Release speed and bounce position determine the time to contact. The shot direction and distance determine the endpoint. Fielding time after contact is compressed for the live cadence. Positions and player movements are illustrative. This demo has no real tracking feed.

Bowled and stumped move the bails. LBW deflects the ball off the pad. A catch ends in the field at hand height. All four count towards the bowler’s wickets. Run-outs need separate scoring for the dismissed runner and bowler credit and are outside this simulation.

Three.js loads separately from the main bundle. The scene batches player components with instanced geometry, caps resolution and skips drawing outside the viewport. Leaving the view releases GPU resources. Deploy the server and client together for new tracking. The existing database schema, AI limits and deployment configuration are unchanged.

## Focused checks

Run these from the project root with local PostgreSQL and Redis available and Playwright Chromium installed.

```sh
npm test -- tests/arena.test.ts tests/tracking.test.ts
npm run test:browser -- --grep "replaying a backfilled ball|stadium cannot load"
```

## Live synchronization

The database timestamps each delivery. Each gateway samples that same clock at most once every 30 seconds in normal use and shares the in-flight query with arriving viewers. The browser estimates the offset from its monotonic timer using the midpoint of an uncached HTTP request. Slow samples get one more attempt. Refreshes are staggered and foreground tabs recalibrate after visibility or connectivity changes. The clock endpoint does no scoring work.

The scoreboard updates on receipt. The stadium targets a start 500 ms after the recorded time, keeping the previous ball visible until then. A late viewer seeks to the current point, even after dropped frames. Replay and pause are private. **Go live** returns to the shared timeline. No frames are streamed from the server. The browser draws the scene locally.

Inspect the single `.viewer` element in the browser. Its `data-seq` is the ball being shown. Its `data-clock` is `synced` when a clock sample is available, `local` before calibration or on initial time-service failure, and `replay` when reviewing a ball. Reduced motion initially pauses playback. A suspended device, uneven network delay, slow rendering or an unavailable clock can prevent synchrony. If disconnected long enough to miss deliveries, the score stream recovers them and the stadium resumes at the current delivery.

## Pre-merge checks

Use Node 24, Docker Desktop and a local .env. Stop the dev server before reinstalling dependencies on Windows. In Command Prompt, run each command separately and stop on any failure.

```cmd
npm ci
npm run setup
npx playwright install chromium
npm run verify:stadium -- --extended
```

The standard command `npm run verify:stadium` runs Vitest, the production build with type checking, the full Playwright suite, mixed traffic, disconnect recovery, 100 live deliveries and the 100–1,000 socket capacity ramp. The extended option adds the longer prediction, chat and fixture-based AI workloads. These are sequential local tests and can take tens of minutes. They do not require Cloudflare credits. Results from the load tests go to `test-results/scale/`. Copy them elsewhere before the next Playwright invocation if you want to keep them.

The browser timing test instruments the scene input and delays one browser's delivery messages by 950 ms while shifting its wall clock by one hour. It checks an estimated playback start difference below 200 ms. The socket test samples the shared clock per connection across two local gateways and checks p95 calibration error below 100 ms. It checks delivery order and completeness, and a maximum receipt time below one second. Local verification also fails if the test stops before 1,000 connections.

For a physical check, open the same running match on two devices with motion enabled and both views in the foreground. Leave both in Broadcast. Compare the same delivery number, release and bounce. Pause one device, then choose Go live. Disconnect one for two balls and reconnect. The scoreboard should catch up without repeating the full animations. Repeat with one device on mobile data after deployment. Local socket numbers alone do not establish public hosting capacity. For larger deployments, use multiple WebSocket-capable gateways with shared PostgreSQL, Redis, secrets and origin settings, and repeat the same checks on provisioned staging infrastructure.
