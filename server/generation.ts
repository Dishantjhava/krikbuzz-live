import type { Pool } from 'pg';
import { transaction } from './database.ts';
export const models = {
  commentary: '@cf/ibm-granite/granite-4.0-h-micro',
  ask: '@cf/google/gemma-4-26b-a4b-it',
  summary: '@cf/google/gemma-4-26b-a4b-it',
};
export type Task = keyof typeof models;
export const version = 'scorebook-v1';
const output = { commentary: 48, ask: 120, summary: 220 };
export type Reply = { status: number; text?: string; tokens?: number };
export type Provider = {
  source: 'Workers AI' | 'Fixture';
  run: (task: Task, prompt: string, signal: AbortSignal) => Promise<Reply>;
};
export function workersAI(env: NodeJS.ProcessEnv, request = fetch): Provider {
  return {
    source: 'Workers AI',
    async run(task, prompt, signal) {
      const id = env.CLOUDFLARE_ACCOUNT_ID,
        secret = env.CLOUDFLARE_API_TOKEN;
      const model = env['AI_' + task.toUpperCase() + '_MODEL'] ?? models[task];
      if (model !== models[task] || !id || !/^[a-f0-9]{32}$/i.test(id) || !secret)
        return { status: 0 };
      const res = await request(
        'https://api.cloudflare.com/client/v4/accounts/' + id + '/ai/run/' + model,
        {
          method: 'POST',
          signal,
          redirect: 'error',
          headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: [{ role: 'user', content: prompt }],
            ...(task === 'commentary'
              ? { max_tokens: output[task] }
              : { max_completion_tokens: output[task] }),
            stream: false,
          }),
        },
      );
      if (res.status !== 200) {
        await res.body?.cancel();
        return { status: res.status };
      }
      const data = await res.json();
      if (
        data?.success !== true ||
        (data.errors !== undefined && (!Array.isArray(data.errors) || data.errors.length))
      )
        return { status: 502 };
      const value = data.result;
      const text = task === 'commentary' ? value?.response : value?.choices?.[0]?.message?.content;
      const tokens = value?.usage?.total_tokens;
      return {
        status: 200,
        text: typeof text === 'string' && text.length <= 1800 ? text.trim() : undefined,
        tokens: Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : undefined,
      };
    },
  };
}
export class Generation {
  private busy = { ask: 0, summary: 0, commentary: 0 };
  readonly counts = { ask: 0, commentary: 0, summary: 0, errors: 0, tokens: 0 };
  constructor(
    readonly pool: Pool,
    readonly provider: Provider,
    private daily = 20,
    private timeout = 4000,
  ) {}
  async call(task: Task, input: string) {
    const prompt = version + '\n' + input;
    const reserve = Buffer.byteLength(prompt) + 256 + output[task];
    if (reserve > 4096 || !Number.isSafeInteger(this.daily) || this.daily < 1 || this.daily > 10000)
      return { status: 503 };
    if (this.busy[task] >= (task === 'ask' ? 3 : 1)) return { status: 429 };
    this.busy[task]++;
    try {
      const cap = this.daily * { ask: 2, summary: 1, commentary: 4 }[task];
      const ok = await transaction(this.pool, async (db) => {
        const gate = await db.query(
          'SELECT cooldown<=clock_timestamp() AS ok FROM ai_control FOR UPDATE',
        );
        if (!gate.rows[0]?.ok) return false;
        return !!(
          await db.query(
            `INSERT INTO ai_usage(day,task,reserved,calls)
     VALUES((clock_timestamp() AT TIME ZONE 'UTC')::date,$1,$2,1)
     ON CONFLICT(day,task) DO UPDATE SET reserved=ai_usage.reserved+$2,calls=ai_usage.calls+1
     WHERE ai_usage.calls<$3 AND ai_usage.reserved+$2<=$3*4096`,
            [task, reserve, cap],
          )
        ).rowCount;
      });
      if (!ok) return { status: 503 };
      this.counts[task]++;
      const controller = new AbortController();
      let timer: NodeJS.Timeout | undefined;
      let response: Reply;
      try {
        response = await Promise.race([
          this.provider.run(task, prompt, controller.signal),
          new Promise<Reply>((resolve) => {
            timer = setTimeout(() => {
              controller.abort();
              resolve({ status: 504 });
            }, this.timeout);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      this.counts.tokens += response.tokens ?? 0;
      if (response.status === 429)
        await this.pool.query(
          "UPDATE ai_control SET cooldown=clock_timestamp()+interval '60 seconds'",
        );
      if (response.status !== 200 || !response.text) {
        this.counts.errors++;
        return { status: 503 };
      }
      return response;
    } catch {
      this.counts.errors++;
      return { status: 503 };
    } finally {
      this.busy[task]--;
    }
  }
}
