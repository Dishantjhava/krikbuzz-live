import { it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { capacity } from '../server/capacity.ts';
import { createApi } from '../server/api.ts';
import { testDatabase } from './db.ts';

it('defaults to the socket address and rejects unsafe proxy and capacity values', () => {
  expect(capacity({})).toMatchObject({ proxies: undefined, connections: 10, streams: 512 });
  expect(capacity({ TRUSTED_PROXY_CIDRS: '10.1.0.3, fd00::/64', PG_POOL_MAX: '8' })).toMatchObject({
    proxies: ['10.1.0.3', 'fd00::/64'],
    connections: 8,
  });
  for (const entry of ['true', '1', '0.0.0.0/0', '::/0', '10.0.0.1/33', '10.0.0.1,', '::/129'])
    expect(() => capacity({ TRUSTED_PROXY_CIDRS: entry })).toThrow();
  for (const value of ['0', '-1', '1.3', '1000000']) {
    expect(() => capacity({ INSIGHTS_STREAM_LIMIT: value })).toThrow();
    expect(() => capacity({ PG_POOL_MAX: value })).toThrow();
  }
});
it('separates client limits only behind a configured proxy', async () => {
  const db = await testDatabase();
  const app = await createApi(
    db.pool,
    randomUUID(),
    undefined,
    undefined,
    capacity({ TRUSTED_PROXY_CIDRS: '10.0.0.9' }),
  );
  const login = (remoteAddress: string, ip: number) =>
    app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {},
      remoteAddress,
      headers: { 'x-forwarded-for': '192.0.2.' + ip },
    });
  try {
    for (let i = 1; i <= 12; i++) {
      expect((await login('10.0.0.9', 1)).statusCode).toBe(400);
      expect((await login('10.0.0.8', i)).statusCode).toBe(400);
    }
    expect((await login('10.0.0.9', 1)).statusCode).toBe(429);
    expect((await login('10.0.0.9', 2)).statusCode).toBe(400);
    expect((await login('10.0.0.8', 13)).statusCode).toBe(429);
  } finally {
    await app.close();
    await db.close();
  }
});
it('caps insights streams and reuses the slot once a listener disconnects', async () => {
  const db = await testDatabase();
  const app = await createApi(
    db.pool,
    randomUUID(),
    undefined,
    undefined,
    capacity({ INSIGHTS_STREAM_LIMIT: '1' }),
  );
  const url =
    (await app.listen({ host: '127.0.0.1', port: 0 })) + '/api/matches/demo/insights/live';
  try {
    const first = await fetch(url);
    expect(first.status).toBe(200);
    const second = await fetch(url);
    expect(second.status).toBe(503);
    expect(second.headers.get('retry-after')).toBe('5');
    await first.body!.cancel();
    await vi.waitFor(async () => {
      const third = await fetch(url);
      await third.body?.cancel();
      expect(third.status).toBe(200);
    });
  } finally {
    await app.close();
    await db.close();
  }
});
