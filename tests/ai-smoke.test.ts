import { it, expect, vi } from 'vitest';
import * as ask from '../server/ask.ts';
import type { Pool } from 'pg';
import { runSmoke } from '../scripts/ai.ts';
import { tools } from '../server/ai-schema.ts';
import { Generation, models, workersAI, type Task } from '../server/generation.ts';

const guard = '--confirmed-free';
const single = [guard, '--task=commentary'];
const canary = 'private-fixture-value';
const success = (result: unknown) =>
  Response.json({ success: true, result, errors: [], messages: [{ message: canary }] });
const line = async () => success({ response: 'Four!' });
const choices = (content: string) =>
  success({ choices: [{ message: { role: 'assistant', content } }], usage: null });

type Options = {
  env?: NodeJS.ProcessEnv;
  blocked?: 'cooldown' | 'database' | 'budget';
  noToken?: boolean;
  timeout?: number;
  units?: number;
};
// Exercise the real transaction and provider adapter with neither a database nor a network.
async function check(fake: typeof fetch, options: Options = {}, args = [guard]) {
  const attempts: Task[] = [],
    reservations: Task[] = [],
    lines: string[] = [];
  let opened = 0,
    closed = 0,
    cooldown = false;
  const client = {
    async query(sql: string, values: unknown[] = []) {
      if (sql.includes('SELECT cooldown'))
        return { rows: [{ ok: options.blocked !== 'cooldown' }] };
      if (sql.includes('INSERT INTO ai_usage')) {
        if (options.blocked === 'budget') return { rowCount: 0 };
        reservations.push(values[0] as Task);
        return { rowCount: 1 };
      }
      if (sql.includes('UPDATE ai_control')) cooldown = true;
      return { rows: [] };
    },
    release() {},
  };
  const pool = {
    connect: async () => {
      if (options.blocked === 'database') throw Error(canary);
      return client;
    },
    query: client.query,
  } as unknown as Pool;
  const ok = await runSmoke(
    args,
    (override?: number) => {
      opened++;
      const provider = workersAI(
        {
          CLOUDFLARE_ACCOUNT_ID: '0'.repeat(32),
          CLOUDFLARE_API_TOKEN: options.noToken ? '' : canary,
          ...options.env,
        },
        async (...a) => {
          attempts.push(reservations.at(-1)!);
          return fake(...a);
        },
      );
      return {
        ai: new Generation(pool, provider, options.units ?? 2, override ?? options.timeout),
        close: async () => {
          closed++;
        },
      };
    },
    (s) => lines.push(s),
  );
  expect(closed).toBe(opened);
  for (const s of lines) {
    expect(s.includes(canary)).toBe(false);
    expect(
      Object.keys(JSON.parse(s)).every((k) =>
        [
          'task',
          'model',
          'verdict',
          'stage',
          'reason',
          'httpStatus',
          'cloudflareCode',
          'summaryHint',
          'shape',
          'hasFinalText',
          'finishReason',
          'toolCallPresent',
          'refusalPresent',
          'totalTokens',
          'latencyMs',
          'timeoutMs',
          'admissionMs',
          'headersMs',
          'bodyMs',
          'validationMs',
          'reserved',
          'deadlineExpired',
          'deadlinePhase',
          'networkError',
          'rateLimited',
          'expectedOperation',
          'observedOperation',
          'expectedInnings',
          'observedInnings',
        ].includes(k),
      ),
    ).toBe(true);
  }
  return { ok, opened, cooldown, attempts, reservations, rows: lines.map((s) => JSON.parse(s)) };
}
it('rejects missing, extra, duplicate and unknown flags before even opening the budget', async () => {
  for (const args of [
    [],
    single.slice(1),
    [guard, '--unknown'],
    [guard, '--task='],
    [guard, '--task=unknown'],
    [guard, '--task=ASK'],
    [guard, '--task=summary', '--task=ask'],
    [guard, '--task=ask', '--task=ask'],
    ['--task=summary', guard],
    [guard, guard],
    [...single, guard],
    [guard, '--timeout-ms=15000'],
    [...single, '--timeout-ms=5000', '--timeout-ms=4000'],
    ...[
      '',
      '0',
      '-1',
      '999',
      '15001',
      '2.5',
      '5e3',
      ' 5000',
      '+5000',
      '0x1000',
      '5000ms',
      '05000',
    ].map((v) => [...single, '--timeout-ms=' + v]),
  ]) {
    const r = await check(line, {}, args);
    expect(r).toMatchObject({ ok: false, opened: 0, attempts: [], reservations: [], rows: [] });
  }
});
it('rejects invalid runtime deadlines before admission even with a diagnostic override', async () => {
  for (const raw of [
    '',
    '0',
    '-1',
    '999',
    '8001',
    '2.5',
    '5e3',
    ' 5000',
    '+5000',
    '0x1000',
    '5000ms',
    '05000',
  ]) {
    const r = await check(line, { env: { AI_COMMENTARY_TIMEOUT_MS: raw } }, [
      ...single,
      '--timeout-ms=15000',
    ]);
    expect(r).toMatchObject({
      ok: false,
      reservations: [],
      attempts: [],
      rows: [{ stage: 'configuration', reason: 'timeout_config' }],
    });
  }
});

