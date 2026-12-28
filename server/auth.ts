import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { hash, verify } from '@node-rs/argon2';
import { WorkQueue } from './admission.ts';
import { z } from 'zod';

const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(128),
});
const signup = credentials.extend({ name: z.string().trim().min(1).max(64) });
const hashSettings = {
  // Argon2id is the library default, asserted in the auth contract test.
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};
type User = { id: string; name: string; email: string; role: 'fan' | 'admin' };

export async function installAuth(app: FastifyInstance, pool: Pool) {
  // Login and signup share one memory budget, including dummy verifies.
  const passwords = new WorkQueue(2, 12, 3000);
  const rate = { config: { rateLimit: { max: 12, timeWindow: '1 minute' } } };
  const dummy = await hash('invalid-account', hashSettings);
  function session(user: User) {
    return { token: app.jwt.sign({ sub: user.id }, { expiresIn: '8h' }), user };
  }

  app.post('/api/auth/signup', rate, async (req, reply) => {
    // The validator strips unrecognized fields, including client-supplied roles.
    const input = signup.safeParse(req.body);
    if (!input.success)
      return reply
        .code(400)
        .send({ error: 'Enter a name, valid email and password of 8–128 characters.' });
    const { name, email, password } = input.data;
    const digest = await passwords.run(() => hash(password, hashSettings));
    if (digest === undefined)
      return reply.header('Retry-After', '2').code(429).send({ error: 'Busy. Try again shortly.' });
    const {
      rows: [user],
    } = await pool.query<User>(
      `
      INSERT INTO users(name,email,password_hash) VALUES ($1,$2,$3)
      ON CONFLICT(email) DO NOTHING RETURNING id,name,email,role`,
      [name, email, digest],
    );
    if (!user) return reply.code(409).send({ error: 'An account with this email already exists.' });
    return reply.code(201).send(session(user));
  });

  app.post('/api/auth/login', rate, async (req, reply) => {
    const input = credentials.safeParse(req.body);
    if (!input.success) return reply.code(400).send({ error: 'Enter a valid email and password.' });
    const { email, password } = input.data;
    const user = await passwords.run(async () => {
      const {
        rows: [row],
      } = await pool.query<User & { password_hash: string }>(
        'SELECT id,name,email,role,password_hash FROM users WHERE email=$1',
        [email],
      );
      const valid = await verify(row?.password_hash ?? dummy, password);
      if (!row || !valid) return null;
      const { password_hash, ...account } = row;
      return account;
    });
    if (user === undefined)
      return reply.header('Retry-After', '2').code(429).send({ error: 'Busy. Try again shortly.' });
    if (!user) return reply.code(401).send({ error: 'Incorrect email or password.' });
    return session(user);
  });

  // Verify the token for identity, then use the current database role for authority.
  app.decorateRequest('account', null);
  app.decorate('authenticate', async function (req, reply) {
    let id: string;
    try {
      id = (await req.jwtVerify<{ sub: string }>()).sub;
    } catch {
      return reply.code(401).send({ error: 'Sign in to continue.' });
    }
    const {
      rows: [user],
    } = await pool.query<User>('SELECT id,name,email,role FROM users WHERE id=$1', [id]);
    if (!user) return reply.code(401).send({ error: 'Sign in to continue.' });
    req.account = user;
  });
  app.get('/api/auth/me', { preHandler: app.authenticate }, async (req) => ({ user: req.account }));
}

declare module 'fastify' {
  interface FastifyRequest {
    account: User | null;
  }
  interface FastifyInstance {
    authenticate: import('fastify').preHandlerAsyncHookHandler;
  }
}
