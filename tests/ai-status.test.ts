import { randomUUID } from 'node:crypto';
import { play } from './overs.ts';
import { createApi } from '../server/api.ts';
import { recapReader } from '../server/recaps.ts';
import { processOne } from '../server/commentary.ts';
import { expect, it } from 'vitest';
import { status } from '../scripts/ai-status.ts';
import { testDatabase } from './db.ts';
import { guardModel, moderationSettings } from '../server/moderation.ts';
import { Generation, generationLimits, workersAI } from '../server/generation.ts';

it('shows separate, redacted daily reservations without spending any on missing configuration', async () => {
  const db = await testDatabase();
  try {
    const env = {
      CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32),
      CLOUDFLARE_API_TOKEN: 'test-canary-private',
      AI_MODERATION_MODEL: guardModel,
      AI_SUMMARY_DAILY_LIMIT: '0',
    };
    expect(moderationSettings(env)?.daily).toBe(100);
    expect(moderationSettings({ ...env, CLOUDFLARE_API_TOKEN: ' ' })).toBeUndefined();
    expect(moderationSettings({ ...env, AI_MODERATION_MODEL: 'invalid' })).toBeUndefined();
    expect(moderationSettings({ ...env, AI_DAILY_REQUESTS: '0' })).toBeUndefined();
    const first = await status(db.pool, env);
    expect(first).toMatchObject({
      generationEnabled: false,
      moderation: { remaining: 100, issue: null },
      ask: { remaining: 4, timeoutMs: 6000 },
      summary: { remaining: 0 },
      commentary: { remaining: 8 },
    });
    expect(JSON.stringify(first)).not.toContain(env.CLOUDFLARE_API_TOKEN);
    expect(
      await status(db.pool, { ...env, AI_ASK_TIMEOUT_MS: '9000', AI_SUMMARY_TIMEOUT_MS: '7500' }),
    ).toMatchObject({
      ask: { timeoutMs: null, issue: 'timeout_config' },
      summary: { timeoutMs: 7500 },
      commentary: { timeoutMs: 4000 },
    });
    const ai = new Generation(db.pool, workersAI({}), 2);
    await ai.call('ask', 'q');
    expect(await status(db.pool, env)).toEqual(first);
    await db.pool.query(
      "INSERT INTO ai_usage(day,task,calls,reserved) VALUES ((now() AT TIME ZONE 'UTC')::date,'ask',3,1234)",
    );
    await db.pool.query("UPDATE ai_control SET cooldown=now()+interval '1 minute'");
    expect(await status(db.pool, { ...env, AI_COMMENTARY_MODEL: 'unknown' })).toMatchObject({
      ask: { remaining: 1, cooldown: true },
      commentary: { issue: 'model' },
      moderation: { cooldown: false },
    });
  } finally {
    await db.close();
  }
});

it('uses two units by default and refuses empty prompts and malformed budgets before reserving', async () => {
  const db = await testDatabase();
  try {
    const ai = new Generation(db.pool, { source: 'Fixture', run: async () => ({ status: 503 }) });
    await ai.call('ask', '   ');
    expect(ai.counts.ask).toBe(0);
    for (let i = 0; i < 5; i++) await ai.call('ask', 'valid');
    expect(ai.counts.ask).toBe(4);
    expect(generationLimits({ AI_COMMENTARY_MODE: 'typo' }).commentary).toBeNaN();
    for (const units of ['0x2', '1e1', ' 2'])
      expect(generationLimits({ AI_GENERATION_UNITS: units }).ask).toBeNaN();
  } finally {
    await db.close();
  }
});

it('routes all three tasks through the real adapter with synthetic HTTP replies and a shared budget', async () => {
  const db = await testDatabase();
  const env = {
    CLOUDFLARE_ACCOUNT_ID: 'b'.repeat(32),
    CLOUDFLARE_API_TOKEN: 'synthetic',
    AI_GENERATION_ENABLED: 'true',
    AI_COMMENTARY_DAILY_LIMIT: '1',
    AI_ASK_DAILY_LIMIT: '1',
    AI_SUMMARY_DAILY_LIMIT: '1',
  };
  const requests: string[] = [];
  const adapter = workersAI(env, async (url, init) => {
    requests.push(String(url).split('/').at(-1)!);
    const body = JSON.parse(String(init?.body));
    const schema = body.response_format?.json_schema;
    if (!schema) return Response.json({ success: true, result: { response: 'Wicket!' } });
    const plan =
      schema.name === 'match_plan_v1'
        ? { tool: 'leader', innings: 1 }
        : { ids: schema.schema.properties.ids.items.enum.slice(0, 3), style: 'full' };
    return Response.json({
      success: true,
      result: {
        choices: [
          { finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(plan) } },
        ],
      },
    });
  });
  const ai = new Generation(db.pool, adapter, generationLimits(env));
  const api = await createApi(db.pool, randomUUID(), undefined, ai);
  try {
    await play(db.pool, 4, ...Array<'W'>(10).fill('W'));
    await db.pool.query("UPDATE ai_work SET state='pending' WHERE seq=11");
    await processOne(ai);
    await processOne(ai);
    const [recap] = await recapReader(db.pool)();
    expect(recap?.story.moments).toHaveLength(3);
    expect(recap?.source).toBe('Workers AI');
    const lines = (await api.inject('/api/matches/demo/insights')).json().lines;
    expect(lines).toMatchObject([{ seq: 11, source: 'Workers AI' }]);
    const ask = async (question: string) =>
      (
        await api.inject({
          method: 'POST',
          url: '/api/matches/demo/ask?evidence=1',
          payload: { question },
        })
      ).json();
    expect((await ask('Who has the most runs?')).source).toBe('Workers AI');
    expect((await ask('score')).source).toBe('Scorebook');
    expect(requests).toHaveLength(3);
    for (const task of ['ask', 'summary', 'commentary'] as const)
      expect(ai.metrics[task]).toMatchObject({
        reserved: 1,
        http200: 1,
        validated: 1,
        rejected: {},
      });
    expect(ai.metrics.ask).toMatchObject({ unavailable: { budget: 1 }, fallback: { budget: 1 } });
    expect(JSON.stringify(ai.metrics)).not.toContain('synthetic');
    expect(await status(db.pool, env)).toMatchObject({
      summary: { remaining: 0 },
      commentary: { remaining: 0 },
      ask: { remaining: 0 },
    });
  } finally {
    await api.close();
    await db.close();
  }
});
