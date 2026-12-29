import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { it, expect } from 'vitest';
import { createApi } from '../server/api.ts';
import { testDatabase } from './db.ts';

it('drains an active HTTP response without waiting for an unused browser preconnect', async () => {
  const db = await testDatabase();
  const app = await createApi(db.pool, randomBytes(40).toString('hex'));
  let entered!: () => void, finish!: () => void;
  const active = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  app.get('/in-flight', async () => {
    entered();
    await gate;
    return 'complete';
  });
  app.addHook('preClose', async () => {
    finish();
  });
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  const accepted = once(app.server, 'connection');
  const idle = createConnection(Number(new URL(url).port), '127.0.0.1');
  try {
    await accepted;
    const response = fetch(url + '/in-flight').then((res) => res.text());
    await active;
    let forced = false;
    const guard = setTimeout(() => {
      forced = true;
      idle.destroy();
    }, 1500);
    try {
      await app.close();
      expect(await response).toBe('complete');
      expect(forced).toBe(false);
    } finally {
      clearTimeout(guard);
    }
  } finally {
    finish();
    idle.destroy();
    await app.close();
    await db.close();
  }
});

it('checks identity and current role, and returns the official match and replay contracts', async () => {
  const db = await testDatabase();
  const app = await createApi(db.pool, randomBytes(40).toString('hex'));
  const email = 'fan@example.test',
    password = randomBytes(20).toString('hex');
  const payload = { email, password, name: 'Fan', role: 'admin' };
  const url = '/api/matches/demo/simulate';
  const post = (url: string, payload?: object, token?: string) =>
    app.inject({
      method: 'POST',
      url,
      payload,
      headers: token ? { authorization: 'Bearer ' + token } : {},
    });
  try {
    expect((await app.inject('/api/health')).json()).toEqual({ status: 'ok' });
    expect((await post(url)).statusCode).toBe(401);
    expect((await post(url, undefined, 'invalid')).statusCode).toBe(401);
    expect((await post('/api/auth/signup', { ...payload, password: 'short' })).statusCode).toBe(
      400,
    );
    const signup = await post('/api/auth/signup', payload);
    expect(signup.statusCode).toBe(201);
    const { user, token } = signup.json();
    expect(user).toEqual({ id: expect.any(String), email, name: 'Fan', role: 'fan' });
    expect((await db.pool.query('SELECT password_hash FROM users')).rows[0].password_hash).toMatch(
      /^\$argon2id/,
    );
    expect(
      (await post('/api/auth/signup', { ...payload, email: email.toUpperCase() })).statusCode,
    ).toBe(409);
    expect((await post('/api/auth/login', { email, password: password + 'x' })).statusCode).toBe(
      401,
    );
    const login = await post('/api/auth/login', { email, password });
    expect(login.json()).toEqual({ token: expect.any(String), user });
    expect((await post(url, undefined, token)).statusCode).toBe(403);
    const metrics = (jwt?: string) => app.inject({
      url: '/api/admin/metrics', headers: jwt ? { authorization: 'Bearer ' + jwt } : {},
    });
    expect((await metrics()).statusCode).toBe(401);
    expect((await metrics(token)).statusCode).toBe(403);
    expect((await app.inject('/api/ready')).json()).toEqual({ ready: true });
    await db.pool.query("UPDATE users SET role='admin'");
    const adminLogin = await post('/api/auth/login', { email, password });
    const adminToken = adminLogin.json().token;
    const diagnostics = await metrics(adminToken);
    expect(diagnostics.json()).toMatchObject({ scope: 'process', redisReady: true });
    expect(diagnostics.body).not.toContain(adminToken);
    expect(diagnostics.body).not.toContain(email);
    expect((await post(url, undefined, adminToken)).json().ball).toMatchObject({
      seq: 1,
      type: 'ball',
    });
    await db.pool.query("UPDATE users SET role='fan'");
    expect((await post(url, undefined, adminToken)).statusCode).toBe(403);
    expect((await app.inject('/api/matches')).json().matches[0]).toMatchObject({
      id: 'demo',
      seq: 1,
    });
    expect((await app.inject('/api/matches/demo/balls?since=0')).json().balls[0].seq).toBe(1);
    expect((await app.inject('/api/matches/demo/balls?since=1')).json()).toEqual({ balls: [] });
    expect((await app.inject('/api/matches/demo/balls?since=-1')).statusCode).toBe(400);
    expect((await app.inject('/api/matches/other/balls')).statusCode).toBe(404);
  } finally {
    await app.close();
    await db.close();
  }
});
