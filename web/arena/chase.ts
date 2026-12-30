import { outcomes } from '../../shared/outcomes';
const count = (key: (typeof outcomes)[number]) => outcomes.filter((o) => o === key).length;
const runs = [0, 1, 2, 3, 4, 6].map(
  (r) => [r, count(r as 0 | 1 | 2 | 3 | 4 | 6) + (r === 1 ? count('B') : 0)] as const,
);
const wd = count('Wd'),
  nb = count('Nb'),
  wicket = count('W');
export type State = { need: number; left: number; hands: number; free: boolean };
export type Odds = { win: number; tie: number; loss: number };
export function estimate({ need, left, hands, free }: State): Odds | null {
  if (need <= 0) return { win: 100, tie: 0, loss: 0 };
  if (!left || !hands) return { win: 0, tie: need === 1 ? 100 : 0, loss: need === 1 ? 0 : 100 };
  if (need > 1024 || left > 120 || hands > 10) return null;
  // Roll legal-ball layers. Within each layer extras advance to a smaller
  // deficit, so even unbounded runs of wides need no truncation.
  function probability(tie: boolean) {
    const stride = need + 1;
    let prev = new Float64Array(stride * (hands + 1)),
      next = prev.slice();
    const hit = new Float64Array(stride);
    for (let h = 0; h <= hands; h++) prev[h * stride + 1] = Number(tie);
    const reached = Number(!tie);
    for (let l = 1; l <= left; l++) {
      next[1] = Number(tie);
      for (let h = 1; h <= hands; h++) {
        const base = h * stride;
        hit[0] = next[base] = reached;
        for (let n = 1; n <= need; n++) {
          const i = base + n;
          let common = nb * hit[n - 1]!;
          for (const [r, weight] of runs) common += weight * (n <= r ? reached : prev[i - r]!);
          hit[n] = (common + wd * hit[n - 1]! + wicket * prev[i]!) / outcomes.length;
          next[i] = (common + wd * next[i - 1]! + wicket * prev[i - stride]!) / outcomes.length;
        }
      }
      [prev, next] = [next, prev];
    }
    return free ? hit[need]! : prev[hands * stride + need]!;
  }
  const win = Math.round(100 * probability(false));
  const tie = Math.min(100 - win, Math.round(100 * probability(true)));
  return { win, tie, loss: 100 - win - tie };
}