it.each([
  ['commentary', 3900, undefined, true],
  ['commentary', 4100, undefined, false],
  ['ask', 5000, undefined, true],
  ['summary', 7900, undefined, true],
  ['ask', 7000, undefined, false],
  ['ask', 7000, 15000, true],
  ['ask', 15010, 15000, false],
] as const)('bounds %s after %i ms with override %s', async (task, delay, override, accepted) => {
  vi.useFakeTimers();
  try {
    let cancelled = 0;
    const args = [guard, '--task=' + task];
    if (override) args.push('--timeout-ms=' + override);
    const pending = check(
      async (_, init) => {
        init!.signal!.addEventListener('abort', () => cancelled++);
        await new Promise((resolve) => setTimeout(resolve, delay));
        if (task === 'commentary') return line();
        if (task === 'ask') return choices('{"tool":"leader","innings":1}');
        return recap(JSON.parse(String(init!.body)).messages[0].content);
      },
      {},
      args,
    );
    await vi.advanceTimersByTimeAsync(16000);
    const result = await pending;
    expect(result).toMatchObject({
      ok: accepted,
      attempts: [task],
      reservations: [task],
      rows: [
        {
          reason: accepted ? 'accepted' : 'deadline',
          reserved: true,
          deadlineExpired: !accepted,
          timeoutMs: override ?? { ask: 6000, summary: 8000, commentary: 4000 }[task],
          admissionMs: 0,
          headersMs: accepted ? delay : null,
          bodyMs: accepted ? 0 : null,
          deadlinePhase: accepted ? null : 'before_headers',
          validationMs: accepted ? 0 : null,
        },
      ],
    });
    expect(cancelled).toBe(accepted ? 0 : 1);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('uses a configured task deadline across both header and body waits', async () => {
  vi.useFakeTimers();
  try {
    let cancelled = 0;
    const pending = check(
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 900));
        return new Response(
          new ReadableStream({
            cancel() {
              cancelled++;
            },
          }),
        );
      },
      { env: { AI_ASK_TIMEOUT_MS: '1000' } },
      [guard, '--task=ask'],
    );
    await vi.advanceTimersByTimeAsync(4100);
    expect(await pending).toMatchObject({
      ok: false,
      attempts: ['ask'],
      reservations: ['ask'],
      rows: [
        {
          reason: 'deadline',
          latencyMs: 1000,
          httpStatus: 200,
          headersMs: 900,
          bodyMs: 100,
          deadlineExpired: true,
          deadlinePhase: 'body',
          reserved: true,
          validationMs: null,
        },
      ],
    });
    expect(cancelled).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});
it.each(['commentary', 'ask', 'summary'] as const)(
  'admits only the selected %s smoke',
  async (task) => {
    const args = [guard, '--task=' + task];
    const result = await check(
      async (url, init) => {
        if (!String(url).endsWith('/ai/run/' + models[task])) throw Error(canary);
        const prompt = JSON.parse(String(init!.body)).messages[0].content;
        if (task === 'commentary') return choices('Four runs!');
        if (task === 'ask') return choices(JSON.stringify({ tool: 'leader', innings: 1 }));
        return recap(prompt);
      },
      {},
      args,
    );
    expect(result).toMatchObject({
      ok: true,
      opened: 1,
      reservations: [task],
      attempts: [task],
      rows: [
        {
          task,
          model: models[task],
          verdict: 'validated',
          stage: 'validation',
          reason: 'accepted',
        },
      ],
    });
    const rejected = await check(async () => choices(canary), {}, args);
    expect(rejected).toMatchObject({
      ok: false,
      reservations: [task],
      attempts: [task],
      rows: [{ task, verdict: 'rejected', stage: 'validation' }],
    });
    for (const blocked of ['budget', 'cooldown'] as const) {
      const denied = await check(line, { blocked }, args);
      expect(denied).toMatchObject({
        ok: false,
        reservations: [],
        attempts: [],
        rows: [{ task, verdict: 'unavailable', reason: blocked }],
      });
    }
    const limited = await check(async () => new Response(null, { status: 429 }), {}, args);
    expect(limited).toMatchObject({
      ok: false,
      cooldown: true,
      reservations: [task],
      attempts: [task],
      rows: [{ task, verdict: 'unavailable', httpStatus: 429 }],
    });
  },
);

function recap(prompt: string) {
  const facts = JSON.parse(prompt.split('Facts ')[1]!);
  return choices(
    JSON.stringify({ ids: facts.slice(0, 3).map((f: { id: string }) => f.id), style: 'short' }),
  );
}

it('keeps ordered default tasks, both documented model outputs and optional metadata', async () => {
  let n = 0;
  const result = await check(async (_, init) => {
    const input = JSON.parse(String(init!.body));
    if (++n === 1) return success({ response: 'Four!', usage: { total_tokens: 9 } });
    if (n === 2) return choices(JSON.stringify({ tool: 'leader', innings: 1 }));
    return recap(input.messages[0].content);
  });
  expect(result.ok).toBe(true);
  expect(result.attempts).toEqual(['commentary', 'ask', 'summary']);
  expect(result.reservations).toEqual(result.attempts);
  expect(result.rows.map((r) => r.shape)).toEqual(['response', 'choices', 'choices']);
  expect(result.rows.every((r) => r.verdict === 'validated' && r.httpStatus === 200)).toBe(true);
  const one = await check(line, {}, single);
  expect(one.ok).toBe(true);
  expect(one.attempts).toEqual(['commentary']);
});
it('distinguishes configuration and database errors, exhausted budget and active cooldown', async () => {
  for (const blocked of ['database', 'budget', 'cooldown'] as const) {
    const r = await check(line, { blocked });
    expect(r).toMatchObject({
      ok: false,
      attempts: [],
      reservations: [],
      rows: [{ stage: 'admission', reason: blocked, httpStatus: null }],
    });
  }
  const missing = await check(line, { noToken: true });
  expect(missing).toMatchObject({
    ok: false,
    attempts: [],
    reservations: [],
    rows: [{ reason: 'credential', httpStatus: null }],
  });
  const invalid = await check(line, { units: 0 });
  expect(invalid).toMatchObject({
    ok: false,
    attempts: [],
    reservations: [],
    rows: [{ reason: 'units' }],
  });
  const lines: string[] = [];
  expect(
    await runSmoke(
      single,
      () => {
        throw Error(canary);
      },
      (s) => lines.push(s),
    ),
  ).toBe(false);
  expect(lines[0]!.includes(canary)).toBe(false);
  expect(JSON.parse(lines[0]!)).toMatchObject({
    stage: 'configuration',
    reason: 'settings',
    httpStatus: null,
  });
});
it.each([400, 401, 403, 429, 500, 503])(
  'preserves HTTP %i, never serializes nested errors or headers',
  async (status) => {
    const r = await check(async () =>
      Response.json(
        {
          success: false,
          errors: [{ code: 1001, message: canary, details: { message: canary } }],
          result: { response: canary },
        },
        { status, headers: { 'X-Private': canary } },
      ),
    );
    expect(r).toMatchObject({
      ok: false,
      attempts: ['commentary'],
      reservations: ['commentary'],
      cooldown: status === 429,
      rows: [
        {
          task: 'commentary',
          verdict: 'unavailable',
          httpStatus: status,
          reason: 'http_error',
          stage: 'provider',
          cloudflareCode: 1001,
        },
      ],
    });
  },
);
it('reports only allowlisted summary error hints and never infers a cause from 8007', async () => {
  for (const [keyword, hint] of [
    ['uniqueItems', 'mentions_unique_items'],
    ['maxItems', 'mentions_item_bounds'],
    ['minItems', 'mentions_item_bounds'],
    ['response_format', 'mentions_schema'],
    ['unrecognized', undefined],
  ] as const) {
    const r = await check(
      async () =>
        Response.json(
          {
            success: false,
            errors: [
              { code: 8007, message: canary + ' ' + keyword, details: { message: 'uniqueItems' } },
            ],
          },
          { status: 400 },
        ),
      {},
      [guard, '--task=summary'],
    );
    expect(r).toMatchObject({
      ok: false,
      reservations: ['summary'],
      attempts: ['summary'],
      cooldown: false,
      rows: [
        {
          verdict: 'unavailable',
          httpStatus: 400,
          cloudflareCode: 8007,
          stage: 'provider',
          reason: 'http_error',
          validationMs: null,
          reserved: true,
          timeoutMs: 8000,
          deadlineExpired: false,
          rateLimited: false,
        },
      ],
    });
    expect(r.rows[0].summaryHint).toBe(hint);
  }
});

it('preserves status 200 on unsuccessful envelopes and ignores non-numeric codes', async () => {
  const r = await check(async () =>
    Response.json({ success: false, result: null, errors: [{ code: 123, message: canary }] }),
  );
  expect(r.rows).toMatchObject([
    { httpStatus: 200, stage: 'envelope', reason: 'unsuccessful', cloudflareCode: 123 },
  ]);
  const bad = await check(async () =>
    Response.json({ success: true, errors: [{ code: canary }], result: { response: 'Four!' } }),
  );
  expect(bad.rows[0].reason).toBe('unsuccessful');
  expect(bad.rows[0].cloudflareCode).toBeUndefined();
  const html = await check(async () => new Response(canary, { status: 502 }));
  expect(html.rows[0]).toMatchObject({ reason: 'http_error', httpStatus: 502 });
});
it('accepts a Granite chat completion through the same grounded single-attempt check', async () => {
  const r = await check(async () => choices('Four!'), {}, single);
  expect(r).toMatchObject({
    ok: true,
    attempts: ['commentary'],
    reservations: ['commentary'],
    rows: [{ shape: 'choices', httpStatus: 200, verdict: 'validated', reason: 'accepted' }],
  });
});
it('rejects conflicting text, malformed choices, refusals and tool activity after one reservation', async () => {
  const message = { role: 'assistant', content: 'Four!' };
  const choice = { index: 0, finish_reason: 'stop', message };
  for (const [reason, result] of [
    ['invalid_choice', { choices: [] }],
    ['invalid_choice', { choices: { 0: choice } }],
    ['invalid_choice', { choices: [null] }],
    ['invalid_choice', { choices: [{ index: 1, message }] }],
    ['invalid_choice', { choices: [choice, choice] }],
    ['invalid_choice', { choices: [{ message: { ...message, role: 'tool' } }] }],
    ['invalid_choice', { response: 'Four!', choices: [{}] }],
    ['missing_text', { choices: [{ message: { content: null } }] }],
    ['missing_text', { choices: [{ message: { content: [{ text: canary }] } }] }],
    ['missing_text', { metadata: { message }, nested: { response: 'Four!' } }],
    ['empty_text', { choices: [{ message: { content: '  ' } }] }],
    ['text_limit', { choices: [{ message: { content: 'x'.repeat(1801) } }] }],
    ['conflicting_text', { response: canary, choices: [choice] }],
    ['tool_call', { choices: [{ message: { tool_calls: [{ name: canary }], content: null } }] }],
    ['tool_call', { response: 'Four!', tool_calls: [{ name: canary }] }],
    ['refusal', { choices: [{ message: { ...message, refusal: canary } }] }],
    ['refusal', { response: 'Four!', refusal: canary }],
    ['tool_call', { choices: [{ message: { ...message, function_call: { name: canary } } }] }],
    ['filtered', { choices: [{ ...choice, finish_reason: 'content_filter' }] }],
    ['truncated', { choices: [{ ...choice, finish_reason: 'length' }] }],
  ] as const) {
    const r = await check(async () => success(result));
    expect(r).toMatchObject({
      ok: false,
      attempts: ['commentary'],
      reservations: ['commentary'],
      rows: [{ httpStatus: 200, stage: 'output', reason, verdict: 'unavailable' }],
    });
  }
  const both = await check(
    async () => success({ response: ' Four! ', choices: [choice] }),
    {},
    single,
  );
  expect(both.rows).toMatchObject([{ shape: 'both', verdict: 'validated' }]);
});

it('requires a successful provider envelope before inspecting a usable choice', async () => {
  const result = { choices: [{ message: { content: 'Four!' } }] };
  for (const body of [
    null,
    [],
    { result },
    { success: 'true', result },
    { success: false, result },
    { success: true, errors: { message: canary }, result },
    { success: true, errors: [{ message: canary }], result },
  ]) {
    const r = await check(async () => Response.json(body));
    expect(r.rows).toMatchObject([{ stage: 'envelope', reason: 'unsuccessful', httpStatus: 200 }]);
    expect(r.rows[0].shape).toBeUndefined();
    expect(r.attempts).toEqual(['commentary']);
  }
});

it('distinguishes invalid JSON, wrong shape, missing and empty text, limits and grounding rejection', async () => {
  for (const [reason, make] of [
    ['invalid_json', () => new Response(canary)],
    ['missing_text', () => success({ choices: [{ message: {} }] })],
    ['unsupported_claim', () => choices('Caught! ' + canary)],
    ['missing_text', () => success({})],
    ['empty_text', () => success({ response: '  ' })],
    ['text_limit', () => success({ response: 'x'.repeat(1801) })],
    ['body_limit', () => success({ response: 'x'.repeat(66000) })],
    ['unsupported_claim', () => success({ response: 'Caught! ' + canary })],
  ] as const) {
    const r = await check(async () => make());
    expect(r).toMatchObject({
      ok: false,
      attempts: ['commentary'],
      reservations: ['commentary'],
      rows: [
        {
          reason,
          httpStatus: 200,
          verdict: reason === 'unsupported_claim' ? 'rejected' : 'unavailable',
        },
      ],
    });
  }
});

it('rejects conflicting duplicate plan fields even with a valid last value', async () => {
  const result = await check(
    async () => choices('{"tool":"score","tool":"leader","innings":1}'),
    {},
    [guard, '--task=ask'],
  );
  expect(result.ok).toBe(false);
});

it.each(['commentary', 'ask', 'summary'] as const)(
  'fails closed for %s on malformed, stalled, limited and exhausted requests',
  async (task) => {
    const args = [guard, '--task=' + task];
    const malformed = await check(
      async () => success({ choices: [{ message: { reasoning_content: canary, content: null } }] }),
      {},
      args,
    );
    expect(malformed).toMatchObject({
      ok: false,
      attempts: [task],
      rows: [{ reason: 'missing_text', httpStatus: 200 }],
    });
    const limited = await check(async () => new Response(null, { status: 429 }), {}, args);
    expect(limited).toMatchObject({
      ok: false,
      cooldown: true,
      attempts: [task],
      rows: [{ reason: 'http_error', httpStatus: 429 }],
    });
    let aborted = false;
    const stalled = await check(
      (_, init) =>
        new Promise((_, reject) =>
          init!.signal!.addEventListener('abort', () => {
            aborted = true;
            reject(Error(canary));
          }),
        ),
      { timeout: 20 },
      args,
    );
    expect(aborted).toBe(true);
    expect(stalled).toMatchObject({ ok: false, attempts: [task], rows: [{ reason: 'deadline' }] });
    expect(await check(line, { blocked: 'budget' }, args)).toMatchObject({
      ok: false,
      reservations: [],
      attempts: [],
      rows: [{ reason: 'budget' }],
    });
  },
);
it('reports only bounded commentary reasons and stops the combined run on rejection', async () => {
  for (const [text, reason] of [
    ['Six!', 'outcome_mismatch'],
    ['Four!\n' + canary, 'unexpected_format'],
    ['Four at 150 km/h ' + canary, 'unsupported_claim'],
    ['Lovely four ' + canary, 'unsupported_phrase'],
    [canary.repeat(10), 'excessive_length'],
  ] as const) {
    const r = await check(async () => choices(text));
    expect(r).toMatchObject({
      ok: false,
      attempts: ['commentary'],
      reservations: ['commentary'],
      rows: [{ shape: 'choices', stage: 'validation', verdict: 'rejected', reason }],
    });
    expect(JSON.stringify(r.rows)).not.toContain(text);
  }
});

it('keeps an observed 429 and shared cooldown even when the diagnostic body stalls', async () => {
  const r = await check(
    async (_, init) =>
      new Response(
        new ReadableStream({
          start(controller) {
            init!.signal!.addEventListener('abort', () => controller.error(Error(canary)));
          },
        }),
        { status: 429 },
      ),
    { timeout: 25 },
  );
  expect(r).toMatchObject({
    ok: false,
    attempts: ['commentary'],
    cooldown: true,
    rows: [{ reason: 'http_error', httpStatus: 429 }],
  });
});

it('reports only allowlisted transport categories and actually measured stages', async () => {
  for (const [code, category] of [
    ['EAI_AGAIN', 'dns'],
    ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'tls'],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'tls'],
    ['ECONNRESET', 'connection'],
    [canary, 'unknown'],
  ]) {
    const result = await check(
      async () => {
        throw new Error(canary, { cause: { code } });
      },
      {},
      single,
    );
    expect(result).toMatchObject({
      attempts: ['commentary'],
      rows: [
        {
          stage: 'transport',
          reserved: true,
          networkError: category,
          headersMs: null,
          bodyMs: null,
          validationMs: null,
          deadlineExpired: false,
        },
      ],
    });
  }
  const denied = await check(line, { blocked: 'budget' }, single);
  expect(denied.rows[0]).toMatchObject({
    reserved: false,
    admissionMs: expect.any(Number),
    headersMs: null,
    bodyMs: null,
    validationMs: null,
    deadlineExpired: false,
  });
  const limited = await check(async () => new Response(canary, { status: 429 }), {}, single);
  expect(limited.rows[0]).toMatchObject({
    reserved: true,
    rateLimited: true,
    headersMs: expect.any(Number),
    bodyMs: expect.any(Number),
    validationMs: null,
  });
  const malformed = await check(
    async () => new Response('{"success":false,"success":true,"result":{"response":"Four!"}}'),
    {},
    single,
  );
  expect(malformed.rows[0]).toMatchObject({
    reason: 'invalid_json',
    reserved: true,
    httpStatus: 200,
    validationMs: null,
  });
});
it('separates DNS, connection and deadline failures without a retry', async () => {
  for (const reason of ['dns', 'connection', 'deadline']) {
    const r = await check(
      async (_, init) => {
        if (reason === 'deadline')
          return new Promise<Response>((_, reject) =>
            init!.signal!.addEventListener('abort', () => reject(Error(canary))),
          );
        throw new Error(canary, {
          cause: { code: reason === 'dns' ? 'ENOTFOUND' : 'ECONNREFUSED' },
        });
      },
      { timeout: 25 },
    );
    expect(r).toMatchObject({
      ok: false,
      attempts: ['commentary'],
      reservations: ['commentary'],
      rows: [{ reason, stage: 'transport', httpStatus: null }],
    });
  }
});
it('sends the full Ask vocabulary with deterministic settings and no oracle hint', async () => {
  let settings, messages;
  const r = await check(
    async (_, init) => {
      const { messages: sent, ...rest } = JSON.parse(String(init!.body));
      messages = sent;
      settings = rest;
      return choices('{"tool":"leader","innings":1}');
    },
    {},
    [guard, '--task=ask'],
  );
  expect(r).toMatchObject({ ok: true, reservations: ['ask'], attempts: ['ask'] });
  expect(settings).toMatchObject({
    temperature: 0,
    seed: 42,
    max_completion_tokens: 120,
    stream: false,
    chat_template_kwargs: { enable_thinking: false },
    response_format: { json_schema: { schema: { properties: { tool: { enum: tools } } } } },
  });
  const question = 'Who is the top scorer?';
  const prompt = (tool: 'leader' | 'score' | 'player') =>
    ask.askTask(
      question,
      1,
      { tool, innings: tool === 'leader' ? 1 : 2, player: tool === 'player' ? canary : undefined },
      ['IND', 'AUS'],
    ).prompt;
  const content = 'ask-v2\n' + prompt('leader');
  expect(JSON.stringify(messages) === JSON.stringify([{ role: 'user', content }])).toBe(true);
  expect(prompt('leader') === prompt('score') && prompt('leader') === prompt('player')).toBe(true);
  expect(tools.every((tool) => content.includes('\n' + tool + ': '))).toBe(true);
  expect(content.split(question).length).toBe(2);
});

