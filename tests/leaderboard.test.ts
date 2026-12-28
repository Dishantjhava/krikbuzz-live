import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { expect, it } from 'vitest';
import { newer, type Board } from '../shared/standings.ts';
import { createApi } from '../server/api.ts';
import { settleNext } from '../server/settlement.ts';
import { testDatabase } from './db.ts';
import { dots, picks, play } from './overs.ts';
import { rig, until } from './load/harness.ts';

const path = '/api/matches/demo/leaderboard';
it('orders revisions by round first and rejects old and duplicate snapshots', () => {
  const current = { round: 2, version: 3 };
  expect(newer({ round: 1, version: 40 }, current)).toBe(false);
  expect(newer({ round: 2, version: 2 }, current)).toBe(false);
  expect(newer(current, current)).toBe(false);
  expect(newer({ round: 3, version: 0 }, current)).toBe(true);
});

it('handles empty, bounded, public and authenticated pages with stable competition ranks', async () => {
  const db = await testDatabase();
  const app = await createApi(db.pool, randomBytes(48).toString('hex'));
  const get = async (url = path) => (await app.inject(url)).json();
  try {
    expect(await get()).toEqual({
      matchId: 'demo',
      round: 1,
      version: 0,
      entries: [],
      me: null,
      more: false,
    });
    expect((await app.inject(path.replace('demo', 'other'))).statusCode).toBe(404);
    for (const query of ['?limit=51', '?offset=-1', '?limit=0', '?userId=abc'])
      expect((await app.inject(path + query)).statusCode).toBe(400);
    expect(
      (await app.inject({ url: path, headers: { authorization: 'Bearer invalid' } })).statusCode,
    ).toBe(401);
    await picks(db.pool, 4);
    await play(db.pool, ...dots(6));
    expect((await get()).entries).toEqual([]);
    await settleNext(db.pool);
    const board: Board = await get();
    expect(board.entries.map((r) => r.rank)).toEqual([1, 1, 3, 4]);
    expect(board.entries.map((r) => r.points)).toEqual([10, 10, 3, 0]);
    expect(board.entries[0]).toEqual({
      rank: 1,
      points: 10,
      correct: 1,
      predictions: 1,
      name: expect.any(String),
    });
    expect((await get(path + '?limit=2')).more).toBe(true);
    expect([
      ...(await get(path + '?limit=1')).entries,
      ...(await get(path + '?offset=1')).entries,
    ]).toEqual(board.entries);
    const {
      rows: [account],
    } = await db.pool.query("SELECT id FROM users WHERE name='Fan 3'");
    const token = app.jwt.sign({ sub: account.id });
    const personal = await app.inject({
      url: path + '?limit=1',
      headers: { authorization: 'Bearer ' + token },
    });
    expect(personal.json().me).toEqual(board.entries[3]);
    expect(personal.body).not.toMatch(/@|user_id|password|token|email/);
    expect(personal.body).not.toContain(account.id);
    expect(await settleNext(db.pool)).toBe(false);
    expect(await get()).toEqual(board);
    await play(db.pool, ...Array<'W'>(10).fill('W'));
    await picks(db.pool, 4);
    await play(db.pool, 'Wd');
    while (await settleNext(db.pool)) {}
    expect((await get()).entries.map((r: any) => r.points)).toEqual([20, 20, 6, 0]);
    await play(db.pool, 0);
    expect(await get()).toMatchObject({ round: 2, version: 0, entries: [] });
    expect((await db.pool.query('SELECT 1 FROM prediction_awards')).rowCount).toBe(8);
  } finally {
    await app.close();
    await db.close();
  }
});

it('hides partially settled pages from the ranking', async () => {
  const db = await testDatabase();
  const app = await createApi(db.pool, randomBytes(48).toString('hex'));
  try {
    await picks(db.pool, 257);
    await play(db.pool, ...dots(6));
    await settleNext(db.pool);
    expect((await app.inject(path)).json().entries).toEqual([]);
    await settleNext(db.pool);
    expect((await app.inject(path)).json().entries).toHaveLength(10);
  } finally {
    await app.close();
    await db.close();
  }
});

