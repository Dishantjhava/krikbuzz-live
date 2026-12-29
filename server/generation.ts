import { credentialIssue } from './credentials.ts';
import type { Pool } from 'pg';
import { responseFormat } from './ai-schema.ts';
import { transaction } from './database.ts';
import { extractText, parseUnambiguous, type TextShape, type Completion } from './ai-text.ts';
export const models = {
  commentary: '@cf/ibm-granite/granite-4.0-h-micro',
  ask: '@cf/google/gemma-4-26b-a4b-it',
  summary: '@cf/google/gemma-4-26b-a4b-it',
};
export type Task = keyof typeof models;
const defaults = { commentary: 4000, ask: 6000, summary: 8000 };

// Runtime waits must fit the worker lease and leave time for the browser fallback.
export function parseTimeout(raw: string, maximum = 8000) {
  if (!/^[1-9]\d{3,4}$/.test(raw)) return null;
  const value = Number(raw);
  return value <= maximum ? value : null;
}
export function runtimeTimeout(env: NodeJS.ProcessEnv, task: Task) {
  const raw = env['AI_' + task.toUpperCase() + '_TIMEOUT_MS'];
  return raw === undefined ? defaults[task] : parseTimeout(raw);
}
export function promptVersion(task: Task) {
  if (task === 'ask') return 'ask-v2';
  return task === 'commentary' ? 'commentary-v2' : 'scorebook-v1';
}
const output = { commentary: 48, ask: 120, summary: 220 };
export type Reply = { status: number; text?: string; tokens?: number };
// Local to one attempt. Only constant categories and validated numbers
// cross this boundary. HTTP responses to fans never include this object.
export const stages = {
  settings: 'configuration',
  model: 'configuration',
  account: 'configuration',
  credential: 'configuration',
  units: 'configuration',
  timeout_config: 'configuration',
  input_limit: 'admission',
  invalid_input: 'admission',
  expired: 'local',
  busy: 'admission',
  database: 'admission',
  budget: 'admission',
  cooldown: 'admission',
  ordinary: 'admission',
  paced: 'admission',
  dns: 'transport',
  tls: 'transport',
  transport_error: 'transport',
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
  summaryHint?: 'mentions_unique_items' | 'mentions_item_bounds' | 'mentions_schema';
  shape?: TextShape;
  completion?: Completion;
  totalTokens?: number;
  timeoutMs?: number | null;
  admissionMs?: number;
  headersMs?: number;
  bodyMs?: number;
  validationMs?: number;
  reserved?: boolean | null;
  deadlinePhase?: 'before_headers' | 'body' | 'processing';
  networkError?: 'dns' | 'tls' | 'connection' | 'unknown';
};

function networkReason(error: unknown, trace: Diagnostic) {
  const e = error as { cause?: { code?: unknown }; code?: unknown } | undefined;
  const code = e?.cause?.code ?? e?.code;
  const name = typeof code === 'string' ? code : '';
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(name)) return (trace.networkError = 'dns');
  if (
    /^(ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_VERIFY_|UNABLE_TO_GET_ISSUER_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN)/.test(
      name,
    )
  )
    return (trace.networkError = 'tls');
  if (
    [
      'ECONNREFUSED',
      'ECONNRESET',
      'ENETUNREACH',
      'EHOSTUNREACH',
      'ETIMEDOUT',
      'EPIPE',
      'UND_ERR_SOCKET',
      'UND_ERR_CONNECT_TIMEOUT',
    ].includes(name)
  )
    return (trace.networkError = 'connection');
  trace.networkError = 'unknown';
  return 'transport_error';
}

