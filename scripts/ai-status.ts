import { Pool } from 'pg';
import { localConfig } from '../server/database.ts';
import {
  configurationIssue,
  generationLimits,
  models,
  runtimeTimeout,
  type Task,
} from '../server/generation.ts';
import { moderationIssue } from '../server/moderation.ts';

// Read only the UTC counters. Never print environment values, stored inputs or model output.
export async function status(pool: Pool, env: NodeJS.ProcessEnv) {
  const caps = generationLimits(env);
  const {
    rows: [row],
  } = await pool.query(`
 WITH today AS (SELECT (statement_timestamp() AT TIME ZONE 'UTC')::date AS day)
 SELECT today.day::text AS day,
 (SELECT json_object_agg(task,calls) FROM ai_usage WHERE day=today.day) AS used,
 (SELECT cooldown<=statement_timestamp() FROM ai_control) AS ready,
 (SELECT cooldown<=statement_timestamp() FROM chat_budget) AS chat_ready,
 (SELECT CASE WHEN day=today.day THEN used ELSE 0 END FROM chat_budget) AS chat_used
 FROM today`);
  function allowance(
    cap: number,
    used: number,
    ready: boolean | null,
    issue?: string,
    max = 40000,
  ) {
    if (!Number.isSafeInteger(cap) || cap < 0 || cap > max) return { issue: 'invalid cap' };
    if (ready == null) return { issue: 'missing control row' };
    return {
      cap,
      used,
      remaining: Math.max(0, cap - used),
      cooldown: !ready,
      issue: issue ?? null,
    };
  }
  return {
    utcDay: row.day,
    generationEnabled: env.AI_GENERATION_ENABLED === 'true',
    moderation: allowance(
      Number(env.AI_DAILY_REQUESTS ?? 100),
      row.chat_used,
      row.chat_ready,
      moderationIssue(env),
      2147483647,
    ),
    ...Object.fromEntries(
      (Object.keys(models) as Task[]).map((t) => [
        t,
        {
          ...allowance(caps[t], row.used?.[t] ?? 0, row.ready, configurationIssue(env, t)),
          timeoutMs: runtimeTimeout(env, t),
        },
      ]),
    ),
  };
}
if (import.meta.main) {
  let pool: Pool | undefined;
  try {
    pool = new Pool({
      connectionString: localConfig().url,
      connectionTimeoutMillis: 4000,
      query_timeout: 4000,
    });
    console.log(JSON.stringify(await status(pool, process.env), null, 2));
    console.log(
      'Database attempt limits only. This check does not contact Cloudflare, verify access or measure billing.',
    );
  } catch {
    console.error(
      'Could not read AI counters. Check local configuration and run migrations first.',
    );
    process.exitCode = 1;
  } finally {
    await pool?.end();
  }
}
