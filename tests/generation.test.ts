import { expect, it } from 'vitest';
import { setTimeout as delay } from 'node:timers/promises';
import {
  workersAI,
  Generation,
  models,
  generationLimits,
  type Provider,
} from '../server/generation.ts';
import { testDatabase } from './db.ts';
import { play } from './overs.ts';
import { processOne } from '../server/commentary.ts';
import { tools } from '../server/ai-schema.ts';
const ids = ['1-1-10-score', '1-1-10-wickets', '1-1-10-legal', '1-1-10-bat'];

it('uses bounded non-streaming model-specific requests and rejects mismatched envelopes without network', async () => {
  const env = { CLOUDFLARE_ACCOUNT_ID: '0'.repeat(32), CLOUDFLARE_API_TOKEN: 'synthetic' };
  const signal = new AbortController().signal;
  for (const task of ['commentary', 'ask', 'summary'] as const) {
    const fake: typeof fetch = async (url, params) => {
      expect(String(url).endsWith('/ai/run/' + models[task])).toBe(true);
      expect(params?.redirect).toBe('error');
      const body = JSON.parse(String(params?.body));
      expect(body.stream).toBe(false);
      expect(body.messages).toEqual([{ role: 'user', content: 'synthetic' }]);
      expect(
        body[task === 'commentary' ? 'max_tokens' : 'max_completion_tokens'],
      ).toBeLessThanOrEqual(220);
      const result =
        task === 'commentary'
          ? { response: 'Four!' }
          : { choices: [{ message: { content: '{}' } }] };
      return Response.json({ success: true, result: { ...result, usage: { total_tokens: 32 } } });
    };
    const res = await workersAI(env, fake).run(task, 'synthetic', signal, undefined, ids);
    expect(res).toEqual({ status: 200, text: task === 'commentary' ? 'Four!' : '{}', tokens: 32 });
  }
  for (const json of [
    { success: false },
    { success: true, errors: [{}] },
    { success: true, result: { choices: [] } },
    { success: true, result: { response: 'untrusted' } },
  ]) {
    expect(
      (await workersAI(env, async () => Response.json(json)).run('ask', 'q', signal)).text,
    ).toBeUndefined();
  }
  expect(
    (
      await workersAI({ ...env, AI_ASK_MODEL: 'unlisted' }, async () => {
        throw Error('unexpected call');
      }).run('ask', 'q', signal)
    ).status,
  ).toBe(0);
});
it('accepts one assistant choice on both models without a CLI trace, preserving request and metadata', async () => {
  const env = { CLOUDFLARE_ACCOUNT_ID: '0'.repeat(32), CLOUDFLARE_API_TOKEN: 'synthetic' };
  for (const task of ['commentary', 'ask', 'summary'] as const) {
    let calls = 0;
    const provider = workersAI(env, async (_, init) => {
      calls++;
      const body = JSON.parse(String(init!.body));
      expect(body).toEqual({
        messages: [{ role: 'user', content: 'synthetic' }],
        stream: false,
        ...(task === 'commentary'
          ? { max_tokens: 48, temperature: 0 }
          : {
              max_completion_tokens: task === 'ask' ? 120 : 220,
              ...(task === 'ask' ? { temperature: 0, seed: 42 } : {}),
              response_format: {
                type: 'json_schema',
                json_schema: {
                  name: task === 'ask' ? 'match_plan_v1' : 'innings_recap_v1',
                  schema:
                    task === 'ask'
                      ? {
                          type: 'object',
                          additionalProperties: false,
                          required: ['tool', 'innings'],
                          properties: {
                            tool: { type: 'string', enum: tools },
                            innings: { type: 'integer', enum: [1, 2] },
                            player: { type: 'string' },
                          },
                        }
                      : {
                          type: 'object',
                          additionalProperties: false,
                          required: ['ids', 'style'],
                          properties: {
                            ids: {
                              type: 'array',
                              minItems: 3,
                              maxItems: 3,
                              uniqueItems: true,
                              items: { type: 'string', enum: ids },
                            },
                            style: { type: 'string', enum: ['full', 'short'] },
                          },
                        },
                },
              },
              chat_template_kwargs: { enable_thinking: false },
            }),
      });
      return Response.json({
        success: true,
        errors: [],
        result: {
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: { role: 'assistant', content: '  Four! ', refusal: null, tool_calls: [] },
            },
          ],
          usage: { total_tokens: 21 },
        },
      });
    });
    expect(
      await provider.run(task, 'synthetic', new AbortController().signal, undefined, ids),
    ).toEqual({
      status: 200,
      text: 'Four!',
      tokens: 21,
    });
    expect(calls).toBe(1);
  }
});

