import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Pool, PoolClient } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApi } from '../server/api.ts';
import { migrate, transaction } from '../server/database.ts';
import { deliver, newMatch } from '../server/engine.ts';
import { advance, snapshots } from '../server/matches.ts';
import { predictionInput } from '../server/predictions.ts';
import type { Match, Outcome } from '../shared/cricket.ts';
import { testDatabase } from './db.ts';
import { rig } from './load/harness.ts';

const path = '/api/matches/demo/predictions';
const opener = { innings: 1, over: 1, bucket: '6-10' };
const buckets = ['0-5', '6-10', '11+'];
const dots = (count: number) => Array<0>(count).fill(0);

it('requires exactly three typed fields within T20 limits', () => {
  for (const bucket of buckets)
    expect(predictionInput.parse({ ...opener, bucket }).bucket).toBe(bucket);
  for (const bad of [
    null,
    [],
    {},
    { ...opener, over: 1.5 },
    { ...opener, innings: '2' },
    { ...opener, bucket: '11+ ' },
    { ...opener, round: 1 },
  ])
    expect(predictionInput.safeParse(bad).success).toBe(false);
});

// Use the scoring engine and the same write order as advance(), with fixed outcomes.
async function write(client: PoolClient, ...outcomes: Outcome[]) {
  let match: Match = (await client.query("SELECT snapshot FROM matches WHERE id='demo' FOR UPDATE"))
    .rows[0].snapshot;
  for (const outcome of outcomes) {
    const next = deliver(match, outcome, new Date().toISOString());
    match = next.match;
    await client.query("INSERT INTO balls VALUES ('demo',$1,$2)", [match.seq, next.ball]);
    await client.query("UPDATE matches SET snapshot=$1 WHERE id='demo'", [match]);
  }
}

it('upgrades a Day 2 mid-over score with an opening wide, preserving history and outbox', async () => {
  const db = await testDatabase({ applyMigrations: false });
  const { pool } = db;
  try {
    await pool.query('CREATE TABLE migrations(name text PRIMARY KEY)');
    for (const name of ['001_core.sql', '002_delivery_outbox.sql']) {
      await pool.query(
        await readFile(new URL('../server/migrations/' + name, import.meta.url), 'utf8'),
      );
      await pool.query('INSERT INTO migrations VALUES ($1)', [name]);
    }
    // Ten complete two-innings rounds, then over two begins on a wide.
    let match = newMatch();
    const events = [...dots(2406), 'Wd' as const].map((outcome) => {
      const next = deliver(match, outcome, new Date().toISOString());
      match = next.match;
      return next.ball;
    });
    await pool.query("INSERT INTO matches(id,snapshot) VALUES ('demo',$1)", [match]);
    await pool.query(
      "INSERT INTO balls SELECT 'demo', (event->>'seq')::bigint, event FROM jsonb_array_elements($1) event",
      [JSON.stringify(events)],
    );
    const before = await snapshots(pool);
    await migrate(pool);
    await migrate(pool);
    expect(await snapshots(pool)).toEqual(before);
    expect(
      (await pool.query('SELECT 1 FROM balls JOIN delivery_outbox USING(match_id,seq)')).rowCount,
    ).toBe(2407);
    expect(
      (await pool.query('SELECT round_no, status, over_no FROM prediction_windows')).rows,
    ).toEqual([{ round_no: 11, status: 'open', over_no: 3 }]);
    await pool.query(
      "INSERT INTO matches(id,snapshot) SELECT 'import',snapshot FROM matches WHERE id='demo'",
    );
    expect(
      (await pool.query("SELECT 1 FROM prediction_windows WHERE match_id='import'")).rowCount,
    ).toBe(0);
    await expect(
      pool.query("UPDATE matches SET snapshot=jsonb_set(snapshot,'{seq}','99') WHERE id='demo'"),
    ).rejects.toThrow(/inconsistent delivery/);
  } finally {
    await db.close();
  }
});

