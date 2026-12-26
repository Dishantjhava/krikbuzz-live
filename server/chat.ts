import { createHmac } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { chatLimit, type ChatMessage } from '../shared/chat.ts';
import { transaction } from './database.ts';
import { abusive, type Moderator } from './moderation.ts';

export const matchName = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const cursor = z
  .string()
  .regex(/^(0|[1-9]\d{0,15})$/)
  .transform(Number)
  .pipe(z.int().nonnegative());
const query = z
  .strictObject({
    before: cursor.optional(),
    after: cursor.optional(),
    limit: cursor.pipe(z.number().min(1).max(50)).optional(),
  })
  .refine((q) => q.before === undefined || q.after === undefined);
const body = z.strictObject({
  text: z
    .string()
    .trim()
    .refine(
      (s) =>
        !/[\uD800-\uDFFF]/u.test(s) &&
        /[\p{L}\p{N}\p{S}\p{P}]/u.test(s) &&
        !/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s) &&
        [...s].length <= chatLimit,
    ),
});
const requestKey = z
  .string()
  .regex(/^[a-zA-Z0-9._:-]{1,96}$/)
  .optional();
const fields = 'match_id AS "matchId",seq::float8 AS seq,sender,text,created_at AS at';

export async function history(
  pool: Pool,
  id: string,
  { before, after, limit = 30 }: z.infer<typeof query>,
) {
  const forward = after !== undefined;
  const statement = {
    text:
      `SELECT ` +
      fields +
      ` FROM chat_messages
   WHERE match_id=$1 AND seq ` +
      (forward ? '>' : '<') +
      ` $2 ORDER BY seq ` +
      (forward ? 'ASC' : 'DESC') +
      ' LIMIT $3',
    values: [id, after ?? before ?? '9223372036854775807', limit + 1],
    query_timeout: 2000,
  };
  const { rows } = await pool.query<ChatMessage>(statement);
  const more = rows.length > limit;
  if (more) rows.pop();
  return { messages: forward ? rows : rows.reverse(), more };
}