it('shares absolute task limits, rejects invalid settings and never spends the first disabled call', async () => {
  const env = { AI_GENERATION_UNITS: '2' };
  expect(generationLimits(env)).toEqual({ commentary: 8, ask: 4, summary: 2 });
  const limits = generationLimits({
    ...env,
    AI_COMMENTARY_DAILY_LIMIT: '9',
    AI_ASK_DAILY_LIMIT: '1',
    AI_SUMMARY_DAILY_LIMIT: '0',
  });
  expect(limits).toEqual({ commentary: 9, ask: 1, summary: 0 });
  const db = await testDatabase();
  try {
    let calls = 0;
    const provider: Provider = {
      source: 'Fixture',
      run: async () => {
        calls++;
        return { status: 503 };
      },
    };
    const a = new Generation(db.pool, provider, limits),
      b = new Generation(db.pool, provider, limits);
    await a.call('summary', 'q', undefined, ids);
    for (const value of ['', '-1', '1.5', '40001', 'invalid']) {
      await new Generation(
        db.pool,
        provider,
        generationLimits({ ...env, AI_ASK_DAILY_LIMIT: value }),
      ).call('ask', 'q');
    }
    expect((await db.pool.query('SELECT 1 FROM ai_usage')).rowCount).toBe(0);
    await Promise.all([a.call('ask', 'q'), b.call('ask', 'q')]);
    expect(calls).toBe(1);
    for (let i = 0; i < 10; i++) await (i % 2 ? a : b).call('commentary', 'q');
    expect(calls).toBe(10);
    expect((await db.pool.query('SELECT used FROM chat_budget')).rows[0].used).toBe(0);
  } finally {
    await db.close();
  }
});

it('charges failures, enforces aggregate daily lanes, isolates chat and cools down both gateways on 429', async () => {
  const db = await testDatabase(),
    { pool } = db;
  try {
    let calls = 0;
    const provider: Provider = {
      source: 'Fixture',
      run: async (task) => {
        calls++;
        return { status: task === 'summary' ? 429 : 503 };
      },
    };
    const a = new Generation(pool, provider, 1),
      b = new Generation(pool, provider, 1);
    for (let i = 0; i < 3; i++)
      await Promise.all([a.call('commentary', 'q'), b.call('commentary', 'q')]);
    expect(calls).toBe(4);
    await Promise.all([a.call('ask', 'q'), b.call('ask', 'q'), b.call('ask', 'q')]);
    expect(calls).toBe(6);
    await a.call('summary', 'q', undefined, ids);
    expect(calls).toBe(7);
    const c = new Generation(pool, provider, 2);
    await c.call('ask', 'q');
    expect(calls).toBe(7);
    expect((await pool.query('SELECT used FROM chat_budget')).rows[0].used).toBe(0);
    await pool.query('UPDATE ai_control SET cooldown=now()');
    await c.call('ask', 'q');
    expect(calls).toBe(8);
    await c.call('ask', 'x'.repeat(4097));
    expect(calls).toBe(8);
  } finally {
    await db.close();
  }
});
it('bounds local concurrency and safely discards a timed out or malformed final response', async () => {
  const db = await testDatabase(),
    { pool } = db;
  try {
    let aborts = 0;
    const slow = new Generation(
      pool,
      {
        source: 'Fixture',
        run: async (_, __, signal) => {
          signal.addEventListener('abort', () => {
            aborts++;
          });
          await delay(100);
          return { status: 200, text: 'Four!' };
        },
      },
      20,
      30,
    );
    const busy = Array.from({ length: 3 }, () => slow.call('ask', 'q'));
    expect((await slow.call('ask', 'q')).status).toBe(429);
    await Promise.all(busy);
    await play(pool, 4, 4);
    await pool.query("UPDATE ai_work SET state='pending'");
    await processOne(slow);
    expect(aborts).toBe(4);
    await processOne(
      new Generation(pool, {
        source: 'Fixture',
        run: async () => ({ status: 200, text: 'Caught!' }),
      }),
    );
    await delay(120);
    expect(
      (await pool.query("SELECT 1 FROM ai_work WHERE state='fallback' AND result IS NULL"))
        .rowCount,
    ).toBe(2);
  } finally {
    await db.close();
  }
});