describe('authenticated prediction windows', () => {
  let db: Awaited<ReturnType<typeof testDatabase>>;
  let pool: Pool;
  let app: Awaited<ReturnType<typeof createApi>>;
  let fans: string[];
  beforeEach(async () => {
    db = await testDatabase();
    pool = db.pool;
    app = await createApi(pool, randomBytes(40).toString('hex'));
    const accounts = await pool.query(`INSERT INTO users(email,name,password_hash)
      SELECT n || '@example.test','Fan','disabled' FROM generate_series(1,4) n RETURNING id`);
    fans = accounts.rows.map((user) => app.jwt.sign({ sub: user.id }));
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  const post = (payload: object = opener, fan = 0, round?: string) =>
    app.inject({
      method: 'POST',
      url: path,
      payload,
      headers: {
        authorization: 'Bearer ' + fans[fan],
        ...(round === undefined ? {} : { 'x-prediction-round': round }),
      },
    });
  const play = (...outcomes: Outcome[]) =>
    transaction(pool, (client) => write(client, ...outcomes));
  const count = async () => (await pool.query('SELECT 1 FROM predictions')).rowCount;
  const windows = async () =>
    (
      await pool.query(
        'SELECT round_no,innings,over_no,status,closed_seq::int FROM prediction_windows ORDER BY 1,2,3',
      )
    ).rows;

  it('rejects unauthenticated, invalid, forged, stale and unavailable requests without writes', async () => {
    for (const authorization of [undefined, 'Bearer invalid']) {
      expect(
        (
          await app.inject({
            method: 'POST',
            url: path,
            headers: authorization ? { authorization } : {},
            payload: opener,
          })
        ).statusCode,
      ).toBe(401);
    }
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/matches/missing/predictions',
          payload: opener,
          headers: { authorization: 'Bearer ' + fans[0] },
        })
      ).statusCode,
    ).toBe(404);
    for (const payload of [
      {},
      { innings: 1, over: 1 },
      { innings: 1, bucket: '6-10' },
      { over: 1, bucket: '6-10' },
      ...[
        { over: 0 },
        { over: -1 },
        { over: 21 },
        { over: '1' },
        { innings: 0 },
        { innings: 3 },
        { bucket: '0-6' },
        { bucket: 11 },
        { role: 'admin' },
        { userId: 'another' },
        { points: 10 },
        { submittedAt: 'today' },
        { round: 2 },
      ].map((extra) => ({ ...opener, ...extra })),
    ]) {
      expect((await post(payload)).statusCode).toBe(400);
    }
    for (const invalid of ['0', '1.2', '-1', '2147483648', '1,2'])
      expect((await post(opener, 0, invalid)).statusCode).toBe(400);
    expect((await post(opener, 0, '2')).json().code).toBe('STALE_ROUND');
    for (const target of [{ over: 2 }, { over: 20 }, { innings: 2 }])
      expect((await post({ ...opener, ...target })).json().code).toBe('WINDOW_CLOSED');
    expect(await count()).toBe(0);
  });

  it('accepts exactly one pick per fan, exposes only their receipt and preserves it after closure', async () => {
    for (const [fan, bucket] of buckets.entries()) {
      const res = await post({ ...opener, bucket }, fan, '1');
      expect(res.statusCode).toBe(201);
      expect(res.json()).toEqual({
        prediction: {
          ...opener,
          bucket,
          matchId: 'demo',
          round: 1,
          submittedAt: expect.any(String),
        },
      });
      const retry = await post(opener, fan);
      expect(retry.statusCode).toBe(409);
      expect(retry.json()).toMatchObject({ code: 'DUPLICATE_PREDICTION', ...res.json() });
    }
    await play(1);
    expect((await post()).json().prediction.bucket).toBe('0-5');
    expect((await post(opener, 3)).json().code).toBe('WINDOW_CLOSED');
    expect((await post({ ...opener, over: 2 })).statusCode).toBe(201);
    expect(await count()).toBe(4);
  });

  it.each(['Wd', 'Nb'] as const)(
    'locks on opening %s, stays locked through extras and keeps the next offer through ball six',
    async (extra) => {
      await play(extra, 'Nb', 'Wd');
      expect((await post()).json().code).toBe('WINDOW_CLOSED');
      expect((await windows())[0]).toMatchObject({ status: 'locked', closed_seq: 1 });
      const second = { ...opener, over: 2 };
      expect((await post(second)).statusCode).toBe(201);
      await play(...dots(6));
      expect((await post(second, 1)).statusCode).toBe(201);
      expect((await post({ ...opener, over: 3 })).statusCode).toBe(409);
      await play(extra);
      expect((await post(second, 2)).statusCode).toBe(409);
      expect((await windows())[1]).toMatchObject({ status: 'locked', closed_seq: 10 });
    },
  );

  it('offers over 20 until it starts, then waits for innings completion to offer the chase', async () => {
    await play(...dots(114));
    expect((await post({ ...opener, over: 20 })).statusCode).toBe(201);
    await play(0);
    expect((await windows()).some((w) => w.status === 'open')).toBe(false);
    expect((await post({ ...opener, innings: 2 })).statusCode).toBe(409);
    await play(...dots(5));
    expect((await post({ ...opener, innings: 2 })).statusCode).toBe(201);
    // A one-run target can be reached on the very first (illegal) delivery.
    await play('Wd');
    expect((await windows()).slice(-2)).toEqual([
      { round_no: 1, innings: 2, over_no: 1, status: 'locked', closed_seq: 121 },
      { round_no: 2, innings: 1, over_no: 1, status: 'open', closed_seq: null },
    ]);
  });

  it('voids unplayed overs on all-out and a successful chase, isolating both innings and rounds', async () => {
    expect((await post()).statusCode).toBe(201);
    await play(1, ...Array<'W'>(9).fill('W'));
    expect((await post({ ...opener, over: 3 })).statusCode).toBe(201);
    await play('W');
    expect((await post({ ...opener, innings: 2 })).statusCode).toBe(201);
    await play(0);
    expect((await post({ ...opener, innings: 2, over: 2 })).statusCode).toBe(201);
    await play(2);
    expect((await post(opener, 0, '1')).json().code).toBe('STALE_ROUND');
    expect((await post(opener, 0, '2')).json().prediction.round).toBe(2);
    await play('Wd');
    expect((await post(opener, 1)).statusCode).toBe(409);
    expect((await windows()).filter((w) => w.status === 'void')).toEqual([
      { round_no: 1, innings: 1, over_no: 3, status: 'void', closed_seq: 11 },
      { round_no: 1, innings: 2, over_no: 2, status: 'void', closed_seq: 13 },
    ]);
    expect(await count()).toBe(5);
  });

  it('holds concurrent shared admissions ahead of a real simulator close, including duplicates', async () => {
    const barrier = await pool.connect();
    try {
      await barrier.query('BEGIN');
      // Block inserts only. Three requests must simultaneously hold FOR SHARE.
      await barrier.query('LOCK TABLE predictions IN SHARE MODE');
      const results = Promise.all([post(), post({ ...opener, bucket: '11+' }), post(opener, 1)]);
      await vi.waitFor(
        async () => {
          expect(
            (
              await pool.query(`SELECT 1 FROM pg_locks WHERE relation='predictions'::regclass
          AND mode='RowExclusiveLock' AND NOT granted`)
            ).rowCount,
          ).toBe(3);
        },
        { timeout: 3000 },
      );
      const tick = advance(pool);
      await vi.waitFor(
        async () => {
          expect(
            (
              await pool.query(`SELECT 1 FROM pg_locks WHERE relation='prediction_windows'::regclass
          AND mode='RowExclusiveLock' AND cardinality(pg_blocking_pids(pid))>0`)
            ).rowCount,
          ).toBe(1);
        },
        { timeout: 3000 },
      );
      expect(await count()).toBe(0);
      expect((await snapshots(pool))[0]?.seq).toBe(0);
      await barrier.query('COMMIT');
      const responses = await results;
      expect(responses.map((r) => r.statusCode).sort()).toEqual([201, 201, 409]);
      expect((await tick)?.seq).toBe(1);
      expect((await post(opener, 2)).json().code).toBe('WINDOW_CLOSED');
      expect(await count()).toBe(2);
    } finally {
      await barrier.query('ROLLBACK');
      barrier.release();
    }
  }, 10000);

  it.each(['COMMIT', 'ROLLBACK'])(
    'waits behind the first delivery and rechecks after %s',
    async (end) => {
      const writer = await pool.connect();
      try {
        await writer.query('BEGIN');
        await write(writer, 'Wd');
        const {
          rows: [{ pid }],
        } = await writer.query('SELECT pg_backend_pid() AS pid');
        const waiting = post().then((r) => r);
        await vi.waitFor(
          async () => {
            expect(
              (
                await pool.query(
                  `SELECT 1 FROM pg_stat_activity
          WHERE $1 = ANY(pg_blocking_pids(pid))`,
                  [pid],
                )
              ).rowCount,
            ).toBeGreaterThan(0);
          },
          { timeout: 3000 },
        );
        expect(await count()).toBe(0);
        expect((await windows())[0].status).toBe('open');
        await writer.query(end);
        const committed = end === 'COMMIT';
        const response = await waiting;
        expect(response.statusCode).toBe(committed ? 409 : 201);
        if (committed) expect(response.json().code).toBe('WINDOW_CLOSED');
        expect(await count()).toBe(committed ? 0 : 1);
        expect((await windows())[0].status).toBe(committed ? 'locked' : 'open');
        expect((await snapshots(pool))[0]?.seq).toBe(committed ? 1 : 0);
        for (const table of ['balls', 'delivery_outbox'])
          expect((await pool.query('SELECT 1 FROM ' + table)).rowCount).toBe(committed ? 1 : 0);
      } finally {
        await writer.query('ROLLBACK');
        writer.release();
      }
    },
  );

  it('does not acknowledge an insert that fails at commit and permits a clean retry', async () => {
    await pool.query(`CREATE FUNCTION reject_pick() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'forced prediction rollback'; END; $$;
      CREATE CONSTRAINT TRIGGER fail_pick AFTER INSERT ON predictions
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_pick()`);
    const failed = await post();
    expect(failed.statusCode).toBe(500);
    expect(failed.json()).toEqual({ error: 'Could not complete your request.' });
    expect(await count()).toBe(0);
    await pool.query('DROP TRIGGER fail_pick ON predictions');
    expect((await post()).statusCode).toBe(201);
  });

  it('enforces window identity, valid buckets, references and uniqueness in SQL', async () => {
    expect((await post()).statusCode).toBe(201);
    for (const [sql, code] of [
      ['INSERT INTO predictions SELECT * FROM predictions', '23505'],
      ["UPDATE predictions SET bucket='0-6'", '23514'],
      ['UPDATE predictions SET user_id=gen_random_uuid()', '23503'],
      ['UPDATE predictions SET over_no=2', '23503'],
      ["INSERT INTO prediction_windows VALUES ('demo',1,1,2)", '23505'],
      ["INSERT INTO prediction_windows VALUES ('demo',1,1,21)", '23514'],
    ] as const)
      await expect(pool.query(sql)).rejects.toMatchObject({ code });
    expect(await count()).toBe(1);
  });
});