it('mixes real HTTP picks and streaming across two processes with retry, restart and replay', async () => {
  const sys = await rig('capacity');
  const sockets: WebSocket[] = [];
  const http = async (i: number, route: string, body?: object, token?: string) => {
    const res = await fetch(sys.address(i).replace('ws:', 'http:') + route, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: 'Bearer ' + token } : {}),
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };
  async function watch(i: number, protocol?: string, since = 0) {
    const ws = new WebSocket(sys.address(i) + '/ws?matchId=demo&since=' + since, protocol);
    sockets.push(ws);
    const frames: any[] = [];
    ws.on('message', (raw) => frames.push(JSON.parse(raw.toString())));
    await once(ws, 'open');
    return { ws, frames, board: () => frames.filter((f) => f.type === 'leaderboard').at(-1) };
  }
  try {
    const a = await watch(0, 'krikbuzz.v2'),
      b = await watch(1, 'krikbuzz.v2');
    const plain = await watch(0),
      v1 = await watch(1, 'krikbuzz.v1');
    await until(
      () => a.board()?.version === 0 && b.board()?.version === 0,
      'Missing initial standings',
    );
    const tokens: string[] = [];
    for (let i = 0; i < 4; i++) {
      const signup = await http(i, '/api/auth/signup', {
        name: 'Fan ' + i,
        email: i + '@example.test',
        password: randomBytes(20).toString('hex'),
      });
      expect(signup.status).toBe(201);
      tokens.push(signup.data.token);
    }
    const submit = (i: number, bucket: string) =>
      http(i, '/api/matches/demo/predictions', { innings: 1, over: 1, bucket }, tokens[i]);
    const begin = performance.now();
    const responses = await Promise.all(['0-5', '6-10', '11+'].map((p, i) => submit(i, p)));
    expect(responses.map((r) => r.status)).toEqual([201, 201, 201]);
    expect((await submit(0, '11+')).data.code).toBe('DUPLICATE_PREDICTION');
    await play(sys.db.pool, 'Wd');
    expect((await submit(3, '0-5')).data.code).toBe('WINDOW_CLOSED');
    await play(sys.db.pool, 4, 1, ...dots(4));
    await until(
      () =>
        [a, b].every((s) => s.board()?.version === 1) &&
        [a, b, v1, plain].every((s) => s.frames.some((f) => f.type === 'ball' && f.seq === 7)) &&
        v1.frames.filter((f) => f.type !== 'ball').at(-1)?.type === 'synced',
      'Missing ball or standings',
    );
    const elapsed = performance.now() - begin;
    const board = (await http(0, path)).data;
    expect(board.entries.map((r: any) => r.points)).toEqual([10, 3, 3]);
    expect(board.entries.map((r: any) => r.rank)).toEqual([1, 2, 2]);
    expect((await http(1, path)).data).toEqual(board);
    for (const s of [a, b]) {
      expect(s.board()).toEqual({ type: 'leaderboard', ...board });
      expect(s.frames.filter((f) => f.type === 'leaderboard')).toHaveLength(2);
      expect(s.board()).not.toHaveProperty('seq');
    }
    for (const s of [a, b, plain, v1])
      expect(s.frames.filter((f) => f.type === 'ball').map((f) => f.seq)).toEqual([
        1, 2, 3, 4, 5, 6, 7,
      ]);
    expect(plain.frames.every((f) => f.type === 'ball')).toBe(true);
    // Reconciliation can observe the six-ball transaction before its first Redis
    // hint. Every repair must bracket real progress at the exact score cursor.
    expect(v1.frames[0]).toEqual({ type: 'synced', matchId: 'demo', seq: 0 });
    let cursor = 0;
    let catchingUpFrom: number | undefined;
    for (const frame of v1.frames.slice(1)) {
      if (frame.type === 'ball') {
        expect(frame.seq).toBe(++cursor);
      } else if (catchingUpFrom === undefined) {
        expect(frame).toEqual({ type: 'catchingUp', matchId: 'demo', seq: cursor });
        catchingUpFrom = cursor;
      } else {
        expect(frame).toEqual({ type: 'synced', matchId: 'demo', seq: cursor });
        expect(cursor).toBeGreaterThan(catchingUpFrom);
        catchingUpFrom = undefined;
      }
    }
    expect(catchingUpFrom).toBeUndefined();
    expect(cursor).toBe(7);
    // Force replay as well, so this contract is tested even on a fast machine.
    const replay = await watch(1, 'krikbuzz.v1');
    await until(() => replay.frames.at(-1)?.type === 'synced', 'Missing v1 replay marker');
    expect(replay.frames).toEqual([
      { type: 'catchingUp', matchId: 'demo', seq: 0 },
      ...plain.frames,
      { type: 'synced', matchId: 'demo', seq: 7 },
    ]);
    replay.ws.close();
    await once(replay.ws, 'close');
    expect(await settleNext(sys.db.pool)).toBe(false);
    expect((await http(1, path)).data).toEqual(board);
    console.log(
      'Mixed local HTTP burst through both live boards and four socket streams (ms)',
      elapsed.toFixed(2),
    );
    a.ws.close();
    await once(a.ws, 'close');
    await play(sys.db.pool, 1);
    const resume = await watch(1, 'krikbuzz.v2', 7);
    await until(
      () =>
        resume.board()?.version === 1 &&
        resume.frames.some((f) => f.type === 'ball' && f.seq === 8),
      'Recovery failed',
    );
    await sys.servers[0]!.stop();
    await sys.start(0);
    expect((await http(0, path)).data).toEqual(board);
    expect((await http(0, '/api/matches')).data.matches[0].seq).toBe(8);
    expect(
      (
        await sys.db.pool.query(
          'SELECT 1 FROM predictions JOIN prediction_awards USING(match_id,round_no,innings,over_no,user_id)',
        )
      ).rowCount,
    ).toBe(3);
    const restarted = await watch(0, 'krikbuzz.v2', 8);
    await until(() => restarted.board()?.version === 1, 'Restart did not restore standings');
    // Disable publication for one over. The board probe must still discover completion.
    await sys.db.pool.query(
      `ALTER TABLE delivery_outbox ALTER COLUMN available_at SET DEFAULT 'infinity'`,
    );
    await play(sys.db.pool, ...dots(5));
    await until(
      () => restarted.board()?.version === 2 && resume.board()?.version === 2,
      'Missed settlement recovery',
    );
    await play(sys.db.pool, ...Array<'W'>(10).fill('W'), 6, 6, 0);
    await until(() => restarted.board()?.round === 2, 'Missing round reset');
    expect(restarted.board().entries).toEqual([]);
  } finally {
    for (const socket of sockets) socket.terminate();
    await sys.close();
  }
}, 40000);
