import { Delivery } from './Delivery';
import { useEffect, useRef, useState } from 'react';
import {
  Box,
  Camera as CameraIcon,
  ChevronDown,
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCcw,
} from 'lucide-react';
import type { Ball } from '../../shared/cricket';
import type { Camera, createScene } from './scene';
import { useBroadcast } from './useBroadcast';
import { liveSeconds } from './timeline';
import { duration } from './motion';
import { Adaptive, scales, type Quality } from './quality';

export function describe(b: Ball) {
  const names = {
    W: 'Wicket',
    Wd: 'Wide',
    Nb: 'No ball',
    B: 'Bye',
    0: 'Dot ball',
    1: 'Single',
    2: 'Two runs',
    3: 'Three runs',
    4: 'Four',
    6: 'Six',
  };
  return b.tracking?.dismissal ? 'Wicket · ' + b.tracking.dismissal : names[b.outcome];
}
export type Selection = { ball: Ball };
type Engine = ReturnType<typeof createScene>;

export function Viewer({
  latest,
  previous,
  pin,
  onPin,
}: {
  latest?: Ball;
  previous?: Ball;
  pin?: Selection;
  onPin: (selection?: Selection) => void;
}) {
  const panel = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null);
  const [engine, setEngine] = useState<Engine>();
  const [failed, fail] = useState(false);
  const [quality, setQuality] = useState<Quality>('Auto');
  const [awake, setAwake] = useState(!document.hidden);
  const [adaptive] = useState(() => new Adaptive());
  const [view, setView] = useState<Camera>('Broadcast');
  const [paused, pause] = useState(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  const [expanded, expand] = useState(false);
  const [visible, show] = useState(true);
  const [done, finish] = useState(false);
  const [resize, redraw] = useState(0);
  const playhead = useRef(0),
    progress = useRef<HTMLInputElement>(null);
  const [held, hold] = useState<Ball>();
  const broadcast = useBroadcast(latest, previous);
  const ball = pin?.ball ?? held ?? broadcast.ball;
  const reviewing = !!pin || !!held;
  const offset = reviewing ? undefined : broadcast.offset;
  useEffect(() => {
    if (pin) {
      hold(undefined);
      pause(false);
    }
  }, [pin]);
  useEffect(() => {
    const el = canvas.current!;
    let disposed = false,
      instance: Engine | undefined;
    const loss = (event?: Event) => {
      event?.preventDefault();
      fail(true);
    };
    const restored = () => fail(false);
    const visibility = () => setAwake(!document.hidden);
    document.addEventListener('visibilitychange', visibility);
    el.addEventListener('webglcontextrestored', restored);
    el.addEventListener('webglcontextlost', loss);
    const io = new IntersectionObserver((entries) => show(!!entries.at(-1)?.isIntersecting));
    io.observe(panel.current!);
    const ro = new ResizeObserver(() => redraw((n) => n + 1));
    ro.observe(el);
    const change = () => expand(document.fullscreenElement === panel.current);
    document.addEventListener('fullscreenchange', change);
    import('./scene')
      .then(({ createScene }) => {
        if (disposed) return;
        instance = createScene(el);
        setEngine(instance);
      })
      .catch(() => {
        if (!disposed) loss();
      });
    return () => {
      disposed = true;
      io.disconnect();
      ro.disconnect();
      document.removeEventListener('fullscreenchange', change);
      el.removeEventListener('webglcontextlost', loss);
      el.removeEventListener('webglcontextrestored', restored);
      document.removeEventListener('visibilitychange', visibility);
      instance?.dispose();
    };
  }, []);
  useEffect(() => {
    playhead.current = 0;
    finish(false);
  }, [ball?.seq, pin]);
  useEffect(() => {
    if (!ball || !engine || !visible || failed || !awake) return;
    const at = Date.parse(ball.at);
    let frame = 0,
      previous = performance.now();
    function render(now: number) {
      const elapsed = now - previous;
      if (frame && elapsed < 1000 / (quality === 'Low' ? 30 : 60) - 1) {
        frame = requestAnimationFrame(render);
        return;
      }
      if (!paused && offset !== undefined && Number.isFinite(at)) {
        playhead.current = liveSeconds(at, performance.now() + offset);
      } else if (!paused)
        playhead.current = Math.min(
          duration,
          playhead.current + Math.max(0, Math.min(300, now - previous)) / 1000,
        );
      previous = now;
      try {
        const scale = quality === 'Auto' ? adaptive.sample(frame ? elapsed : 30) : scales[quality];
        engine!.draw(ball!, playhead.current, view, scale);
        if (frame && panel.current) {
          panel.current.dataset.frameMs = elapsed.toFixed(1);
          panel.current.dataset.scale = String(scale);
        }
      } catch {
        fail(true);
        return;
      }
      if (progress.current) progress.current.value = String(playhead.current);
      const ended = playhead.current >= duration;
      finish(ended);
      if (!ended && !paused) frame = requestAnimationFrame(render);
    }
    render(previous);
    return () => cancelAnimationFrame(frame);
  }, [engine, ball, pin, paused, view, resize, visible, failed, offset, awake, quality, adaptive]);
  function replay() {
    if (!ball) return;
    onPin({ ball });
    pause(false);
  }
  function toggle() {
    if (done) {
      replay();
      return;
    }
    if (!paused && !pin) hold(ball);
    pause(!paused);
  }
  const label = done ? 'Replay animation' : paused ? 'Play animation' : 'Pause animation';
  return (
    <>
      <div
        className="viewer"
        data-seq={ball?.seq}
        data-clock={reviewing ? 'replay' : offset === undefined ? 'local' : 'synced'}
        ref={panel}
        role="group"
        aria-label="Illustrative cricket replay"
      >
        <canvas ref={canvas} aria-hidden="true" hidden={!ball || !engine || failed} />
        <div className="caption">
          <span>
            <Box size={15} />
            {reviewing ? '3D replay' : '3D stadium'}
            {reviewing && ball && <b>#{ball.seq}</b>}
            <select
              aria-label="Render quality"
              value={quality}
              style={{ pointerEvents: 'auto', background: '#102332', color: 'white', border: 0 }}
              onChange={(e) => setQuality(e.target.value as Quality)}
            >
              {['Auto', 'Low', 'Medium', 'High'].map((q) => (
                <option key={q}>{q}</option>
              ))}
            </select>
          </span>
          {ball && (
            <strong>
              <span>
                {ball.innings === 1 ? 'IND' : 'AUS'} · {ball.over - 1}.{ball.position}
              </span>{' '}
              {describe(ball)}
            </strong>
          )}
        </div>
        {(!ball || failed || !engine) && (
          <div className="cover">
            {!ball
              ? 'Waiting for the first delivery'
              : failed
                ? '3D unavailable · Scoreboard active'
                : 'Loading the stadium…'}
          </div>
        )}
        <div className="controls">
          {ball && !failed && (
            <>
              <button aria-label={label} title={label} onClick={toggle} disabled={!engine}>
                {done ? (
                  <RotateCcw />
                ) : paused ? (
                  <Play fill="currentColor" />
                ) : (
                  <Pause fill="currentColor" />
                )}
              </button>
              {engine && !done && (
                <button title="Replay this ball" aria-label="Replay this ball" onClick={replay}>
                  <RotateCcw />
                </button>
              )}
              <input
                disabled={!engine}
                ref={progress}
                aria-label="Animation position"
                min="0"
                max={duration}
                step=".01"
                type="range"
                defaultValue={0}
                onInput={(e) => {
                  if (!pin) hold(ball);
                  playhead.current = e.currentTarget.valueAsNumber;
                  pause(true);
                  finish(false);
                  redraw((n) => n + 1);
                }}
              />
              <label className="cam">
                <CameraIcon />
                <span>{view}</span>
                <ChevronDown />
                <select
                  aria-label="Camera angle"
                  value={view}
                  onChange={(e) => setView(e.target.value as Camera)}
                >
                  <option>Broadcast</option>
                  <option>Director</option>
                  <option>Side on</option>
                  <option>Aerial</option>
                </select>
              </label>
              {document.fullscreenEnabled && (
                <button
                  aria-label={expanded ? 'Exit fullscreen' : 'Enter fullscreen'}
                  onClick={() =>
                    expanded ? document.exitFullscreen() : panel.current?.requestFullscreen()
                  }
                >
                  {expanded ? <Minimize /> : <Maximize />}
                </button>
              )}
            </>
          )}
          {reviewing && (
            <button
              className="resume"
              onClick={() => {
                hold(undefined);
                onPin();
                pause(false);
              }}
            >
              Go live
            </button>
          )}
        </div>
      </div>
      <Delivery ball={ball} />
    </>
  );
}