it('rejects a wrong scorebook operation and skips the recap', async () => {
  let n = 0;
  const r = await check(async () =>
    ++n === 1 ? line() : choices(JSON.stringify({ tool: 'score', innings: 1 })),
  );
  expect(r.attempts).toEqual(['commentary', 'ask']);
  expect(r.rows[1]).toMatchObject({
    verdict: 'rejected',
    reason: 'wrong_operation',
    expectedOperation: 'leader',
    observedOperation: 'score',
    expectedInnings: 1,
    observedInnings: 1,
    shape: 'choices',
  });
  expect(r.ok).toBe(false);
});

it('distinguishes invalid Ask plans after a completed Gemma response without leaking text', async () => {
  const plan = { tool: 'leader', innings: 1 };
  const json = JSON.stringify(plan);
  for (const [content, reason] of [
    [json, 'accepted'],
    [canary, 'invalid_plan_json'],
    [json + ' ' + canary, 'invalid_plan_json'],
    ['null', 'invalid_structure'],
    [JSON.stringify([plan]), 'invalid_structure'],
    [JSON.stringify({ ...plan, innings: '1' }), 'invalid_structure'],
    [JSON.stringify({ ...plan, innings: 0 }), 'invalid_structure'],
    [JSON.stringify({ ...plan, extra: canary }), 'invalid_structure'],
    [JSON.stringify({ ...plan, tool: canary }), 'unknown_operation'],
    [JSON.stringify({ ...plan, tool: 'score' }), 'wrong_operation'],
    [JSON.stringify({ ...plan, innings: 2 }), 'wrong_innings'],
    [JSON.stringify({ ...plan, player: canary }), 'wrong_player'],
  ] as const) {
    const result = await check(
      async () =>
        success({
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content,
                refusal: null,
                tool_calls: [],
                reasoning_content: canary,
              },
            },
          ],
          usage: { total_tokens: 124 },
        }),
      {},
      [guard, '--task=ask'],
    );
    expect(result).toMatchObject({
      ok: reason === 'accepted',
      attempts: ['ask'],
      reservations: ['ask'],
      rows: [
        {
          task: 'ask',
          stage: 'validation',
          reason,
          verdict: reason === 'accepted' ? 'validated' : 'rejected',
          shape: 'choices',
          httpStatus: 200,
          finishReason: 'stop',
          hasFinalText: true,
          refusalPresent: false,
          toolCallPresent: false,
          totalTokens: 124,
        },
      ],
    });
    const row = result.rows[0];
    if (reason.startsWith('wrong_')) {
      expect(row).toMatchObject({
        expectedOperation: 'leader',
        expectedInnings: 1,
        observedOperation: reason === 'wrong_operation' ? 'score' : 'leader',
        observedInnings: reason === 'wrong_innings' ? 2 : 1,
      });
    } else {
      for (const key of [
        'expectedOperation',
        'observedOperation',
        'expectedInnings',
        'observedInnings',
      ])
        expect(row).not.toHaveProperty(key);
    }
    expect(JSON.stringify(result.rows).includes('Who is the top scorer?')).toBe(false);
  }
});

