import { it, expect } from 'vitest';
import { deliver, newMatch } from '../shared/scoring';
import { shot, duration, release } from '../web/arena/motion';
import { director } from '../web/arena/director';
it('reconstructs framing after a seek across tracked and legacy outcomes', () => {
  const seen = new Set();
  for (let seq = 0; seq < 100; seq++) {
    const b = deliver(
      { ...newMatch(), seq },
      ([0, 'W', 'Wd', 'B', 'Nb', 1, 4, 6] as const)[seq % 8]!,
      '',
      seq === 0 ? 'legacy' : 'v1',
    ).ball;
    const path = shot(b);
    if (path.method) seen.add(path.method);
    for (const t of [0, release, path.pitchTime, path.impact, duration]) {
      const lens = director(b.seq, path, t, path.at(t));
      expect([...lens.eye, ...lens.aim, lens.fov].every(Number.isFinite)).toBe(true);
      expect(director(b.seq, shot(b), t, path.at(t))).toEqual(lens);
    }
  }
  expect(seen.has('Caught')).toBe(true);
});
