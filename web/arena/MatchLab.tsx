import { useState } from 'react';
import type { Ball, Snapshot } from '../../shared/cricket';
import { direction } from '../../shared/tracking';
import { colors, exact, filter, vector } from './analysis';
import './analysis.css';
import { PlayersPanel } from './PlayersPanel';
import { Momentum } from './MomentumChart';
import { PitchMap } from './PitchMap';
import { bounce, bowling } from './pitch';

export type Linked = { rows: Ball[]; active?: Ball; pick: (b: Ball) => void };
function Wheel({ rows, active, pick }: Linked) {
  const [tilt, setTilt] = useState(false);
  return (
    <div>
      <button aria-pressed={tilt} onClick={() => setTilt(!tilt)}>
        {tilt ? 'Top-down view' : 'Tilt field'}
      </button>
      <svg
        viewBox="-86 -78 172 156"
        className={tilt ? 'tilt' : ''}
        role="img"
        aria-label="Shot wheel. Select a delivery in the adjacent list"
      >
        <circle r="63" fill="#d1f0de" stroke="#24725b" />
        <circle r="28" fill="#a3dec4" stroke="white" strokeDasharray="2 2" />
        <path d="M-63 0H63M0 -63V63M-44 -44L44 44M44 -44L-44 44" stroke="white" />
        <rect x="-2" y="-10" width="4" height="20" fill="#eec47a" />
        <g textAnchor="middle" fontSize="6" fill="#24425d" fontWeight="700">
          <text y="-69">Straight</text>
          <text x="-75">Off</text>
          <text x="75">Leg</text>
          <text y="74">63 m rope</text>
        </g>
        {rows
          .slice()
          .sort((a, b) => Number(a === active) - Number(b === active))
          .map((b) => {
            const { x, y, start } = vector(b)!;
            const color = colors[b.outcome];
            const selected = active === b;
            return (
              <g
                key={b.seq}
                opacity={!active || selected ? 1 : 0.42}
                onPointerMove={(e) => {
                  if (e.pointerType === 'mouse') pick(b);
                }}
                onClick={() => pick(b)}
                style={{ cursor: 'pointer' }}
              >
                <line
                  x1={start}
                  y1="8.5"
                  x2={x}
                  y2={y}
                  stroke={color}
                  strokeWidth={selected ? 1.8 : 0.9}
                  strokeDasharray={b.outcome === 'W' ? '2 2' : undefined}
                />
                <circle cx={x} cy={y} r={selected ? 4 : 3} fill={color} />
                <text x={x} y={y + 1.55} fill="white" fontSize="4.5" textAnchor="middle">
                  {b.outcome === 'W' ? 'C' : b.outcome}
                </text>
              </g>
            );
          })}
      </svg>
      <div className="keys">
        {[0, 1, 2, 3, 4, 6, 'W'].map((k) => (
          <span key={k} style={{ color: colors[k] }}>
            {k === 'W' ? 'C caught' : k === 0 ? '0 dot' : k}
          </span>
        ))}
      </div>
    </div>
  );
}
export function Choice({
  name,
  value,
  options,
  change,
}: {
  name: string;
  value: string;
  options: (number | string)[];
  change: (s: string) => void;
}) {
  return (
    <label>
      {name}
      <select value={value} onChange={(e) => change(e.target.value)}>
        {options.map((o) => (
          <option key={o} value={o}>
            {o === '' ? 'All' : o}
          </option>
        ))}
      </select>
    </label>
  );
}
const overs = Array.from({ length: 20 }, (_, i) => i + 1);
export default function Analysis({
  match,
  balls,
  watch,
  partial,
}: {
  match: Snapshot;
  balls: Ball[];
  watch: (b: Ball) => void;
  partial: boolean;
}) {
  const [index, setIndex] = useState(match.innings.length - 1);
  const [seq, setSeq] = useState<number>();
  const [batter, setBatter] = useState('');
  const [tab, show] = useState('Shot wheel');
  const [bowler, setBowler] = useState(''),
    [style, setStyle] = useState(''),
    [zone, choose] = useState('');
  const pitch = tab === 'Pitch map';
  const [outcome, setOutcome] = useState('');
  const [from, start] = useState('1'),
    [to, end] = useState('20');
  const innings = match.innings[index]!;
  const all = balls.filter((b) => b.innings === index + 1);
  const base = filter(all, +from, +to, outcome, pitch ? '' : batter);
  const source = pitch ? bowling(base, bowler, style) : base;
  const tracked = pitch ? source.filter(bounce) : source.filter(vector);
  const rows = pitch && zone ? tracked.filter((b) => bounce(b)?.zone === zone) : tracked;
  const active = seq === undefined ? rows.at(-1) : exact(rows, seq);
  const pick = (b: Ball) => setSeq(b.seq);
  const t = active?.tracking;
  return (
    <div className="study">
      <div className="tools">
        {match.innings.map((i, j) => (
          <button
            key={i.team}
            aria-pressed={j === index}
            onClick={() => {
              setIndex(j);
              setBatter('');
              setBowler('');
              choose('');
              setSeq(undefined);
            }}
          >
            {i.team} · {i.runs}/{i.wickets}
          </button>
        ))}
      </div>
      {partial && <p role="status">Partial history · only loaded deliveries shown</p>}
      <div className="switcher">
        {['Shot wheel', 'Pitch map', 'Momentum', 'Players'].map((k) => (
          <button
            key={k}
            aria-pressed={tab === k}
            onClick={() => {
              if (tab === 'Momentum') {
                start('1');
                end('20');
                choose('');
                setBowler('');
                setBatter('');
                setOutcome('');
                setStyle('');
              }
              show(k);
            }}
          >
            {k}
          </button>
        ))}
      </div>
      {tab === 'Players' ? (
        <PlayersPanel
          innings={innings}
          rows={all}
          first={
            index ? (balls.filter((b) => b.innings === 1).at(-1)?.seq ?? 0) + 1 : match.firstSeq
          }
          target={index ? match.innings[0]!.runs + 1 : undefined}
          partial={partial}
          watch={watch}
          open={(name, bowling) => {
            start('1');
            end('20');
            setOutcome('');
            choose('');
            setStyle('');
            setBatter(bowling ? '' : name);
            setBowler(bowling ? name : '');
            setSeq(undefined);
            show(bowling ? 'Pitch map' : 'Shot wheel');
          }}
        />
      ) : tab === 'Momentum' ? (
        partial ? (
          <p>Waiting for complete innings history</p>
        ) : (
          <Momentum
            rows={all}
            active={exact(all, seq) ?? all.at(-1)}
            pick={pick}
            watch={watch}
            target={index ? match.innings[0]!.runs + 1 : undefined}
          />
        )
      ) : (
        <>
          <div className="tools" onChange={() => setSeq(undefined)}>
            {pitch ? (
              <>
                <Choice
                  name="Bowler"
                  value={bowler}
                  options={['', ...new Set(all.map((b) => b.bowler))]}
                  change={setBowler}
                />
                <Choice
                  name="Style"
                  value={style}
                  options={['', 'Pace', 'Spin']}
                  change={setStyle}
                />
              </>
            ) : (
              <Choice
                name="Batter"
                value={batter}
                options={['', ...new Set(all.map((b) => b.batter))]}
                change={setBatter}
              />
            )}
            <Choice
              name="From over"
              value={from}
              options={overs.filter((o) => o <= +to)}
              change={start}
            />
            <Choice
              name="To over"
              value={to}
              options={overs.filter((o) => o >= +from)}
              change={end}
            />
            <Choice
              name="Outcome"
              value={outcome}
              options={['', 0, 1, 2, 3, 4, 6, 'W', 'Wd', 'Nb', 'B']}
              change={setOutcome}
            />
          </div>
          <p>
            {tracked.length} tracked {pitch ? 'bounces' : 'shots'} from {source.length} deliveries
            {pitch && (
              <>
                {' '}
                · {source.length - tracked.length} missing or unsupported · zone list {rows.length}
              </>
            )}
          </p>
          <div className="visual">
            {pitch ? (
              <PitchMap
                rows={tracked}
                active={active}
                pick={(b) => {
                  choose('');
                  pick(b);
                }}
                zone={zone}
                choose={(z) => {
                  choose(z);
                  setSeq(undefined);
                }}
              />
            ) : (
              <Wheel rows={rows} active={active} pick={pick} />
            )}
            <div>
              {active ? (
                <div className="detail">
                  <b>
                    #{active.seq} · {active.batter} vs {active.bowler}
                  </b>
                  <p>
                    {active.over - 1}.{active.position} · {t?.dismissal ?? active.outcome} ·{' '}
                    {active.score}/{active.wickets}
                  </p>
                  {pitch && t && (
                    <p>
                      {t.style} · {t.speedKph} km/h · {t.pitchLengthM} m · {bounce(active)?.zone}
                    </p>
                  )}
                  {t?.angleDeg != null && (
                    <p>
                      {direction(t.angleDeg)} · {t.angleDeg}° · {t.distanceM} m
                    </p>
                  )}
                  <button onClick={() => watch(active)}>Replay #{active.seq}</button>
                </div>
              ) : (
                <p>
                  {seq !== undefined ? '#' + seq + ' has no matching tracking in this view. ' : ''}
                  {rows.length
                    ? 'Select a delivery below.'
                    : 'No tracked deliveries for these filters.'}
                </p>
              )}
              <div className="events" role="group" aria-label="Linked deliveries">
                {rows.map((b) => (
                  <button
                    key={b.seq}
                    aria-pressed={active === b}
                    onFocus={() => pick(b)}
                    onClick={() => pick(b)}
                    onPointerMove={(e) => {
                      if (e.pointerType === 'mouse') pick(b);
                    }}
                  >
                    #{b.seq} · {b.over - 1}.{b.position} · {b.batter} ·{' '}
                    {b.tracking?.dismissal ?? b.outcome}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