it('serializes the summary smoke with three bounded choices and all frozen fact IDs', async () => {
  const ids = ['bat', 'over', 'wickets', 'legal', 'score'].map((code) => '1-1-11-' + code);
  let settings,
    validMessage = false;
  const result = await check(
    async (_, init) => {
      const { messages, ...rest } = JSON.parse(String(init!.body));
      settings = rest;
      validMessage =
        messages.length === 1 &&
        messages[0].role === 'user' &&
        messages[0].content.startsWith('scorebook-v1\n');
      return choices(JSON.stringify({ ids: ids.slice(-3), style: 'short' }));
    },
    {},
    [guard, '--task=summary'],
  );
  expect(validMessage).toBe(true);
  expect(settings).toEqual({
    stream: false,
    max_completion_tokens: 220,
    chat_template_kwargs: { enable_thinking: false },
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'innings_recap_v1',
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ids', 'style'],
          properties: {
            ids: { type: 'array', items: { type: 'string', enum: ids }, minItems: 3, maxItems: 3 },
            style: { type: 'string', enum: ['full', 'short'] },
          },
        },
      },
    },
  });
  expect(result).toMatchObject({
    ok: true,
    attempts: ['summary'],
    reservations: ['summary'],
    rows: [{ verdict: 'validated', reason: 'accepted', timeoutMs: 8000, httpStatus: 200 }],
  });
});

