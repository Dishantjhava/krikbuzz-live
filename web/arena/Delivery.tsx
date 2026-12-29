import { useState } from 'react';
import { Crosshair, Gauge, MoveUpRight } from 'lucide-react';
import type { Ball } from '../../shared/cricket';
import { direction } from '../../shared/tracking';
import { duration, shot } from './motion';

function Field({ ball }: { ball: Ball }) {
  const [x, , z] = shot(ball).at(duration);
  const endX = 150 + x * 1.18,
    endY = 88 - z * 1.18;
  const startX = 150 + ball.tracking!.lineM * 1.18;
  const startY = 88 + 8.5 * 1.18;
  return (
    <svg viewBox="0 0 300 176" aria-label="Shot from striker towards the field" role="img">
      <circle cx="150" cy="88" r="80" fill="#e3f5ee" stroke="#bbdfd3" />
      <circle cx="150" cy="88" r="73" fill="#c7ebdc" stroke="#72c7a6" strokeWidth="1.4" />
      {Array.from({ length: 8 }, (_, j) => (
        <path
          key={j}
          d="M150 88 V15"
          transform={'rotate(' + j * 45 + ' 150 88)'}
          stroke="#94d7bc"
          strokeWidth=".7"
        />
      ))}
      <circle cx="150" cy="88" r="33" fill="#a2e0c6" stroke="white" strokeDasharray="3 3" />
      <rect x="146" y="74" width="8" height="28" rx="2" fill="#ffdfac" stroke="#fff" />
      <path d="M146 78h8M146 98h8" stroke="#fff" />
      <g fill="#5b708b" textAnchor="middle" fontSize="10" fontWeight="650" letterSpacing="1">
        <text x="35" y="91">
          OFF
        </text>
        <text x="265" y="91">
          LEG
        </text>
      </g>
      <line
        x1={startX}
        y1={startY}
        x2={endX}
        y2={endY}
        stroke="#1556e9"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <circle cx={startX} cy={startY} r="3.1" fill="white" stroke="#0f2950" strokeWidth="1.4" />
      <circle cx={endX} cy={endY} r="11" fill="#1663ff30" />
      <circle cx={endX} cy={endY} r="5" fill="#1556e9" stroke="white" strokeWidth="2" />
    </svg>
  );
}
function Pitch({ ball }: { ball: Ball }) {
  const path = shot(ball);
  const [x, , z] = path.at(path.pitchTime);
  const px = 150 + 25 * x,
    py = 12 + (z + 10.06) * 7.55;
  return (
    <svg viewBox="0 0 300 176" role="img" aria-label="Pitch map showing the bounce point">
      <rect x="79" y="6" width="142" height="164" rx="22" fill="#daf3e7" />
      <rect x="103" y="6" width="94" height="164" rx="4" fill="#efdcb6" />
      <path
        d="M93 25H207M93 152H207M115 5V25M185 5V25M115 152V170M185 152V170"
        stroke="white"
        strokeWidth="2"
        fill="none"
      />
      <path d="M140 12h20m-20 152h20" stroke="#455067" strokeWidth="4" />
      <path d="M103 42H197M103 61H197" stroke="#b9a580" strokeDasharray="4 3" />
      <g fill="#5b708b" fontWeight="600" fontSize="11">
        <text x="228" y="34">
          Full
        </text>
        <text x="228" y="56">
          Good
        </text>
        <text x="228" y="111">
          Short
        </text>
      </g>
      <path
        d={'M135 155 L' + px + ' ' + py + ' L' + (150 + 25 * path.line) + ' 24'}
        stroke="#1556e9"
        fill="none"
        strokeWidth="2.5"
      />
      <circle cx={px} cy={py} r="11" fill="#1663ff30" />
      <circle cx={px} cy={py} r="5" fill="#1556e9" stroke="white" strokeWidth="2" />
    </svg>
  );
}
export function Delivery({ ball }: { ball?: Ball }) {
  const [pitch, setPitch] = useState(false);
  const data = ball?.tracking;
  const withShot = data?.angleDeg != null;
  const showPitch = pitch || !withShot;
  return (
    <section className="panel delivery-analysis" aria-label="Delivery analysis">
      <div className="delivery-head">
        <h2>
          <Crosshair />
          Delivery analysis
        </h2>
        {data && (
          <div className="map-toggle">
            <button disabled={!withShot} aria-pressed={!showPitch} onClick={() => setPitch(false)}>
              Shot
            </button>
            <button aria-pressed={showPitch} onClick={() => setPitch(true)}>
              Pitch
            </button>
          </div>
        )}
      </div>
      {data && ball ? (
        <>
          <div className="map-holder">
            {showPitch ? <Pitch ball={ball} /> : <Field ball={ball} />}
          </div>
          <div className="delivery-outcome">
            {data.dismissal && <strong>{data.dismissal}</strong>}
            {showPitch
              ? data.pitchLengthM < 4
                ? 'Full length'
                : data.pitchLengthM < 6.5
                  ? 'Good length'
                  : 'Short of a length'
              : direction(data.angleDeg!)}
            <span>·</span>
            {showPitch ? data.pitchLengthM.toFixed(1) + ' m from stumps' : data.distanceM + ' m'}
          </div>
          <div className="tracking-values">
            <div>
              <span>
                <Gauge size={16} />
                Ball speed
              </span>
              <strong>
                {data.speedKph} <small>km/h</small>
              </strong>
            </div>
            <div>
              <span>
                <MoveUpRight size={16} /> {withShot ? 'Direction' : 'Bowling'}
              </span>
              <strong>
                {withShot ? (
                  <>
                    {Math.abs(data.angleDeg!)}° <small>{data.angleDeg! < 0 ? 'off' : 'leg'}</small>
                  </>
                ) : (
                  data.style
                )}
              </strong>
            </div>
          </div>
        </>
      ) : (
        <p>
          {ball
            ? 'Tracking unavailable for this earlier delivery.'
            : 'Waiting for the first delivery…'}
        </p>
      )}
    </section>
  );
}
