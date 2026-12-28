import { credentialIssue } from './credentials.ts';
import type { Pool } from 'pg';
import { responseFormat } from './ai-schema.ts';
import { transaction } from './database.ts';
import { extractText, type TextShape, type Completion } from './ai-text.ts';
export const models = {
  commentary: '@cf/ibm-granite/granite-4.0-h-micro',
  ask: '@cf/google/gemma-4-26b-a4b-it',
  summary: '@cf/google/gemma-4-26b-a4b-it',
};
export type Task = keyof typeof models;
export function promptVersion(task: Task) {
  return task === 'commentary' ? 'commentary-v2' : 'scorebook-v1';
}
const output = { commentary: 48, ask: 120, summary: 220 };
export type Reply = { status: number; text?: string; tokens?: number };
// Optional, local to one CLI attempt. Only constant categories and validated numbers
// cross this boundary. HTTP responses to fans never include this object.
export const stages = {
  settings: 'configuration',
  model: 'configuration',
  account: 'configuration',
  credential: 'configuration',
  units: 'configuration',
  input_limit: 'admission',
  busy: 'admission',
  database: 'admission',
  budget: 'admission',
  cooldown: 'admission',
  dns: 'transport',
  connection: 'transport',
  deadline: 'transport',
  http_error: 'provider',
  invalid_json: 'envelope',
  unsuccessful: 'envelope',
  body_limit: 'envelope',
  missing_text: 'output',
  empty_text: 'output',
  text_limit: 'output',
  invalid_choice: 'output',
  non_text: 'output',
  truncated: 'output',
  filtered: 'output',
  tool_call: 'output',
  refusal: 'output',
  conflicting_text: 'output',
  content_rejected: 'validation',
  invalid_plan_json: 'validation',
  invalid_structure: 'validation',
  unknown_operation: 'validation',
  wrong_operation: 'validation',
  wrong_innings: 'validation',
  wrong_player: 'validation',
  smoke_expectation_mismatch: 'local',
  excessive_length: 'validation',
  unexpected_format: 'validation',
  outcome_mismatch: 'validation',
  unsupported_claim: 'validation',
  unsupported_phrase: 'validation',
  accepted: 'validation',
  internal: 'local',
} as const;
export type Diagnostic = {
  reason?: keyof typeof stages;
  httpStatus: number | null;
  cloudflareCode?: number;
  shape?: TextShape;
  completion?: Completion;
  totalTokens?: number;
};

function networkReason(error: unknown) {
  const e = error as { cause?: { code?: unknown }; code?: unknown } | undefined;
  const code = e?.cause?.code ?? e?.code;
  return code === 'ENOTFOUND' || code === 'EAI_AGAIN' ? 'dns' : 'connection';
}

// Bound decoded bytes even for chunked or compressed responses.
async function readBody(res: Response, signal: AbortSignal, trace?: Diagnostic) {
  const reader = res.body?.getReader();
  let length = 0,
    raw = '';
  const decoder = new TextDecoder();
  if (reader) {
    const cancel = () => {
      void reader.cancel().catch(() => {});
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      for (;;) {
        signal.throwIfAborted();
        const { value, done } = await reader.read();
        signal.throwIfAborted();
        if (done) break;
        length += value.byteLength;
        if (length > 65536) {
          void reader.cancel().catch(() => {});
          if (trace && res.status === 200) trace.reason = 'body_limit';
          return;
        }
        raw += decoder.decode(value, { stream: true });
      }
    } finally {
      signal.removeEventListener('abort', cancel);
      reader.releaseLock();
    }
  }
  const body = JSON.parse(raw + decoder.decode());
  const code = Array.isArray(body?.errors) ? body.errors[0]?.code : undefined;
  if (trace && Number.isSafeInteger(code) && code >= 0) trace.cloudflareCode = code;
  return body;
}
export function configurationIssue(env: NodeJS.ProcessEnv, task: Task) {
  const model = env['AI_' + task.toUpperCase() + '_MODEL'] ?? models[task];
  if (model !== models[task]) return 'model';
  return credentialIssue(env);
}
export type Provider = {
  configurationIssue?: (task: Task) => ReturnType<typeof configurationIssue>;
  source: 'Workers AI' | 'Fixture';
  run: (
    task: Task,
    prompt: string,
    signal: AbortSignal,
    trace?: Diagnostic,
    factIds?: string[],
  ) => Promise<Reply>;
};
export function workersAI(env: NodeJS.ProcessEnv, request = fetch): Provider {
  return {
    source: 'Workers AI',
    configurationIssue: (task) => configurationIssue(env, task),
    async run(task, prompt, signal, trace, factIds) {
      const issue = configurationIssue(env, task);
      if (issue) {
        if (trace) trace.reason = issue;
        return { status: 0 };
      }
      const id = env.CLOUDFLARE_ACCOUNT_ID,
        secret = env.CLOUDFLARE_API_TOKEN,
        model = models[task];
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
              ? { max_tokens: output[task], temperature: 0 }
              : {
                  max_completion_tokens: output[task],
                  response_format: responseFormat(task, factIds),
                  chat_template_kwargs: { enable_thinking: false },
                }),
            stream: false,
          }),
        },
      );
      if (signal.aborted) {
        void res.body?.cancel().catch(() => {});
        return { status: 504 };
      }
      if (trace) trace.httpStatus = res.status || null;
      if (res.status !== 200) {
        if (trace) {
          trace.reason = 'http_error';
          // An unreadable error body must not erase the known HTTP error.
          await readBody(res, signal, trace).catch(() => undefined);
        } else await res.body?.cancel();
        return { status: res.status };
      }
      let data;
      try {
        data = await readBody(res, signal, trace);
      } catch (error) {
        if (trace)
          trace.reason ??= error instanceof SyntaxError ? 'invalid_json' : networkReason(error);
        return { status: 502 };
      }
      if (
        data?.success !== true ||
        (data.errors !== undefined && (!Array.isArray(data.errors) || data.errors.length))
      ) {
        if (trace) trace.reason ??= 'unsuccessful';
        return { status: 502 };
      }
      const tokens = data.result?.usage?.total_tokens;
      if (trace && Number.isSafeInteger(tokens) && tokens >= 0) trace.totalTokens = tokens;
      const outputText = extractText(data.result, task === 'commentary', trace);
      if (trace) trace.shape = outputText.shape;
      if ('reason' in outputText) {
        if (trace) trace.reason = outputText.reason;
        return { status: 502 };
      }
      return {
        status: 200,
        text: outputText.text,
        tokens: Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : undefined,
      };
    },
  };
}
type Limits = Record<Task, number>;
function limitsForUnits(units: number): Limits {
  const n = Number.isSafeInteger(units) && units >= 1 && units <= 10000 ? units : NaN;
  return { commentary: 4 * n, ask: 2 * n, summary: n };
}