it('restricts the summary schema to the frozen facts and never repairs invalid selections', async () => {
  for (const mode of ['valid', 'duplicate', 'unknown', 'two', 'four', 'extra', 'style']) {
    let matched = false;
    const r = await check(
      async (_, init) => {
        const request = JSON.parse(String(init!.body));
        const ids: string[] = JSON.parse(request.messages[0].content.split('Facts ')[1]).map(
          (f: { id: string }) => f.id,
        );
        const schema = request.response_format.json_schema.schema;
        matched = JSON.stringify(schema.properties.ids.items.enum) === JSON.stringify(ids);
        const chosen = ids.slice(0, 3);
        if (mode === 'two') chosen.pop();
        if (mode === 'four') chosen.push(ids[3]!);
        if (mode === 'duplicate') chosen[1] = chosen[0]!;
        if (mode === 'unknown') chosen[1] = canary;
        return choices(
          JSON.stringify({
            ids: chosen,
            style: mode === 'style' ? canary : 'full',
            ...(mode === 'extra' ? { text: canary } : {}),
          }),
        );
      },
      {},
      [guard, '--task=summary'],
    );
    expect(matched).toBe(true);
    expect(r).toMatchObject({
      ok: mode === 'valid',
      attempts: ['summary'],
      reservations: ['summary'],
      rows: [
        mode === 'valid'
          ? { verdict: 'validated', reason: 'accepted' }
          : { verdict: 'rejected', reason: 'content_rejected' },
      ],
    });
  }
});

