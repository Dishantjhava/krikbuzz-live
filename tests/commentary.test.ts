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
  } finally {
    await app.close();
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
