import { ease, release, duration, type Point, type shot } from './motion';
// Dolly behind the bowler, then cut to a fixed field camera and pan.
// Derive all framing from the playhead so a seek needs no camera history.
export function director(
  seq: number,
  path: ReturnType<typeof shot>,
  time: number,
  [x, y, z]: Point,
) {
  const side = seq % 2 ? 1 : -1;
  const flight = ease((time - release) / (path.pitchTime - release));
  const push = ease(time / path.impact);
  if (time < path.impact + 0.055) {
    return {
      eye: [side * (4.6 - 2 * push), 4.5 - 1.1 * push, 31 - 5 * push] as Point,
      aim: [path.line * flight, 1.55 - 0.48 * flight, 6 - 12 * flight] as Point,
      fov: 32 - 9 * push,
    };
  }
  const track = ease((time - path.impact) / (duration - path.impact));
  if (!path.struck || (!path.caught && path.distance <= 8)) {
    const keeper = path.method === 'Stumped' || (!path.method && !path.struck);
    return {
      eye: [side * (8 - track), 2.7, -5] as Point,
      aim: [x * 0.6, 0.94, keeper ? -11 : -9] as Point,
      fov: keeper ? 38 : 32,
    };
  }
  const [ex, , ez] = path.at(duration);
  const reach = Math.max(14, path.distance * 0.64);
  const center = 0.45 + 0.04 * track;
  return {
    eye: [
      ex * center + Math.cos(path.angle) * reach,
      reach * 0.36 + 3,
      -8.5 + (ez + 8.5) * center - Math.sin(path.angle) * reach,
    ] as Point,
    aim: [x, Math.max(1.1, y * 0.88), z] as Point,
    fov: 36 - 7 * track,
  };
}