it('checks the independent Ask expectation before admission and isolates other selectors', async () => {
  const parser = vi.spyOn(ask, 'interpret');
  try {
    for (const mismatch of [
      { tool: 'score', innings: 1 },
      { tool: 'leader', innings: 2 },
      { tool: 'leader', innings: 1, player: canary },
      canary,
    ] as const) {
      parser.mockReturnValueOnce(mismatch);
      const r = await check(line, {}, [guard, '--task=ask']);
      expect(r).toMatchObject({
        ok: false,
        opened: 0,
        attempts: [],
        reservations: [],
        rows: [
          {
            stage: 'local',
            reason: 'smoke_expectation_mismatch',
            verdict: 'unavailable',
            httpStatus: null,
          },
        ],
      });
    }
    parser.mockClear();
    expect((await check(line, {}, single)).ok).toBe(true);
    expect(
      (
        await check(
          async (_, init) => recap(JSON.parse(String(init!.body)).messages[0].content),
          {},
          [guard, '--task=summary'],
        )
      ).ok,
    ).toBe(true);
    expect(parser).not.toHaveBeenCalled();
  } finally {
    parser.mockRestore();
  }
});

it('keeps an Ask refusal at output and invalid envelope JSON at transport decoding', async () => {
  const args = [guard, '--task=ask'];
  const refused = await check(
    async () => success({ choices: [{ message: { content: null, refusal: canary } }] }),
    {},
    args,
  );
  expect(refused).toMatchObject({
    ok: false,
    attempts: ['ask'],
    rows: [{ stage: 'output', reason: 'refusal', refusalPresent: true }],
  });
  const envelope = await check(async () => new Response(canary), {}, args);
  expect(envelope).toMatchObject({
    ok: false,
    attempts: ['ask'],
    rows: [{ stage: 'envelope', reason: 'invalid_json' }],
  });
});