// Bound decoded bytes even for chunked or compressed responses.
async function readBody(res: Response, signal: AbortSignal, trace?: Diagnostic) {
  const started = performance.now();
  const record = () => {
    if (trace) trace.bodyMs ??= performance.now() - started;
  };
  const reader = res.body?.getReader();
  let length = 0,
    raw = '';
  const decoder = new TextDecoder();
  if (reader) {
    const cancel = () => {
      record();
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
      record();
      signal.removeEventListener('abort', cancel);
      reader.releaseLock();
    }
  }
  const body = parseUnambiguous(raw + decoder.decode()) as {
    success?: unknown;
    errors?: unknown;
    result?: { usage?: { total_tokens?: number } };
  } | null;
  const code = Array.isArray(body?.errors) ? body.errors[0]?.code : undefined;
  if (trace && Number.isSafeInteger(code) && code >= 0) trace.cloudflareCode = code;
  return body;
}
export function configurationIssue(env: NodeJS.ProcessEnv, task: Task) {
  if (runtimeTimeout(env, task) === null) return 'timeout_config';
  const model = env['AI_' + task.toUpperCase() + '_MODEL'] ?? models[task];
  if (model !== models[task]) return 'model';
  return credentialIssue(env);
}
export type Provider = {
  timeoutMs?: (task: Task) => number | null;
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
    timeoutMs: (task) => runtimeTimeout(env, task),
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
      const start = performance.now();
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
                  ...(task === 'ask' ? { temperature: 0, seed: 42 } : {}),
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
      if (trace) {
        trace.headersMs = performance.now() - start;
        trace.httpStatus = res.status || null;
      }
      if (res.status !== 200) {
        if (trace) {
          trace.reason = 'http_error';
          // An unreadable error body must not erase the known HTTP error.
          const body = await readBody(res, signal, trace).catch(() => undefined);
          if (task === 'summary' && res.status === 400 && Array.isArray(body?.errors)) {
            // A keyword mention is a diagnostic clue, never proof of the cause.
            const message = body.errors[0]?.message;
            if (typeof message === 'string') {
              if (/\buniqueItems\b/i.test(message)) trace.summaryHint = 'mentions_unique_items';
              else if (/\b(?:minItems|maxItems)\b/i.test(message))
                trace.summaryHint = 'mentions_item_bounds';
              else if (/\b(?:json_schema|response_format|JSON schema)\b/i.test(message))
                trace.summaryHint = 'mentions_schema';
            }
          }
        } else await res.body?.cancel();
        return { status: res.status };
      }
      let data;
      try {
        data = await readBody(res, signal, trace);
      } catch (error) {
        if (trace && !signal.aborted)
          trace.reason ??=
            error instanceof SyntaxError ? 'invalid_json' : networkReason(error, trace);
        return { status: 502 };
      }
      if (
        data?.success !== true ||
        (data.errors !== undefined && (!Array.isArray(data.errors) || data.errors.length))
      ) {
        if (trace) trace.reason ??= 'unsuccessful';
        return { status: 502 };
      }
      const total = data.result?.usage?.total_tokens;
      const tokens =
        total !== undefined && Number.isSafeInteger(total) && total >= 0 ? total : undefined;
      if (trace && tokens !== undefined) trace.totalTokens = tokens;
      const outputText = extractText(data.result, task === 'commentary', trace);
      if (trace) trace.shape = outputText.shape;
      if ('reason' in outputText) {
        if (trace) trace.reason = outputText.reason;
        return { status: 502 };
      }
      return {
        status: 200,
        text: outputText.text,
        tokens,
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
  const rawUnits = env.AI_GENERATION_UNITS ?? '2';
  const caps = limitsForUnits(/^\d+$/.test(rawUnits) ? Number(rawUnits) : NaN);
  if (!Number.isFinite(caps.ask)) return caps;
  for (const task of Object.keys(caps) as Task[]) {
    const raw = env['AI_' + task.toUpperCase() + '_DAILY_LIMIT'];
    if (raw !== undefined) caps[task] = /^\d+$/.test(raw) ? Number(raw) : NaN;
  }
  if (!['every', 'highlights'].includes(env.AI_COMMENTARY_MODE ?? 'every')) caps.commentary = NaN;
  return caps;
}

type Reason = keyof typeof stages;
type WorkerClaim = { match_id: string; seq: string; claim: string };
class LostClaim extends Error {}
type Spec = {
  prompt: string;
  factIds?: string[];
  check: (text: string) => { ok: true; value: unknown } | { ok: false; reason: Reason };
};
type Reasons = Partial<Record<Reason, number>>;
function metrics() {
  return {
    reserved: 0,
    http200: 0,
    validated: 0,
    rejected: {} as Reasons,
    unavailable: {} as Reasons,
    fallback: {} as Reasons,
  };
}
function count(byReason: Reasons, reason: Reason, n = 1) {
  byReason[reason] = (byReason[reason] ?? 0) + n;
}

export class Generation {
  readonly metrics = { ask: metrics(), commentary: metrics(), summary: metrics() };
  private busy = { ask: 0, summary: 0, commentary: 0 };
  readonly counts = { ask: 0, commentary: 0, summary: 0, errors: 0, tokens: 0 };
  constructor(
    readonly pool: Pool,
    readonly provider: Provider,
    private daily: number | Limits = 2,
    private timeout?: number,
  ) {}
  fallback(task: Task, reason: Reason = 'internal', n = 1) {
    count(this.metrics[task].fallback, reason, n);
  }
  async generate(
    task: Task,
    spec: Spec,
    trace: Diagnostic,
    paceHighlight = false,
    worker?: WorkerClaim,
  ) {
    const entered = performance.now();
    const response = await this.call(task, spec.prompt, trace, spec.factIds, paceHighlight, worker);
    trace.admissionMs ??= performance.now() - entered;
    const m = this.metrics[task];
    if (trace.httpStatus === 200) m.http200++;
    if (!response.text) {
      count(m.unavailable, trace.reason ?? 'internal');
      return { verdict: 'unavailable', status: response.status } as const;
    }
    const validationStart = performance.now();
    const checked = spec.check(response.text);
    trace.validationMs = performance.now() - validationStart;
    if (!checked.ok) {
      trace.reason = checked.reason;
      count(m.rejected, checked.reason);
      return { verdict: 'rejected', status: response.status } as const;
    }
    trace.reason = 'accepted';
    m.validated++;
    return { verdict: 'validated', value: checked.value, status: response.status } as const;
  }
  async call(
    task: Task,
    input: string,
    trace?: Diagnostic,
    factIds?: string[],
    paceHighlight = false,
    worker?: WorkerClaim,
  ) {
    const admissionStart = performance.now();
    // Tests may inject short deadlines. Only the guarded CLI supplies an override
    // in normal use. Provider configuration must still be valid.
    const timeout =
      this.timeout ?? (this.provider.timeoutMs ? this.provider.timeoutMs(task) : defaults[task]);
    if (trace) trace.timeoutMs = timeout;
    if (timeout === null || !Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 15000) {
      if (trace) trace.reason = 'timeout_config';
      return { status: 503 };
    }
    if (
      !input.trim() ||
      (task === 'summary' &&
        (!factIds ||
          factIds.length < 3 ||
          new Set(factIds).size !== factIds.length ||
          factIds.some((id) => !id.trim())))
    ) {
      if (trace) trace.reason = 'invalid_input';
      return { status: 503 };
    }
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
        const paced = paceHighlight && task === 'commentary';
        const gate = await db.query(
          'SELECT cooldown<=clock_timestamp() AS ok, next_highlight<=clock_timestamp() AS due FROM ai_control FOR UPDATE',
        );
        if (!gate.rows[0]?.ok) {
          if (trace) trace.reason = gate.rows[0] ? 'cooldown' : 'database';
          return false;
        }
        if (paced && !gate.rows[0].due) {
          if (trace) trace.reason = 'paced';
          return false;
        }
        const reserved = !!(
          await db.query(
            `INSERT INTO ai_usage(day,task,reserved,calls)
     VALUES((clock_timestamp() AT TIME ZONE 'UTC')::date,$1,$2,1)
     ON CONFLICT(day,task) DO UPDATE SET reserved=ai_usage.reserved+$2,calls=ai_usage.calls+1
     WHERE ai_usage.calls<$3 AND ai_usage.reserved+$2<=$3*4096`,
            [task, reserve, cap],
          )
        ).rowCount;
        // The control row remains locked until both changes commit. No provider I/O here.
        if (paced && reserved)
          await db.query(
            "UPDATE ai_control SET next_highlight=clock_timestamp()+interval '60 seconds'",
          );
        if (reserved && worker) {
          // Record the admitted prompt version with the debit. Expiry before
          // this fence rolls back the debit. Renew only the current lease.
          const marked = await db.query(
            `UPDATE ai_work SET version=$5,available_at=clock_timestamp()+interval '12 seconds'
             WHERE match_id=$1 AND task=$2 AND seq=$3 AND claim=$4 AND state='pending'
             AND version IS NULL AND available_at>clock_timestamp()`,
            [worker.match_id, task, worker.seq, worker.claim, promptVersion(task)],
          );
          if (!marked.rowCount) throw new LostClaim();
        }
        // If COMMIT loses its connection the reservation outcome is unknown.
        if (trace && reserved) trace.reserved = null;
        return reserved;
      });
      if (!ok) {
        if (trace) trace.reason ??= 'budget';
        return { status: 503 };
      }
      this.counts[task]++;
      if (trace) {
        trace.reserved = true;
        trace.admissionMs = performance.now() - admissionStart;
      }
      this.metrics[task].reserved++;
      const controller = new AbortController();
      const started = performance.now();
      const transport: Diagnostic = { httpStatus: null };
      const expire = (): Reply => {
        // Reading an optional error code must not undo an observed rate limit.
        if (transport.reason !== 'http_error') transport.reason = 'deadline';
        transport.deadlinePhase =
          transport.headersMs === undefined
            ? 'before_headers'
            : transport.bodyMs === undefined
              ? 'body'
              : 'processing';
        controller.abort();
        return { status: transport.httpStatus === 429 ? 429 : 504 };
      };
      let timer: NodeJS.Timeout | undefined;
      let response: Reply;
      try {
        const deadline = new Promise<Reply>((resolve) => {
          timer = setTimeout(() => resolve(expire()), timeout);
        });
        response = await Promise.race([
          deadline,
          this.provider.run(task, prompt, controller.signal, transport, factIds),
        ]);
        // Synchronous decoding cannot be preempted by a JS timer.
        if (!controller.signal.aborted && performance.now() - started >= timeout)
          response = expire();
      } catch (error) {
        transport.reason ??= networkReason(error, transport);
        throw error;
      } finally {
        clearTimeout(timer);
        // A provider ignoring cancellation can only change its own private trace.
        if (trace) Object.assign(trace, transport);
      }
      this.counts.tokens += response.tokens ?? 0;
      if (response.status === 429)
        await this.pool.query(
          "UPDATE ai_control SET cooldown=clock_timestamp()+interval '60 seconds'",
        );
      if (response.status !== 200 || !response.text) {
        if (trace) trace.reason ??= response.status === 200 ? 'missing_text' : 'http_error';
        this.counts.errors++;
        return { status: 503 };
      }
      return response;
    } catch (error) {
      if (trace) trace.reason ??= error instanceof LostClaim ? 'expired' : 'database';
      this.counts.errors++;
      return { status: 503 };
    } finally {
      this.busy[task]--;
    }
  }
}
