import type { Ball } from '../../shared/cricket';

export const release = 0.74,
  bounce = 1.08,
  contact = 1.23,
  duration = 2.42;
export const clamp = (n: number) => Math.min(1, Math.max(0, n));
export function ease(t: number) {
  const u = clamp(t);
  return u * u * (3 - 2 * u);
}
export type Point = [number, number, number];

// The feed records outcomes, not tracking coordinates. Sequence makes replays repeatable.
// Metres, with the striker at negative Z. Time after impact is compressed for highlights.
export function shot(ball: Pick<Ball, 'seq' | 'outcome'>) {
  const o = ball.outcome,
    angle = (ball.seq % 2 ? 1 : -1) * (0.5 + ((ball.seq * 37) % 130) / 100);
  const line = o === 'Wd' ? 1.6 : o === 'W' ? 0 : o === 'B' ? -0.6 : 0.32;
  // Distance from impact to a point just past the 62 m circular rope.
  const projection = line * Math.sin(angle) - 8.5 * Math.cos(angle);
  const rope = Math.sqrt(63 ** 2 - 8.5 ** 2 - line ** 2 + projection ** 2) - projection;
  const distance =
    o === 6 ? rope + 4 : o === 4 ? rope : o === 3 ? 53 : o === 2 ? 39 : o === 1 ? 24 : 5;
  const struck = typeof o === 'number';
  const dx = Math.sin(angle) * distance,
    dz = Math.cos(angle) * distance;
  function at(t: number): Point {
    if (t <= bounce) {
      const u = clamp((t - release) / (bounce - release));
      return [
        -0.6 + (line + 0.6) * u * 0.77,
        2.32 * (1 - u) + 0.06 * u + 0.56 * u * (1 - u),
        8.55 - 13.1 * u,
      ];
    }
    if (t < contact) {
      const u = (t - bounce) / (contact - bounce);
      return [
        line - (line + 0.6) * 0.23 * (1 - u),
        0.06 + 0.51 * u + 0.11 * u * (1 - u),
        -4.55 - 3.95 * u,
      ];
    }
    const p = clamp((t - contact) / (duration - contact));
    if (!struck) {
      const u = clamp(p * 5);
      return [line, 0.57 + 0.35 * u - 0.18 * u * u, -8.5 - (o === 'W' ? 1.5 : 4.5) * u];
    }
    const u = clamp(p / (o === 0 ? 0.44 : o === 6 ? 1 : 0.84));
    const r = o === 6 ? u : u * (1.42 - 0.42 * u);
    // A lofted six clears the rope. Ground shots skip and lose height on each bounce.
    const h =
      o === 6
        ? 0.57 + 3 * u + 54 * u * (1 - u)
        : 0.06 +
          0.51 * Math.max(0, 1 - u * 6) +
          (o === 0 ? 0.08 : 1.2) * Math.abs(Math.sin(u * 6 * Math.PI)) * Math.pow(1 - u, 3);
    return [line + dx * r, h, -8.5 + dz * r];
  }
  return { at, angle, struck, distance };
}