it('keeps one durable winner across two Node processes, a burst and open/closed restarts', async () => {
  const system = await rig('capacity');
  const { db, servers, start, address } = system;
  const request = async (i: number, url: string, body: object, token?: string) => {
    const response = await fetch(address(i).replace('ws:', 'http:') + url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: 'Bearer ' + token } : {}),
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    const tokens: string[] = [];
    for (let i = 0; i < 20; i++) {
      const res = await request(i, '/api/auth/signup', {
        email: i + '@example.test',
        name: 'Fan',
        password: randomBytes(18).toString('hex'),
      });
      expect(res.status).toBe(201);
      tokens.push(res.body.token);
    }
    const send = (i: number, fan: number) =>
      request(i, path, { ...opener, bucket: buckets[i % 3] }, tokens[fan]);
    const begin = performance.now();
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) => send(i, i < 20 ? i : 0)),
    );
    const elapsed = performance.now() - begin;
    const accepted = results.filter((r) => r.status === 201);
    const duplicates = results.filter(
      (r) => r.status === 409 && r.body.code === 'DUPLICATE_PREDICTION',
    );
    expect(accepted).toHaveLength(20);
    expect(duplicates).toHaveLength(10);
    const competing = [results[0]!, ...results.slice(20)];
    const winner = competing.find((r) => r.status === 201)!.body.prediction;
    for (const result of competing) expect(result.body.prediction).toEqual(winner);
    const stored = await db.pool.query('SELECT user_id FROM predictions');
    expect(stored.rowCount).toBe(20);
    expect(new Set(stored.rows.map((r) => r.user_id)).size).toBe(20);
    console.log(
      `Two-process HTTP burst: 30 requests, ${accepted.length} accepted, ${duplicates.length} conflicts, ${stored.rowCount} rows in ${elapsed.toFixed(2)} ms (responses only)`,
    );
    await servers[0]!.stop();
    await migrate(db.pool);
    await start(0);
    expect((await send(0, 0)).body.prediction).toEqual(winner);
    expect(
      (await db.pool.query("SELECT over_no FROM prediction_windows WHERE status='open'")).rows,
    ).toEqual([{ over_no: 1 }]);
    await system.add(2);
    const ball = await system.tick();
    await system.caughtUp(ball.seq);
    for (const fan of system.fans)
      expect(fan.receipts[0]?.event).toEqual({ ...ball, matchId: 'demo' });
    await servers[1]!.stop();
    await migrate(db.pool);
    await start(1);
    expect((await send(1, 0)).body.prediction).toEqual(winner);
    expect(
      (await db.pool.query("SELECT over_no FROM prediction_windows WHERE status='open'")).rows,
    ).toEqual([{ over_no: 2 }]);
    expect((await request(1, path, { ...opener, over: 2 }, tokens[0])).status).toBe(201);
  } finally {
    await system.close();
  }
}, 30000);
