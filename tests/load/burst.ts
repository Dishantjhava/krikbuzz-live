// Reproduce the submission burst on an ephemeral loopback port. No remote target.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { testDatabase } from '../db.ts';
import { play } from '../overs.ts';
import { createApi } from '../../server/api.ts';
import { installGateway } from '../../server/gateway.ts';
import { after } from '../../server/matches.ts';
import { Client, compare, correct, until } from './harness.ts';
import { watchChat } from './chat.ts';
import { distribution } from './metrics.ts';

const db = await testDatabase();
const app = await createApi(db.pool, randomUUID());
installGateway(app, db.pool, { prefix: db.schema });
const fans = Array.from({ length: 60 }, () => new Client());
const chats: Awaited<ReturnType<typeof watchChat>>[] = [];
const stop = new AbortController();
const streams: Promise<void>[] = [];
let drops = 0;
try {
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  const socket = base.replace('http:', 'ws:');
  const match = base + '/api/matches/demo';
  const credentials = { email: 'burst@example.test', password: randomUUID() };
  async function post(path: string, body: object) {
    const start = performance.now();
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    const data = await response.json();
    return { status: response.status, elapsed: performance.now() - start, data };
  }
  assert.equal((await post('/api/auth/signup', { ...credentials, name: 'Local QA' })).status, 201);
  await Promise.all(
    fans.map(async (fan) => {
      await fan.connect(socket);
      chats.push(await watchChat(socket));
      const stream = await fetch(match + '/insights/live', { signal: stop.signal });
      assert.equal(stream.status, 200);
      const reader = stream.body!.getReader();
      const initial = await reader.read();
      assert(!initial.done);
      streams.push(
        (async () => {
          try {
            while (!(await reader.read()).done) {
              /* consume SSE */
            }
          } catch {
            /* a disconnect before cleanup is a failure */
          }
          if (!stop.signal.aborted) drops++;
        })(),
      );
    }),
  );
  async function tick() {
    const [ball] = await play(db.pool, 4);
    await until(() => fans.every((f) => f.cursor === ball!.seq), 'score delivery');
  }
  const start = performance.now();
  await tick();
  const questions = [
    'Who has the most runs?',
    'Top scorer?',
    'Wickets?',
    'How many sixes?',
    'India score',
    'How many fours?',
    'Boundaries?',
    'biggest over',
    'Last four overs?',
    'current score',
  ];
  const asks = Array.from({ length: 20 }, (_, i) =>
    post('/api/matches/demo/ask?evidence=1', { question: questions[i % questions.length] }),
  );
  const reads = Array.from({ length: 40 }, async (_, i) => {
    const r = await fetch(match + (i % 2 ? '/predictions' : '/leaderboard'), {
      signal: AbortSignal.timeout(10000),
    });
    await r.json();
    return r.status;
  });
  const logins = Array.from({ length: 15 }, () => post('/api/auth/login', credentials));
  const [answers, readCodes, auth] = await Promise.all([
    Promise.all(asks),
    Promise.all(reads),
    Promise.all(logins),
  ]);
  const ok = answers.filter(
    (a) => a.status === 200 && a.data.source === 'Scorebook' && a.data.answer,
  ).length;
  for (let i = 1; i < 6; i++) {
    await delay(Math.max(0, start + 2500 * i - performance.now()));
    await tick();
  }
  await delay(Math.max(0, start + 15000 - performance.now()));
  const result = compare(fans, await after(db.pool, 'demo', 0));
  const active = chats.filter((c) => c.ok()).length;
  const success = auth.filter((a) => a.status === 200);
  const limited = auth.filter((a) => a.status === 429).length;
  console.log(
    JSON.stringify(
      {
        network: 'loopback',
        time: new Date().toISOString(),
        durationMs: Math.round(performance.now() - start),
        score: result,
        chatConnected: active,
        insightDrops: drops,
        askSuccess: ok,
        askMs: distribution(answers.map((a) => a.elapsed)),
        readSuccess: readCodes.filter((s) => s === 200).length,
        loginSuccess: success.length,
        loginRateLimited: limited,
        loginMs: distribution(success.map((a) => a.elapsed)),
      },
      null,
      2,
    ),
  );
  assert(correct(result) && active === 60 && drops === 0);
  assert.equal(ok, 20);
  assert(readCodes.every((s) => s === 200));
  assert.equal(success.length, 12);
  assert.equal(limited, 3);
} finally {
  stop.abort();
  await Promise.all(streams);
  for (const c of chats) c.socket.terminate();
  await Promise.all(fans.map((f) => f.close()));
  await app.close();
  await db.close();
}