// The CLI and all gateways must apply the same caps to the same UTC ledger.
export function generationLimits(env: NodeJS.ProcessEnv): Limits {
  const caps = limitsForUnits(Number(env.AI_GENERATION_UNITS ?? 2));
  if (!Number.isFinite(caps.ask)) return caps;
  for (const task of Object.keys(caps) as Task[]) {
    const raw = env['AI_' + task.toUpperCase() + '_DAILY_LIMIT'];
    if (raw !== undefined) caps[task] = /^\d+$/.test(raw) ? Number(raw) : NaN;
  }
  return caps;
}

export class Generation {
  private busy = { ask: 0, summary: 0, commentary: 0 };
  readonly counts = { ask: 0, commentary: 0, summary: 0, errors: 0, tokens: 0 };
  constructor(
    readonly pool: Pool,
    readonly provider: Provider,
    private daily: number | Limits = 20,
    private timeout = 4000,
  ) {}
  async call(task: Task, input: string, trace?: Diagnostic, factIds?: string[]) {
    const prompt = promptVersion(task) + '\n' + input;
    const format = responseFormat(task, factIds);
    const reserve =
      Buffer.byteLength(prompt) +
      (format ? Buffer.byteLength(JSON.stringify(format)) : 0) +
      256 +
      output[task];
    const cap = (typeof this.daily === 'number' ? limitsForUnits(this.daily) : this.daily)[task];
    if (reserve > 4096 || !Number.isSafeInteger(cap) || cap < 0 || cap > 40000) {
      if (trace) trace.reason = reserve > 4096 ? 'input_limit' : 'units';
      return { status: 503 };
    }
    // ON CONFLICT guards updates only. Never insert the first call for a disabled lane.
    if (cap === 0) {
      if (trace) trace.reason = 'budget';
      return { status: 503 };
    }
    const issue = this.provider.configurationIssue?.(task);
    if (issue) {
      if (trace) trace.reason = issue;
      return { status: 503 };
    }
    if (this.busy[task] >= (task === 'ask' ? 3 : 1)) {
      if (trace) trace.reason = 'busy';
      return { status: 429 };
    }
    this.busy[task]++;
    try {
      const ok = await transaction(this.pool, async (db) => {
        const gate = await db.query(
          'SELECT cooldown<=clock_timestamp() AS ok FROM ai_control FOR UPDATE',
        );
        if (!gate.rows[0]?.ok) {
          if (trace) trace.reason = gate.rows[0] ? 'cooldown' : 'database';
          return false;
        }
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
      if (!ok) {
        if (trace) trace.reason ??= 'budget';
        return { status: 503 };
      }
      this.counts[task]++;
      const controller = new AbortController();
      let timer: NodeJS.Timeout | undefined;
      let response: Reply;
      try {
        response = await Promise.race([
          this.provider.run(task, prompt, controller.signal, trace, factIds),
          new Promise<Reply>((resolve) => {
            timer = setTimeout(() => {
              // Reading an optional error code must not undo an observed rate limit.
              if (trace) trace.reason ??= 'deadline';
              resolve({ status: trace?.httpStatus === 429 ? 429 : 504 });
              controller.abort();
            }, this.timeout);
          }),
        ]);
      } catch (error) {
        if (trace) trace.reason ??= networkReason(error);
        throw error;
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
      if (trace) trace.reason ??= 'database';
      this.counts.errors++;
      return { status: 503 };
    } finally {
      this.busy[task]--;
    }
  }
}
