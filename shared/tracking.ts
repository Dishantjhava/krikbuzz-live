import type { Outcome } from './cricket';

export type Dismissal = 'Bowled' | 'Caught' | 'LBW' | 'Stumped';
export type Tracking = {
  version: 1;
  speedKph: number;
  style: 'Pace' | 'Spin';
  pitchLengthM: number; // distance from striker's stumps to the bounce
  lineM: number; // lateral displacement at the striker
  angleDeg: number | null; // from the striker towards the bowler, positive towards +X
  distanceM: number | null;
  dismissal: Dismissal | null;
};

// Both lineups rotate five bowlers, with spinners in different slots.
const spinners = new Set(['Adam Zampa', 'Matthew Short', 'Kuldeep Yadav', 'Axar Patel']);

// Version 1. Keep the replay algorithm stable for the life of the recorded events.
// Generate only after free-hit resolution. The simulation never changes the score.
export function tracking(seq: number, bowler: string, outcome: Outcome): Tracking {
  let seed = (Math.imul(seq, 0x9e3779b1) ^ 0x274ba39d) >>> 0;
  function sample(lo: number, hi: number) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return lo + Math.floor(((seed >>> 0) / 4294967296) * (hi - lo + 1));
  }
  const spin = spinners.has(bowler);
  const speedKph = spin ? sample(76, 99) : sample(124, 149);
  const roll = sample(0, 99);
  const dismissal =
    outcome !== 'W'
      ? null
      : roll < 45
        ? 'Caught'
        : roll < 70
          ? 'Bowled'
          : spin && roll >= 85
            ? 'Stumped'
            : 'LBW';
  const pitchLengthM = sample(32, spin ? 64 : 78) / 10;
  const lineM =
    outcome === 'Wd'
      ? 1.56
      : outcome === 'B'
        ? -0.58
        : dismissal === 'Bowled'
          ? 0
          : dismissal === 'LBW'
            ? -0.02
            : dismissal === 'Stumped'
              ? 0.64
              : sample(18, 42) / 100;
  const angleDeg =
    typeof outcome === 'number' || dismissal === 'Caught'
      ? sample(0, 1)
        ? sample(9, 114)
        : -sample(9, 114)
      : null;
  let distanceM = null;
  if (angleDeg !== null) {
    const a = (angleDeg * Math.PI) / 180;
    const dot = lineM * Math.sin(a) - 8.5 * Math.cos(a);
    const radius = outcome === 6 ? 67 : 63;
    const boundary = Math.sqrt(radius ** 2 - 8.5 ** 2 - lineM ** 2 + dot ** 2) - dot;
    distanceM =
      dismissal === 'Caught'
        ? sample(19, 49)
        : outcome === 4 || outcome === 6
          ? Math.round(boundary * 10) / 10
          : outcome === 3
            ? sample(44, 52)
            : outcome === 2
              ? sample(30, 42)
              : outcome === 1
                ? sample(16, 26)
                : sample(2, 7);
  }
  return {
    version: 1,
    style: spin ? 'Spin' : 'Pace',
    speedKph,
    pitchLengthM,
    lineM,
    angleDeg,
    distanceM,
    dismissal,
  };
}

export function direction(deg: number) {
  const a = Math.abs(deg);
  if (a < 18) return 'Straight';
  if (deg < 0) return a < 38 ? 'Mid-off' : a < 72 ? 'Cover' : a < 99 ? 'Point' : 'Backward point';
  return a < 38 ? 'Mid-on' : a < 72 ? 'Midwicket' : a < 99 ? 'Square leg' : 'Fine leg';
}
