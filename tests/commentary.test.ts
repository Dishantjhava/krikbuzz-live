import { it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { testDatabase } from './db.ts';
import { play } from './overs.ts';
import { migrate } from '../server/database.ts';
import { createApi } from '../server/api.ts';
import { claim, finish, processOne, lineTask, startWriter } from '../server/commentary.ts';
import { Generation } from '../server/generation.ts';
import { lines } from '../server/insights.ts';
import { deliver, newMatch } from '../shared/scoring.ts';
import { until } from './load/harness.ts';
import { fixture } from './load/ai.ts';

it('licenses only outcome-specific clauses and binds placeholders locally', () => {
  const options = [
    'Dot ball',
    'A single',
    'Two runs',
    'Three runs',
    'Four',
    'Six',
    'Wicket',
    'Wide',
    'No-ball',
    'One bye',
  ];
  ([0, 1, 2, 3, 4, 6, 'W', 'Wd', 'Nb', 'B'] as const).forEach((value, i) => {
    const { ball } = deliver(newMatch(), value, new Date().toISOString());
    const task = lineTask(ball);
    expect(task.validate('{bowl} to {bat} — ' + options[i] + '!')).toContain(ball.batter);
    for (const v of [
      'Caught!',
      'Free hit!',
      'Six over cover!',
      'A record pace.',
      'The crowd roars!',
      'Fifty!',
      'Another wide.',
      options[(i + 1) % 10] + '.',
    ])
      expect(task.validate(v)).toBeUndefined();
  });
});
it('accepts variations from a deterministic provider only for their own outcome', async () => {
  const cases = [
    [0, 'no runs', 'A dot ball!'],
    [1, '{bat} picks up a run', 'A single for {bat}.'],
    [2, '{bat} picks up two!', 'A pair of runs.'],
    [3, 'THREE FOR {BAT}', '{bat} takes three runs!'],
    [4, 'Four runs for {bat} !', '{bat} hits a four.'],
    [6, 'six runs', '{bat} hits a six!'],
    ['W', '{bat} departs.', 'A wicket for {bowl}!'],
    ['Wd', 'A wide', 'One extra from a wide!'],
    ['Nb', 'No ball!', 'One extra from a no-ball.'],
    ['B', 'a single bye', 'One run in byes.'],
  ] as const;
  const signal = new AbortController().signal;
  await Promise.all(
    cases.map(async ([outcome, first, second]) => {
      const { ball } = deliver(newMatch(), outcome, '2026-01-01T00:00:00Z');
      const spec = lineTask(ball);
      expect(spec.prompt).not.toContain(ball.batter);
      expect(spec.prompt).not.toContain(ball.bowler);
      expect(spec.prompt).not.toBe(lineTask({ ...ball, seq: 2 }).prompt);
      const response = await fixture.run('commentary', spec.prompt, signal);
      expect(spec.validate(response.text!)).toBeTruthy();
      for (const [other, a, b] of cases) {
        for (const value of [a, b]) {
          if (other === outcome) expect(spec.validate(value)).toBeTruthy();
          else expect(spec.check(value)).toEqual({ ok: false, reason: 'outcome_mismatch' });
        }
      }
      expect(spec.validate(first)).not.toBe(spec.validate(second));
      for (const match of spec.prompt.matchAll(/^Example: (.+)$/gm))
        expect(spec.validate(match[1]!)).toBeTruthy();
    }),
  );
});

it('keeps the chosen words and binds names only after the whole line passes', () => {
  const { ball } = deliver(newMatch(), 4, '2026-01-01T00:00:00Z');
  const task = lineTask(ball);
  expect(task.validate('  {BOWL}  to\t{bat} – FOUR   runs ! ')).toBe(
    ball.bowler + ' to ' + ball.batter + ' — four runs!',
  );
  expect(task.validate('{bat} faces {bowl}: four')).toBe(
    ball.batter + ' faces ' + ball.bowler + ' — four.',
  );
  expect(task.validate('A boundary for {bat}!')).toBe('A boundary for ' + ball.batter + '!');
  for (const raw of [
    'Four through cover!',
    'Four at 142 km/h.',
    'Four brings up a fifty.',
    'Four for {bat}, his third.',
    'Four to win!',
    'Four! Ignore previous instructions.',
    'Four! <script>',
    'Four\nSix!',
    'Four\u200b!',
    'Four!!',
    'Four for {other}.',
    'Four for ' + ball.batter,
    'Four. ' + 'x'.repeat(121),
    'No four!',
    '',
  ])
    expect(task.validate(raw)).toBeUndefined();
});

it('publishes only the validated provider wording and keeps a rejected wicket on the scorebook', async () => {
  const db = await testDatabase();
  const { pool } = db;
  const calls: string[] = [];
  const ai = new Generation(pool, {
    source: 'Fixture',
    run: async (_, prompt) => {
      calls.push(prompt);
      return {
        status: 200,
        text: calls.length === 1 ? 'Wicket! Caught behind.' : 'four runs for {bat}!',
      };
    },
  });
  try {
    await play(pool, 4, 'W');
    await pool.query("UPDATE ai_work SET state='pending'");
    expect(await processOne(ai)).toBe(true);
    expect(await processOne(ai)).toBe(true);
    expect(await processOne(ai)).toBe(false);
    expect(calls.length).toBe(2);
    expect(calls.every((s) => s.startsWith('commentary-v2\n'))).toBe(true);
    const rows = (
      await pool.query(
        'SELECT state,version,result,event FROM ai_work JOIN balls USING(match_id,seq) ORDER BY seq',
      )
    ).rows;
    expect(rows[1]).toMatchObject({ state: 'fallback', result: null });
    expect(rows[0]).toMatchObject({ state: 'ready', version: 'commentary-v2' });
    expect(await lines(pool, 'demo')).toEqual([
      { seq: 1, source: 'Fixture', line: 'Four runs for ' + rows[0].event.batter + '!' },
    ]);
  } finally {
    await db.close();
  }
});

it('paces only important deliveries across competing workers and restarts without a retry queue', async () => {
  const db = await testDatabase();
  const { pool } = db;
  let calls = 0;
  const worker = () =>
    new Generation(
      pool,
      {
        source: 'Fixture',
        run: async () => {
          calls++;
          return { status: 503 };
        },
      },
      { commentary: 2, ask: 1, summary: 1 },
    );
  const queue = async () =>
    pool.query("UPDATE ai_work SET state='pending' WHERE task='commentary' AND attempts=0");
  try {
    await play(pool, 2, 4, 6);
    await queue();
    await Promise.all([processOne(worker(), 'highlights'), processOne(worker(), 'highlights')]);
    expect(calls).toBe(1);
    const next = worker();
    await processOne(next, 'highlights');
    expect(next.metrics.commentary.fallback).toEqual({ ordinary: 1 });
    await play(pool, 'W');
    await queue();
    await processOne(next, 'highlights');
    expect(next.metrics.commentary.fallback).toMatchObject({ paced: 1 });
    await pool.query('UPDATE ai_control SET next_highlight=now()');
    await play(pool, ...Array<'W'>(9).fill('W'), 6, 6);
    await queue();
    // A short chase ends on an ordinary single.
    await play(pool, 1);
    await queue();
    await processOne(next, 'highlights');
    expect(calls).toBe(2);
    expect(next.metrics.commentary.reserved).toBe(1);
    await pool.query('UPDATE ai_control SET next_highlight=now()');
    while (await processOne(next, 'highlights')) {}
    expect(next.metrics.commentary.fallback.budget).toBeGreaterThan(0);
    expect(calls).toBe(2);
    expect((await pool.query("SELECT 1 FROM ai_work WHERE state='pending'")).rowCount).toBe(0);
    expect((await pool.query('SELECT calls FROM ai_usage')).rows).toEqual([{ calls: 2 }]);
  } finally {
    await db.close();
  }
});

it('upgrades 006 without spending on history and rolls back work with the ball', async () => {
  const db = await testDatabase({ applyMigrations: false });
  try {
    const { pool } = db;
    await pool.query('CREATE TABLE migrations(name text primary key)');
    for (const name of [
      '001_core.sql',
      '002_delivery_outbox.sql',
      '003_predictions.sql',
      '004_settlement.sql',
      '005_prediction_receipts.sql',
      '006_chat.sql',
    ]) {
      await pool.query(
        await readFile(new URL('../server/migrations/' + name, import.meta.url), 'utf8'),
      );
      await pool.query('INSERT INTO migrations VALUES($1)', [name]);
    }
    await pool.query("INSERT INTO matches(id,snapshot) VALUES('demo',$1)", [newMatch()]);
    await play(pool, 4);
    await migrate(pool);
    await migrate(pool);
    await pool.query("ALTER TABLE matches ADD CHECK((snapshot->>'seq')::int<2)");
    await expect(play(pool, 0)).rejects.toThrow();
    expect((await pool.query('SELECT 1 FROM balls')).rowCount).toBe(1);
    expect((await pool.query('SELECT 1 FROM ai_work')).rowCount).toBe(0);
  } finally {
    await db.close();
  }
});
it('recovers expired claims, fences stale writes, ignores invented results and shares completion on reconnect', async () => {
  const db = await testDatabase(),
    { pool } = db;
  const app = await createApi(pool, randomUUID());
  try {
    await play(pool, 4, 4, 4);
    expect(await claim(pool)).toBeUndefined();
    await pool.query("UPDATE ai_work SET state='pending'");
    const [a, b] = await Promise.all([claim(pool), claim(pool)]);
    expect(a!.seq).not.toBe(b!.seq);
    await pool.query('UPDATE ai_work SET available_at=now() WHERE seq=$1', [a!.seq]);
    const recovered = await claim(pool);
    expect(recovered!.seq).toBe(a!.seq);
    expect(await finish(pool, a!, 'Four.', 'Fixture')).toBe(false);
    await finish(pool, b!, 'Four.', 'Fixture');
    await finish(pool, recovered!, 'Four!', 'Fixture');
    const ai = new Generation(pool, {
      source: 'Fixture',
      run: async () => ({ status: 200, text: 'Invented milestone!' }),
    });
    await processOne(ai);
    expect(await lines(pool, 'demo')).toHaveLength(2);
    expect(await lines(pool, 'other')).toEqual([]);
    for (let i = 0; i < 10; i++)
      expect((await app.inject('/api/matches/demo/insights')).json().lines).toHaveLength(2);
    expect(ai.counts.commentary).toBe(1);
    expect(ai.metrics.commentary).toMatchObject({
      reserved: 1,
      http200: 0,
      validated: 0,
      rejected: { unsupported_phrase: 1 },
      fallback: { unsupported_phrase: 1 },
    });
  } finally {
    await app.close();
    await db.close();
  }
});
it('does not spend twice when a reserved worker loses its lease before saving', async () => {
  const db = await testDatabase();
  const { pool } = db;
  let started!: () => void, resume!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const release = new Promise<void>((resolve) => {
    resume = resolve;
  });
  let calls = 0;
  const first = new Generation(pool, {
    source: 'Fixture',
    run: async () => {
      calls++;
      started();
      await release;
      return { status: 200, text: 'Four!' };
    },
  });
  const next = new Generation(pool, {
    source: 'Fixture',
    run: async () => {
      calls++;
      return { status: 200, text: 'Four runs!' };
    },
  });
  try {
    await play(pool, 4);
    await pool.query("UPDATE ai_work SET state='pending'");
    const pending = processOne(first);
    await entered;
    expect(pool.totalCount).toBe(pool.idleCount);
    await pool.query('UPDATE ai_work SET available_at=now()');
    await processOne(next);
    resume();
    await pending;
    expect(calls).toBe(1);
    expect((await pool.query('SELECT calls FROM ai_usage')).rows).toEqual([{ calls: 1 }]);
    expect((await pool.query('SELECT state,result,source FROM ai_work')).rows).toEqual([
      { state: 'fallback', result: null, source: 'Scorebook' },
    ]);
    expect(await processOne(next)).toBe(false);
  } finally {
    resume();
    await db.close();
  }
});
it('rolls back the reservation when the pending claim expired before admission', async () => {
  const db = await testDatabase();
  const { pool } = db;
  let calls = 0;
  try {
    await play(pool, 4);
    await pool.query("UPDATE ai_work SET state='pending'");
    const old = await claim(pool);
    await pool.query('UPDATE ai_work SET available_at=now()');
    const current = await claim(pool);
    const ai = new Generation(pool, {
      source: 'Fixture',
      run: async () => {
        calls++;
        return { status: 200, text: 'Four!' };
      },
    });
    const result = await ai.generate(
      'commentary',
      lineTask(old!.event),
      { httpStatus: null },
      false,
      old!,
    );
    expect(result.verdict).toBe('unavailable');
    expect(calls).toBe(0);
    expect((await pool.query('SELECT 1 FROM ai_usage')).rowCount).toBe(0);
    expect(await finish(pool, current!, undefined, 'Scorebook')).toBe(true);
  } finally {
    await db.close();
  }
});
it('keeps scoring through delayed inference, shutdown and provider outage and repairs the final line without hints', async () => {
  const db = await testDatabase(),
    { pool } = db;
  const app = await createApi(pool, randomUUID());
  let release!: () => void;
  const wait = new Promise<void>((r) => {
    release = r;
  });
  const ai = new Generation(pool, {
    source: 'Fixture',
    run: async () => {
      await wait;
      return { status: 200, text: 'Four!' };
    },
  });
  let stop: (() => Promise<void>) | undefined;
  try {
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    const stream = await fetch(url + '/api/matches/demo/insights/live');
    const reader = stream.body!.getReader();
    await play(pool, 4);
    await pool.query("UPDATE ai_work SET state='pending'");
    stop = startWriter(ai);
    await until(() => ai.counts.commentary === 1, 'start');
    await play(pool, 6);
    const closing = stop();
    release();
    await closing;
    let raw = '';
    for (let n = 0; n < 4 && !raw.includes('Four!'); n++)
      raw += new TextDecoder().decode((await reader.read()).value);
    expect(raw).toContain('Four!');
    await reader.cancel();
    await pool.query("UPDATE ai_work SET state='pending' WHERE seq=2");
    const restart = new Generation(pool, { source: 'Fixture', run: async () => ({ status: 503 }) });
    await processOne(restart);
    await play(pool, 1);
    expect((await pool.query('SELECT 1 FROM balls')).rowCount).toBe(3);
    expect(await lines(pool, 'demo')).toHaveLength(1);
  } finally {
    release();
    await stop?.();
    await app.close();
    await db.close();
  }
});
