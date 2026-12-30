import { oversLimit, type Ball } from '../../shared/cricket';
export function moment(rows: Ball[], seq: number) {
  const i = rows.findIndex((b) => b.seq === seq);
  if (i < 0) return;
  const b = rows[i]!;
  const legal = (b.over - 1) * 6 + b.position - 1 + Number(b.legal);
  const hands = 10 - b.wickets,
    left = oversLimit * 6 - legal;
  let recent = 0,
    used = 0,
    free = false,
    known = false;
  for (let j = i; j >= 0 && used < 12; j--) {
    const e = rows[j]!;
    recent += e.runs;
    if (!known && e.outcome !== 'Wd') {
      free = e.outcome === 'Nb';
      known = true;
    }
    if (e.legal) used++;
  }
  return {
    hands,
    left,
    free,
    used,
    recent,
    legal,
    projection: !hands || !left ? b.score : legal ? Math.round((b.score * 120) / legal) : null,
  };
}
export const turning = (b: Ball) => b.outcome === 'W' || b.outcome === 4 || b.outcome === 6;
