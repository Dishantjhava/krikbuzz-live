# Reviewing the stadium

Open the [local match centre](http://127.0.0.1:3188/#live) after following the [local setup](review.md#windows-setup). The scene runs entirely in the browser. It needs WebGL 2 and no API key. To review without generation calls, leave AI generation disabled locally.

## What to try

1. Watch a few balls in Broadcast. Switch to Side on to inspect the release and to Aerial to see the shot in the field. Pause, move the time slider, then choose Go live. Fullscreen is available in supporting browsers.
2. Select a bar under Runs per over. Its height includes extras, and a red dot indicates at least one wicket. Each ball beneath the chart is a separate delivery, including wides and no-balls. Pick one to hold the replay while the score advances.
3. After the chase starts, switch between IND and AUS. Focus the run breakdown rows to inspect each percentage. Running includes only bat runs from singles, doubles and triples. Percentages are rounded independently.
4. Verify the score, charts and match tabs remain accessible with WebGL 2 unavailable. With reduced motion on, the animation starts paused.

## Data and performance

The scoreboard and match stream still own all scoring. The viewer reads the latest committed event and skips intermediate frames during catch-up. A historical selection stays separate from the live snapshot. A new round discards the local selection. The chart merges the recent window with a backfill from the existing deliveries endpoint when needed, deduplicates by sequence and never displays events past the live cursor.

The stadium is an illustrative night ground. The simulator supplies one outcome per delivery. Sequence determines a repeatable example direction. Wickets use a generic bails effect. Field placements, equipment motion, trajectory, contact point and compressed timing are visual choices. They are unsuitable for measuring shot speed, distance or dismissal type.

Three.js loads separately from the main bundle. The scene batches player components with instanced geometry, caps resolution and skips drawing outside the viewport. Leaving the view releases GPU resources. No change to the server, database, AI limits or deployment configuration is required.

## Focused checks

Run these from the project root with local PostgreSQL and Redis available and Playwright Chromium installed.

```sh
npm test -- tests/arena.test.ts
npm run test:browser -- --grep "replaying a backfilled ball|stadium cannot load"
```
