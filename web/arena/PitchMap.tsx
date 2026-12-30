import { useState } from 'react';
import type { Linked } from './MatchLab';
import { bounce, cells, zones } from './pitch';
export function PitchMap({
  rows,
  active,
  pick,
  zone,
  choose,
}: Linked & { zone: string; choose: (s: string) => void }) {
  const [density, setDensity] = useState(false);
  const bins = cells(rows);
  const high = Math.max(0, ...bins.map((c) => c.balls.length));
  const speeds = rows.map((b) => b.tracking!.speedKph);
  return (
    <div>
      <div className="tools">
        {['Points', 'Density'].map((k, i) => (
          <button key={k} aria-pressed={density === !!i} onClick={() => setDensity(!!i)}>
            {k}
          </button>
        ))}
      </div>
      {speeds.length > 0 && (
        <p>
          {Math.min(...speeds)}–{Math.max(...speeds)} km/h · Mean{' '}
          {(speeds.reduce((a, b) => a + b, 0) / speeds.length).toFixed(1)} km/h
        </p>
      )}
      <svg
        viewBox="0 0 310 310"
        role="img"
        aria-label="Pitch viewed from the striker, off side left"
      >
        <rect x="55" y="22" width="200" height="250" fill="#f8eac8" />
        <g fontSize="12" fill="#163259" textAnchor="middle">
          <text x="155" y="15">
            Bowler ↑
          </text>
          {[0, 4, 6, 10].map((m) => (
            <g key={m}>
              <path d={'M55 ' + (272 - m * 25) + 'h200'} stroke="#907543" />
              <text x="28" y={276 - m * 25}>
                {m} m
              </text>
            </g>
          ))}
          <text x="281" y="80">
            Short
          </text>
          <text x="281" y="151">
            Good
          </text>
          <text x="281" y="222">
            Full
          </text>
          <path d="M55 241.5h200" stroke="white" strokeWidth="4" />
          <text x="282" y="245">
            Crease
          </text>
          <path d="M149 267v10m6 -10v10m6 -10v10" stroke="#4f3821" strokeWidth="3" />
          <text x="155" y="297">
            Off ← Striker → Leg
          </text>
        </g>
        {density
          ? bins.map((c) => (
              <g key={c.id} onClick={() => pick(c.balls[0]!)} style={{ cursor: 'pointer' }}>
                <rect
                  x={55 + c.col * 25}
                  y={247 - c.row * 25}
                  width="25"
                  height="25"
                  fill="#1248a6"
                  opacity={0.15 + (0.85 * c.balls.length) / high}
                  stroke={c.balls.some((b) => b === active) ? '#ed4929' : 'white'}
                  strokeWidth="2"
                />
                <text
                  x={67.5 + c.col * 25}
                  y={264 - c.row * 25}
                  textAnchor="middle"
                  fontSize="11"
                  fill={c.balls.length / high > 0.5 ? 'white' : '#10213f'}
                >
                  {c.balls.length}
                </text>
              </g>
            ))
          : rows.map((b) => {
              const p = bounce(b)!;
              return p.out ? null : (
                <circle
                  key={b.seq}
                  cx={155 + p.x * 50}
                  cy={272 - p.m * 25}
                  r={active === b ? 7 : 5}
                  stroke="white"
                  fill={active === b ? '#af2433' : '#1646ad'}
                  onPointerMove={(e) => {
                    if (e.pointerType === 'mouse') pick(b);
                  }}
                  onClick={() => pick(b)}
                  style={{ cursor: 'pointer' }}
                />
              );
            })}
      </svg>
      <p>
        {density ? 'Balls per cell · 0 (blank) to ' + high : 'Red marks the selected ball'} ·{' '}
        {rows.filter((b) => bounce(b)?.out).length} outside plot
      </p>
      <div className="tools">
        {['', ...zones].map((z) => (
          <button key={z} aria-pressed={zone === z} onClick={() => choose(z)}>
            {z || 'All zones'} · {rows.filter((b) => !z || bounce(b)?.zone === z).length}
          </button>
        ))}
      </div>
    </div>
  );
}