type Settings = { moderate: Moderator; daily?: number };
export function installChat(app: FastifyInstance, pool: Pool, secret: string, settings?: Settings) {
  const path = '/api/matches/:id/chat';
  const exists = async (id: string) =>
    !!(await pool.query('SELECT 1 FROM matches WHERE id=$1', [id])).rowCount;
  const unavailable = { error: 'Chat temporarily unavailable.', code: 'CHAT_UNAVAILABLE' };
  const invalid = { error: 'Invalid chat request.', code: 'INVALID_CHAT' };
  const unknown = { error: 'Match not found.', code: 'UNKNOWN_MATCH' };
  const blocked = { error: 'Message blocked by chat policy.', code: 'CHAT_BLOCKED' };
  const conflict = { error: 'Request key already used.', code: 'KEY_CONFLICT' };
  const stats = {
    calls: 0,
    allow: 0,
    block: 0,
    unavailable: 0,
    tokens: 0,
    elapsedMs: 0,
    throttled: 0,
  };
  let busy = 0;
  const daily = settings?.daily ?? 100;
  app.addHook('onClose', async () => {
    if (stats.calls) app.log.warn({ counts: stats }, 'Chat moderation totals');
  });
  app.get<{ Params: { id: string } }>(path, async (req, reply) => {
    const { id } = req.params;
    reply.header('Cache-Control', 'no-store');
    const page = query.safeParse(req.query);
    if (!page.success || !matchName.safeParse(id).success) return reply.code(400).send(invalid);
    try {
      if (!(await exists(id))) return reply.code(404).send(unknown);
      return await history(pool, id, page.data);
    } catch {
      return reply.code(503).send(unavailable);
    }
  });
  app.post<{ Params: { id: string } }>(
    path,
    {
      preHandler: app.authenticate,
      errorHandler(error, _req, reply) {
        const code = (error as { statusCode?: number }).statusCode;
        return code && code >= 400 && code < 500
          ? reply.code(400).send(invalid)
          : reply.code(503).send(unavailable);
      },
    },
    async (req, reply) => {
      const { id } = req.params;
      const parsed = body.safeParse(req.body),
        key = requestKey.safeParse(req.headers['idempotency-key']);
      if (!matchName.safeParse(id).success || !parsed.success || !key.success)
        return reply.code(400).send(invalid);
      const { text } = parsed.data;
      const user = req.account!.id;
      const previous = async (db: Pick<Pool, 'query'>) =>
        key.data
          ? (
              await db.query<ChatMessage>(
                'SELECT ' +
                  fields +
                  ' FROM chat_messages WHERE match_id=$1 AND user_id=$2 AND request_key=$3',
                [id, user, key.data],
              )
            ).rows[0]
          : undefined;
      function echo(message: ChatMessage) {
        return message.text === text
          ? reply.code(200).send({ message })
          : reply.code(409).send(conflict);
      }
      if (!(await exists(id))) return reply.code(404).send(unknown);
      const prior = await previous(pool);
      if (prior) return echo(prior);
      const retry = (await pool.query('SELECT chat_admit($1) AS retry', [user])).rows[0].retry;
      if (retry)
        return reply
          .header('Retry-After', retry)
          .code(429)
          .send({ error: 'Wait before posting again.', code: 'CHAT_RATE_LIMIT' });
      if (abusive(text)) return reply.code(422).send(blocked);
      if (!settings || busy >= 4 || !Number.isSafeInteger(daily) || daily <= 0)
        return reply.code(503).send(unavailable);
      busy++;
      try {
        // Reserve one inference across instances. Release the pool before any network wait.
        const budget = await pool.query(
          `WITH clock AS (SELECT (statement_timestamp() AT TIME ZONE 'UTC')::date AS today)
       UPDATE chat_budget SET day=today,used=CASE WHEN day=today THEN used+1 ELSE 1 END FROM clock
       WHERE cooldown<=statement_timestamp() AND (day<today OR (day=today AND used<$1))`,
          [daily],
        );
        if (!budget.rowCount) return reply.code(503).send(unavailable);
        const start = performance.now();
        stats.calls++;
        const result = await settings
          .moderate(text)
          .catch(() => ({ verdict: 'unavailable' as const, status: 0, tokens: 0 }));
        stats.elapsedMs += Math.round(performance.now() - start);
        stats[result.verdict]++;
        stats.tokens += result.tokens ?? 0;
        if (result.status === 429) {
          stats.throttled++;
          await pool.query(
            "UPDATE chat_budget SET cooldown=clock_timestamp()+interval '60 seconds'",
          );
        }
        if (result.verdict === 'block') return reply.code(422).send(blocked);
        if (result.verdict !== 'allow') return reply.code(503).send(unavailable);
      } finally {
        busy--;
      }
      // A pseudonym keeps arbitrary signup names and private identifiers off the public feed.
      const sender =
        'Fan ' +
        createHmac('sha256', secret)
          .update('chat:' + id + ':' + user)
          .digest('hex')
          .slice(0, 8);
      const saved = await transaction(pool, async (db) => {
        await db.query('INSERT INTO chat_heads(match_id) VALUES($1) ON CONFLICT DO NOTHING', [id]);
        await db.query('SELECT seq FROM chat_heads WHERE match_id=$1 FOR UPDATE', [id]);
        const existing = await previous(db);
        if (existing) return { existing };
        const { rows } = await db.query<ChatMessage>(
          `WITH head AS (UPDATE chat_heads SET seq=seq+1 WHERE match_id=$1 RETURNING seq)
       INSERT INTO chat_messages(match_id,seq,user_id,sender,text,request_key)
       SELECT $1,seq,$2,$3,$4,$5 FROM head RETURNING ` + fields,
          [id, user, sender, text, key.data],
        );
        return { message: rows[0]! };
      });
      if (saved.existing) return echo(saved.existing);
      app.server.emit('chatCommitted', id);
      return reply.code(201).send(saved);
    },
  );
}
