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

// Metres. Striker's stumps at Z=-10.06. Older rounds use the original illustrative path.
export function shot(ball: Pick<Ball, 'seq' | 'outcome' | 'tracking'>) {
  const o = ball.outcome,
    data = ball.tracking,
    method = data?.dismissal;
  const angle = data
    ? ((data.angleDeg ?? 0) * Math.PI) / 180
    : (ball.seq % 2 ? 1 : -1) * (0.5 + ((ball.seq * 37) % 130) / 100);
  const line = data?.lineM ?? (o === 'Wd' ? 1.6 : o === 'W' ? 0 : o === 'B' ? -0.6 : 0.32);
  const projection = line * Math.sin(angle) - 8.5 * Math.cos(angle);
  const rope = Math.sqrt(63 ** 2 - 8.5 ** 2 - line ** 2 + projection ** 2) - projection;
  const distance =
    data?.distanceM ??
    (o === 6 ? rope + 4 : o === 4 ? rope : o === 3 ? 53 : o === 2 ? 39 : o === 1 ? 24 : 5);
  const caught = method === 'Caught';
  const struck = typeof o === 'number' || caught;
  const dx = Math.sin(angle) * distance,
    dz = Math.cos(angle) * distance;
  // Horizontal speed drops on pitching. Preserve flight time until contact,
  // then compress the longer fielding sequence to fit the 2.5 s live cadence.
  const pitchZ = data ? data.pitchLengthM - 10.06 : -4.55;
  const speed = (data?.speedKph ?? 125) / 3.6;
  const pitchTime = data ? release + (8.55 - pitchZ) / speed : bounce;
  const impact = data ? pitchTime + (pitchZ + 8.5) / (speed * 0.79) : contact;
  const pitchLine = -0.6 + ((line + 0.6) * (8.55 - pitchZ)) / 17.05;
  const height = method === 'LBW' ? 0.34 : method === 'Bowled' ? 0.4 : 0.57;
  const span = duration - impact;
  const brokenAt =
    method === 'Bowled' ? impact + 0.075 : method === 'Stumped' ? impact + 0.49 : Infinity;
  function at(t: number): Point {
    if (t <= pitchTime) {
      const u = clamp((t - release) / (pitchTime - release));
      return [
        -0.6 + (pitchLine + 0.6) * u,
        2.32 * (1 - u) + 0.06 * u + 4.905 * (pitchTime - release) ** 2 * u * (1 - u),
        8.55 + (pitchZ - 8.55) * u,
      ];
    }
    if (t < impact) {
      const u = (t - pitchTime) / (impact - pitchTime);
      return [
        pitchLine + (line - pitchLine) * u,
        0.06 + (height - 0.06) * u + 4.905 * (impact - pitchTime) ** 2 * u * (1 - u),
        pitchZ - (pitchZ + 8.5) * u,
      ];
    }
    const elapsed = t - impact,
      p = clamp(elapsed / span);
    if (method === 'LBW') {
      const u = clamp(elapsed / 0.25);
      return [line - 0.34 * u, height - (height - 0.06) * u * u, -8.5 + 0.45 * u];
    }
    if (method === 'Bowled') {
      const u = clamp(elapsed / 0.075),
        v = clamp((elapsed - 0.075) / 0.36);
      return [
        line + 0.65 * v,
        height + 0.12 * u + 0.45 * v - 0.91 * v * v,
        -8.5 - 1.56 * u + 0.58 * v,
      ];
    }
    if (method === 'Stumped') {
      const u = clamp(elapsed / 0.15),
        v = ease((elapsed - 0.15) / 0.34);
      return [line * (1 - v), height + 0.1 * u + 0.08 * v, -8.5 - 2.32 * u + 0.76 * v];
    }
    if (!struck) {
      const u = clamp(p * 5);
      return [line, 0.57 + 0.2 * u - 0.18 * u * u, -8.5 - 4.5 * u];
    }
    const u = clamp(p / (o === 0 ? 0.44 : o === 6 ? 1 : 0.84));
    const r = o === 6 || caught ? u : u * (1.42 - 0.42 * u);
    const h = caught
      ? 0.57 + 0.85 * u + 27 * u * (1 - u)
      : o === 6
        ? 0.57 + 3 * u + 54 * u * (1 - u)
        : 0.06 +
          0.51 * Math.max(0, 1 - u * 6) +
          (o === 0 ? 0.08 : 1.2) * Math.abs(Math.sin(u * 6 * Math.PI)) * Math.pow(1 - u, 3);
    return [line + dx * r, h, -8.5 + dz * r];
  }
  return { at, angle, struck, distance, impact, pitchTime, brokenAt, caught, line, method };
}
