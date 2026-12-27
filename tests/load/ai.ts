import { setTimeout as delay } from 'node:timers/promises';
import type { Provider } from '../../server/generation.ts';
import type { Ball } from '../../shared/cricket.ts';
import type { Answer } from '../../shared/book.ts';
import type { Traffic } from './traffic.ts';
import { distribution } from './metrics.ts';
import { requireCheck } from './day3.ts';

export const fixture: Provider = {
  source: 'Fixture',
  async run(task, prompt, signal) {
    await delay(task === 'commentary' ? 350 : task === 'summary' ? 700 : 450, undefined, {
      signal,
    });
    if (task === 'commentary') {
      const example = /^Example: (.+)$/m.exec(prompt);
      if (!example) throw Error('Missing commentary fixture example');
      return { status: 200, text: example[1]! };
    }
    if (task === 'ask')
      return {
        status: 200,
        text: JSON.stringify({
          tool: 'score',
          innings: Number(prompt.match(/Default innings (\d)/)![1]),
        }),
      };
    const facts = JSON.parse(prompt.split('Facts ')[1]!);
    return {
      status: 200,
      text: JSON.stringify({
        ids: facts.slice(0, 3).map((f: { id: string }) => f.id),
        style: 'full',
      }),
    };
  },
};

export async function monitorAI(traffic: Traffic) {
  const { pool } = traffic.r.db;
  const stop = new AbortController();
  let errors = 0,
    peak = 0;
  const asked: { answer: Answer; ms: number; seq: number }[] = [];
  const streams = await Promise.all(
    Array.from({ length: 50 }, async (_, i) => {
      const res = await fetch(traffic.base(i) + 'matches/demo/insights/live', {
        signal: stop.signal,
      });
      const seen = new Map<number, string>();
      const done = (async () => {
        const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
        let raw = '';
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          raw += part.value;
          const frames = raw.split('\n\n');
          raw = frames.pop()!;
          for (const frame of frames)
            if (frame.startsWith('data: ')) {
              for (const row of JSON.parse(frame.slice(6)).lines) {
                if (
                  row.source !== 'Fixture' ||
                  (seen.has(row.seq) && seen.get(row.seq) !== row.line)
                )
                  errors++;
                seen.set(row.seq, row.line);
              }
            }
        }
      })().catch(() => {
        if (!stop.signal.aborted) errors++;
      });
      return { seen, done };
    }),
  );
  const timer = setInterval(() => {
    void pool.query("SELECT count(*)::int AS n FROM ai_work WHERE state='pending'").then(
      (r) => {
        peak = Math.max(peak, r.rows[0].n);
      },
      () => {
        clearInterval(timer);
      },
    );
  }, 250);
  timer.unref();
  return {
    async ask(seq: number) {
      const at = performance.now();
      const res = await fetch(traffic.base(seq) + 'matches/demo/ask?evidence=1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: 'Current score?' }),
        signal: AbortSignal.timeout(6500),
      });
      if (!res.ok) throw Error();
      const answer = await res.json();
      asked.push({ answer, ms: performance.now() - at, seq });
    },
    async verify(out: Record<string, unknown>, history: Ball[]) {
      clearInterval(timer);
      stop.abort();
      await Promise.all(streams.map((s) => s.done));
      const calls = (
        await pool.query(
          'SELECT task,sum(calls)::int AS n FROM ai_usage GROUP BY task ORDER BY task',
        )
      ).rows;
      const work = (
        await pool.query('SELECT seq::int AS seq,task,result,state,source FROM ai_work')
      ).rows;
      const accepted = work.filter((w) => w.state === 'ready' && w.source === 'Fixture');
      const lines = accepted.filter((w) => w.task === 'commentary');
      const recaps = accepted.length - lines.length;
      const hits = streams.reduce(
        (n, s) => n + lines.filter((w) => s.seen.get(w.seq) === w.result).length,
        0,
      );
      const correct = asked.filter(({ answer: a, seq }) => {
        const book = a.evidence?.book;
        const b = book && history[book.through - 1];
        return (
          b &&
          book.through === seq &&
          a.source === 'Fixture' &&
          book.round === b.round &&
          book.innings === b.innings &&
          a.answer.includes(' ' + b.score + '/' + b.wickets + ' ')
        );
      }).length;
      out.generation = {
        calls,
        delayMs: { commentary: 350, summary: 700, ask: 450 },
        work: work.length,
        scorebook: work.length - accepted.length,
        aiLive: 0,
        fixtureLines: lines.length,
        recaps,
        peakPendingSample250ms: peak,
        correct,
        askMs: distribution(asked.map((a) => a.ms)),
        streams: streams.length,
        hits,
        errors,
      };
      const n = (task: string) => calls.find((c) => c.task === task)?.n ?? 0;
      requireCheck(
        !errors &&
          hits === 50 * 200 &&
          lines.length === 200 &&
          accepted.length === work.length &&
          correct === 40 &&
          n('ask') === 40 &&
          n('summary') === recaps &&
          n('commentary') === 200,
        'shared AI acceptance',
      );
    },
  };
}