it('uses only final Gemma text and reports bounded completion metadata', async () => {
  for (const [finish_reason, reason] of [
    ['length', 'truncated'],
    ['content_filter', 'filtered'],
    ['tool_calls', 'tool_call'],
    [canary, 'non_text'],
  ] as const) {
    const result = await check(
      async () =>
        success({
          choices: [{ finish_reason, message: { content: canary } }],
          usage: { total_tokens: 128 },
        }),
      {},
      [guard, '--task=summary'],
    );
    expect(result).toMatchObject({
      attempts: ['summary'],
      reservations: ['summary'],
      ok: false,
      rows: [
        {
          finishReason: finish_reason === canary ? 'unknown' : finish_reason,
          reason,
          totalTokens: 128,
          hasFinalText: true,
        },
      ],
    });
  }
  for (const [message, reason] of [
    [{ content: null, reasoning_content: canary }, 'missing_text'],
    [{ content: ' ', reasoning: canary }, 'empty_text'],
    [{ content: null, tool_calls: [{ name: canary }] }, 'tool_call'],
    [{ content: null, refusal: canary }, 'refusal'],
    [{ content: JSON.stringify({ ids: ['a', 'b', 'c'], style: 'short' }) }, 'content_rejected'],
  ] as const) {
    const r = await check(
      async () => success({ choices: [{ message }], usage: { total_tokens: canary } }),
      {},
      [guard, '--task=summary'],
    );
    expect(r).toMatchObject({
      attempts: ['summary'],
      ok: false,
      rows: [
        { reason, toolCallPresent: reason === 'tool_call', refusalPresent: reason === 'refusal' },
      ],
    });
  }
});
it('cancels a stalled Gemma response body once and preserves HTTP errors', async () => {
  for (const status of [200, 503]) {
    let cancelled = 0;
    const r = await check(
      async () =>
        new Response(
          new ReadableStream({
            cancel() {
              cancelled++;
            },
          }),
          { status },
        ),
      { timeout: 40 },
      [guard, '--task=ask'],
    );
    expect(cancelled).toBe(1);
    expect(r).toMatchObject({
      attempts: ['ask'],
      reservations: ['ask'],
      ok: false,
      rows: [{ httpStatus: status, reason: status === 200 ? 'deadline' : 'http_error' }],
    });
  }
});
