import { it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { testDatabase } from './db.ts';
import { play, dots } from './overs.ts';
import { createApi } from '../server/api.ts';
import { claim, processOne } from '../server/commentary.ts';
import { Generation, workersAI } from '../server/generation.ts';
import { frozen, summaryTask, recapReader } from '../server/recaps.ts';
const wickets = Array<'W'>(10).fill('W');
it('keeps three verified highlights after cancellation and discards a late recap', async () => {
  const db = await testDatabase();
  const { pool } = db;
  let aborted = 0;
  let complete!: () => void;
  try {
    await play(pool, 4, ...wickets);
    await pool.query("UPDATE ai_work SET state='pending' WHERE task='summary'");
    const original = (await recapReader(pool)())[0]!;
    const ai = new Generation(
      pool,
      {
        source: 'Fixture',
        run: async (_, __, signal, ___, ids) => {
          signal.addEventListener('abort', () => aborted++);
          await new Promise<void>((resolve) => {
            complete = resolve;
          });
          return { status: 200, text: JSON.stringify({ ids: ids!.slice(-3), style: 'short' }) };
        },
      },
      2,
      50,
    );
    await processOne(ai);
    complete();
    await play(pool, 6, 0);
    expect(aborted).toBe(1);
    expect(ai.counts.summary).toBe(1);
    expect(ai.metrics.summary).toMatchObject({
      reserved: 1,
      validated: 0,
      unavailable: { deadline: 1 },
      fallback: { deadline: 1 },
    });
    expect((await recapReader(pool)()).find((c) => c.through === 11)).toMatchObject({
      source: 'Scorebook',
      story: original.story,
    });
    expect(original.story.moments).toHaveLength(3);
    expect(await processOne(ai)).toBe(false);
  } finally {
    await db.close();
  }
});
it.each(['valid', 'duplicate', 'foreign', 'bad_request', 'outage'] as const)(
  'settles one frozen summary once through the Workers AI adapter (%s)',
  async (mode) => {
    const db = await testDatabase();
    try {
      await play(db.pool, 4, ...wickets);
      const book = (await frozen(db.pool, 'demo', 11))!;
      const spec = summaryTask(book);
      const ids = ['score', 'wickets', 'legal'].map((code) => '1-1-11-' + code);
      if (mode === 'duplicate') ids[2] = ids[0]!;
      if (mode === 'foreign') ids[2] = '1-2-12-legal';
      let attempts = 0;
      const provider = workersAI(
        { CLOUDFLARE_ACCOUNT_ID: '0'.repeat(32), CLOUDFLARE_API_TOKEN: 'synthetic' },
        async () => {
          attempts++;
          if (mode === 'outage') return new Response(null, { status: 503 });
          if (mode === 'bad_request')
            return Response.json({ success: false, errors: [{ code: 8007 }] }, { status: 400 });
          const content = JSON.stringify({ ids, style: 'short' });
          return Response.json({
            success: true,
            result: { choices: [{ message: { role: 'assistant', content } }] },
          });
        },
      );
      const ai = new Generation(db.pool, provider);
      await db.pool.query("UPDATE ai_work SET state='pending' WHERE task='summary'");
      expect(await processOne(ai)).toBe(true);
      expect(await processOne(ai)).toBe(false);
      expect(attempts).toBe(1);
      const card = (await recapReader(db.pool)())[0]!;
      const metrics = ai.metrics.summary;
      expect(metrics.reserved).toBe(1);
      if (mode === 'valid') {
        expect(metrics).toMatchObject({
          validated: 1,
          fallback: {},
          rejected: {},
          unavailable: {},
        });
        expect(card.source).toBe('Workers AI');
        expect(card.story.moments.map((m) => [m.id, m.value])).toEqual([
          [ids[0], 4],
          [ids[1], 10],
          [ids[2], 11],
        ]);
      } else {
        const invalid = mode === 'duplicate' || mode === 'foreign';
        const reason = invalid ? 'content_rejected' : 'http_error';
        expect(metrics.validated).toBe(0);
        expect(invalid ? metrics.rejected : metrics.unavailable).toEqual({ [reason]: 1 });
        expect(metrics.fallback).toEqual({ [reason]: 1 });
        expect(card.source).toBe('Scorebook');
        expect(card.story).toEqual(spec.fallback);
      }
    } finally {
      await db.close();
    }
  },
);

it('freezes at 120 legal balls and ten wickets before rollover, preserves ties and ignores duplicate writes', async () => {
  const db = await testDatabase(),
    { pool } = db;
  try {
    const read = recapReader(pool);
    await play(pool, ...dots(119));
    expect(await read()).toHaveLength(0);
    await play(pool, 0);
    expect((await read())[0]?.through).toBe(120);
    await play(pool, ...wickets);
    await pool.query('UPDATE matches SET snapshot=snapshot');
    expect((await read())[0]?.result).toBe('Tied');
    await play(pool, 1);
    expect((await frozen(pool, 'demo', 130))!.round).toBe(1);
    expect((await pool.query("SELECT 1 FROM ai_work WHERE task='summary'")).rowCount).toBe(2);
  } finally {
    await db.close();
  }
});

it('links all tied highest completed overs including extras and excludes a higher partial finish', async () => {
  const db = await testDatabase();
  try {
    await play(
      db.pool,
      'Wd',
      4,
      ...dots(5),
      'B',
      4,
      ...dots(4),
      ...dots(6),
      ...Array<'W'>(6).fill('W'),
      6,
      ...Array<'W'>(4).fill('W'),
    );
    const book = (await frozen(db.pool, 'demo', 30))!;
    const spec = summaryTask(book);
    const ids = ['over', 'close', 'extra'].map((code) => '1-1-30-' + code);
    const result = spec.validate(JSON.stringify({ ids, style: 'full' }))!;
    expect(result.moments[0]).toMatchObject({ value: 5, focus: { over: 1, range: [1, 2] } });
    expect(result.text).toContain('5 runs each');
    expect(result.text).toContain('including the partial over');
    expect(result.moments[2]).toMatchObject({ value: 2, focus: { seq: 1 } });
    expect(
      spec.validate('{"style":"bad","style":"full","ids":' + JSON.stringify(ids) + '}'),
    ).toBeUndefined();
  } finally {
    await db.close();
  }
});
it.each(['Wd', 'Nb'] as const)(
  'keeps all three links verifiable after a one-delivery chase won on %s',
  async (extra) => {
    const db = await testDatabase(),
      { pool } = db;
    const api = await createApi(pool, randomUUID());
    try {
      await play(pool, ...wickets, extra, 6);
      const book = (await frozen(pool, 'demo', 11))!,
        task = summaryTask(book);
      expect(book.balls).toHaveLength(1);
      const moments = task.fallback.moments,
        ids = moments.map((m) => m.id);
      expect(new Set(ids).size).toBe(3);
      expect(task.fallback.text).toContain(extra === 'Wd' ? 'wide' : 'no-ball');
      for (const moment of moments) {
        const res = await api.inject('/api/matches/demo/recaps?through=11');
        expect(
          res.json().balls.find((b: { seq: number }) => b.seq === moment.focus.seq),
        ).toMatchObject({ over: moment.focus.over, outcome: extra });
      }
      for (const bad of [
        [ids[0], ids[0], ids[2]],
        ['unknown', ids[1], ids[2]],
        summaryTask((await frozen(pool, 'demo', 10))!).fallback.moments.map((m) => m.id),
      ])
        expect(task.validate(JSON.stringify({ ids: bad, style: 'full' }))).toBeUndefined();
      expect(
        task.validate(JSON.stringify({ ids, style: 'full', extra: 'caught' })),
      ).toBeUndefined();
    } finally {
      await api.close();
      await db.close();
    }
  },
);
it('recovers a lease into a new round, persists only one selection and falls back on provider failure', async () => {
  const db = await testDatabase(),
    { pool } = db;
  try {
    await play(pool, 4, ...wickets);
    await pool.query("UPDATE ai_work SET state='pending' WHERE task='summary'");
    const owner = await claim(pool);
    expect(owner!.task).toBe('summary');
    await pool.query("UPDATE ai_work SET available_at=now() WHERE task='summary'");
    const ids = summaryTask((await frozen(pool, 'demo', 11))!)
      .fallback.moments.map((m) => m.id)
      .reverse();
    const ai = new Generation(pool, {
      source: 'Fixture',
      run: async () => {
        await play(pool, 6, 1);
        return { status: 200, text: JSON.stringify({ ids, style: 'short' }) };
      },
    });
    await processOne(ai);
    expect(await processOne(ai)).toBe(false);
    const read = recapReader(pool);
    expect((await read())[1]?.story.moments.map((m) => m.id)).toEqual(ids);
    expect((await read())[1]?.source).toBe('Fixture');
    await pool.query("UPDATE ai_work SET state='pending' WHERE task='summary' AND seq=12");
    await processOne(
      new Generation(pool, { source: 'Fixture', run: async () => ({ status: 503 }) }),
    );
    expect((await read())[0]?.source).toBe('Scorebook');
    expect((await read())[0]?.story.moments).toHaveLength(3);
  } finally {
    await db.close();
  }
});
