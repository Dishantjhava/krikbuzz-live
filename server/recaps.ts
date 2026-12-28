import { z } from 'zod';
import { styles } from './ai-schema.ts';
import { parseUnambiguous } from './ai-text.ts';
import type { Pool } from 'pg';
import type { Match } from '../shared/cricket.ts';
import { batting, oversOf, sum, type Book, type Moment, type Recap } from '../shared/book.ts';
import { bookAt } from './book.ts';

export async function frozen(pool: Pool, match: string, through: number) {
  const row = (
    await pool.query<{ snapshot: Match; round_no: number; innings: number }>(
      'SELECT snapshot,round_no,innings FROM innings_recaps WHERE match_id=$1 AND seq=$2',
      [match, through],
    )
  ).rows[0];
  if (!row) return;
  const m = row.snapshot;
  if (
    m.id !== match ||
    m.seq !== through ||
    m.round !== row.round_no ||
    m.innings.length !== row.innings
  )
    return;
  const book = await bookAt(pool, m, m.innings.length);
  if (book.ended && book.balls.at(-1)?.seq === through) return book;
}

export function summaryTask(book: Book) {
  const { round, innings, through, balls, target } = book;
  const last = balls.at(-1)!,
    groups = oversOf(balls);
  const best = groups.filter((o) => o.complete).sort((a, b) => b.runs - a.runs)[0];
  const bat = batting(balls)[0]!,
    end = { over: last.over, seq: last.seq };
  const options: Moment[] = [];
  const add = (
    code: string,
    value: number,
    label: string,
    detail: string,
    clause: string,
    focus: Moment['focus'],
  ) => {
    options.push({
      id: [round, innings, through, code].join('-'),
      value,
      label,
      detail,
      clause,
      focus,
    });
  };
  if (target && last.score >= target)
    add(
      'win',
      last.runs,
      'Winning runs',
      'Delivery #' + last.seq,
      'The chase ended on ' +
        (last.outcome === 'Wd'
          ? 'a wide'
          : last.outcome === 'Nb'
            ? 'a no-ball'
            : last.outcome === 'B'
              ? 'a bye'
              : 'delivery #' + last.seq),
      end,
    );
  if (bat.runs)
    add('bat', bat.runs, bat.name, bat.balls + ' balls faced', bat.name + ' made ' + bat.runs, {
      over: bat.events[0]!.over,
      player: bat.name,
    });
  if (best) {
    const range = groups.filter((o) => o.complete && o.runs === best.runs).map((o) => o.over);
    const tied = range.length > 1;
    add(
      'over',
      best.runs,
      tied ? 'Joint biggest overs' : 'Biggest over',
      tied ? range.length + ' tied overs' : 'Over ' + best.over,
      tied
        ? 'Overs ' + range.join(', ') + ' brought ' + best.runs + ' runs each'
        : 'Over ' + best.over + ' brought ' + best.runs + ' runs',
      { over: best.over, range },
    );
  }
  if (groups.length >= 4) {
    const finish = groups.slice(-4),
      runs = sum(finish.flatMap((o) => o.events));
    add(
      'close',
      runs,
      'Closing runs',
      'Overs ' + finish[0]!.over + '–' + last.over,
      'The last four overs' +
        (!finish.at(-1)!.complete ? ' (including the partial over)' : '') +
        ' added ' +
        runs,
      { over: finish[0]!.over, range: finish.map((o) => o.over) },
    );
  }
  const extras = balls.filter((b) => typeof b.outcome !== 'number' && b.runs);
  if (extras.length)
    add('extra', extras.length, 'Extras', 'Team total', extras.length + ' runs came from extras', {
      over: extras[0]!.over,
      seq: extras[0]!.seq,
    });
  add(
    'wickets',
    last.wickets,
    'Wickets lost',
    'At the finish',
    'Wickets lost · ' + last.wickets,
    end,
  );
  const legal = balls.filter((b) => b.legal).length;
  add('legal', legal, 'Legal balls', balls.length + ' deliveries', 'Legal balls · ' + legal, end);
  add(
    'score',
    last.score,
    'Total runs',
    'Innings ' + innings,
    'Final score ' + last.score + '/' + last.wickets,
    end,
  );
  function compose(moments: Moment[], style: 'short' | 'full'): Recap['story'] {
    return {
      moments,
      text:
        style === 'full'
          ? moments.map((m) => m.clause + '.').join(' ')
          : moments.map((m) => m.label + ' ' + m.value).join(' · '),
    };
  }
  return {
    fallback: compose(options.slice(0, 3), 'full'),
    factIds: options.map((m) => m.id),
    prompt:
      'Return JSON only. Order exactly three different supplied fact IDs in ids. Use style full for sentences or short for captions. Facts ' +
      JSON.stringify(options.map(({ id, clause }) => ({ id, clause }))),
    check(raw: string) {
      const value = this.validate(raw);
      return value
        ? ({ ok: true, value } as const)
        : ({ ok: false, reason: 'content_rejected' } as const);
    },
    validate(raw: string) {
      try {
        const parsed = z
          .strictObject({ ids: z.array(z.string()).length(3), style: z.enum(styles) })
          .parse(parseUnambiguous(raw));
        if (new Set(parsed.ids).size !== 3) return;
        const chosen = parsed.ids.map((id) => options.find((o) => o.id === id));
        if (chosen.every((m) => m !== undefined)) return compose(chosen, parsed.style);
      } catch {
        /* No free text or extra fields can be persisted. */
      }
    },
  };
}
// Only re-read frozen innings on a change. The gateway shares these cards across viewers.
export function recapReader(pool: Pool) {
  let previous = '',
    cards: Recap[] = [];
  return async () => {
    const { rows } =
      await pool.query(`SELECT r.seq::float8 AS seq,w.state,w.result,w.source FROM innings_recaps r JOIN ai_work w USING(match_id,seq)
 WHERE r.match_id='demo' AND w.task='summary' ORDER BY r.seq DESC LIMIT 4`);
    const key = JSON.stringify(rows);
    if (previous !== key) {
      const next: Recap[] = [];
      for (const row of rows) {
        const book = await frozen(pool, 'demo', row.seq);
        if (!book) continue;
        const last = book.balls.at(-1)!;
        const result =
          book.target === undefined
            ? 'Innings break'
            : last.score === book.target - 1
              ? 'Tied'
              : last.score >= book.target
                ? 'Australia won'
                : 'India won';
        next.push({
          round: book.round,
          innings: book.innings,
          through: book.through,
          result,
          source:
            row.state === 'ready'
              ? row.source
              : row.state === 'pending'
                ? 'Scorebook · AI pending'
                : 'Scorebook',
          story: row.result ?? summaryTask(book).fallback,
        });
      }
      previous = key;
      cards = next;
    }
    return cards;
  };
}
