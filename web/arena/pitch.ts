import type { Ball } from '../../shared/cricket';
import { shot } from './motion';
export const zones = ['Full', 'Good', 'Short'] as const;
export function zone(m: number) {
  return m < 4 ? 'Full' : m < 6 ? 'Good' : 'Short';
}
export function bounce(b: Ball) {
  const t = b.tracking;
  if (
    !t ||
    ![t.lineM, t.pitchLengthM, t.speedKph].every(Number.isFinite) ||
    t.speedKph <= 0 ||
    t.pitchLengthM < 1.56 ||
    t.pitchLengthM >= 18.61
  )
    return;
  const path = shot(b);
  const [x] = path.at(path.pitchTime);
  return {
    x,
    m: t.pitchLengthM,
    zone: zone(t.pitchLengthM),
    out: Math.abs(x) >= 2 || t.pitchLengthM >= 10,
  };
}
export function bowling(rows: Ball[], bowler: string, style: string) {
  return rows.filter(
    (b) => (!bowler || b.bowler === bowler) && (!style || b.tracking?.style === style),
  );
}
export function cells(rows: Ball[]) {
  const counts = new Map<string, Ball[]>();
  for (const b of rows) {
    const p = bounce(b);
    if (!p || p.out) continue;
    const id = Math.floor((p.x + 2) * 2) + ',' + Math.floor(p.m);
    const group = counts.get(id) ?? [];
    group.push(b);
    counts.set(id, group);
  }
  return [...counts].map(([id, balls]) => ({
    id,
    col: Number(id.split(',')[0]),
    row: Number(id.split(',')[1]),
    balls,
  }));
}
