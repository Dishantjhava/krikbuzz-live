import type { Ball } from '../../shared/cricket';
import { duration, shot } from './motion';
export const colors: Record<string, string> = {
  '0': '#435567',
  '1': '#047463',
  '2': '#1953b2',
  '3': '#8b3c07',
  '4': '#7526a4',
  '6': '#bc1741',
  W: '#85212a',
};
export function vector(b: Ball) {
  const t = b.tracking;
  if (
    !t ||
    t.angleDeg == null ||
    t.distanceM == null ||
    ![t.angleDeg, t.distanceM, t.lineM].every(Number.isFinite)
  )
    return;
  const path = shot(b);
  if (!path.struck) return;
  const [x, , z] = path.at(duration);
  return { x, y: -z, start: t.lineM };
}
export function filter(rows: Ball[], from: number, to: number, outcome: string, batter: string) {
  return rows.filter(
    (b) =>
      b.over >= from &&
      b.over <= to &&
      (!outcome || String(b.outcome) === outcome) &&
      (!batter || b.batter === batter),
  );
}
export const exact = (rows: Ball[], seq?: number) => rows.find((b) => b.seq === seq);
