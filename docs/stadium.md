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
