import { Pool } from 'pg';
import { localConfig } from '../server/database.ts';
import {
  Generation,
  generationLimits,
  workersAI,
  models,
  parseTimeout,
  stages,
  type Diagnostic,
  type Task,
} from '../server/generation.ts';
import { lineTask } from '../server/commentary.ts';
import { askTask, battingOrder, interpret, type PlanMismatch } from '../server/ask.ts';
import { summaryTask } from '../server/recaps.ts';
import { deliver, newMatch } from '../shared/scoring.ts';
import type { Match } from '../shared/cricket.ts';

const milliseconds = (value?: number) =>
  value === undefined ? null : Math.round(value * 100) / 100;

function askFixture(match: Match, onMismatch: (fields: PlanMismatch) => void) {
  const question = 'Who is the top scorer?';
  const current = match.innings.length;
  const order = battingOrder(match);
  const parsed = interpret(question, current, order);
  // Independent oracle. Refuse to spend on a fixture that no longer tests this intent.
  if (
    typeof parsed === 'string' ||
    parsed.tool !== 'leader' ||
    parsed.innings !== 1 ||
    parsed.player !== undefined
  )
    return;
  return askTask(question, current, parsed, order, onMismatch);
}

function openLocal(timeout?: number) {
  const pool = new Pool({ connectionString: localConfig().url, connectionTimeoutMillis: 4000 });
  pool.on('error', () => {
    process.exitCode = 1;
  });
  const ai = new Generation(pool, workersAI(process.env), generationLimits(process.env), timeout);
  return { ai, close: () => pool.end() };
}

export async function runSmoke(
  args: string[],
  open = openLocal,
  write: (s: string) => void = console.log,
) {
  if (args[0] !== '--confirmed-free' || args.length > 3) return false;
  const all: Task[] = ['commentary', 'ask', 'summary'];
  const tasks = args.length === 1 ? all : all.filter((task) => args[1] === '--task=' + task);
  if (!tasks.length) return false;
  let override: number | undefined;
  if (args.length === 3) {
    const value = args[2]!.match(/^--timeout-ms=(.+)$/)?.[1];
    const ms = value && parseTimeout(value, 15000);
    if (!ms) return false;
    override = ms;
  }
  let session: ReturnType<typeof openLocal> | undefined;
  try {
    const balls = [];
    let match = newMatch();
    for (const value of [4, ...Array<'W'>(10).fill('W')] as const) {
      const next = deliver(match, value, '2026-01-01T00:00:00Z');
      balls.push(next.ball);
      match = next.match;
    }
    const specs = {
      commentary: lineTask(balls[0]!),
      summary: summaryTask({
        matchId: 'demo',
        round: 1,
        innings: 1,
        through: match.seq,
        balls,
        ended: true,
      }),
    };

    for (const task of tasks) {
      const start = performance.now();
      const trace: Diagnostic = { httpStatus: null };
      let mismatch: PlanMismatch | undefined;
      let verdict: 'unavailable' | 'rejected' | 'validated' = 'unavailable';
      try {
        const spec =
          task === 'ask' ? askFixture(match, (fields) => (mismatch = fields)) : specs[task];
        if (!spec) {
          trace.reason = 'smoke_expectation_mismatch';
        } else {
          session ??= open(override);
          verdict = (await session.ai.generate(task, spec, trace)).verdict;
        }
      } catch {
        trace.reason = session ? 'internal' : 'settings';
      }
      const reason = trace.reason ?? 'internal';
      write(
        JSON.stringify({
          task,
          model: models[task],
          verdict,
          latencyMs: Math.round(performance.now() - start),
          timeoutMs: trace.timeoutMs ?? null,
          admissionMs: milliseconds(trace.admissionMs),
          headersMs: milliseconds(trace.headersMs),
          bodyMs: milliseconds(trace.bodyMs),
          validationMs: milliseconds(trace.validationMs),
          reserved: trace.reserved === undefined ? false : trace.reserved,
          deadlineExpired: trace.deadlinePhase !== undefined,
          deadlinePhase: trace.deadlinePhase ?? null,
          networkError: trace.networkError ?? null,
          rateLimited: trace.httpStatus === 429,
          stage: stages[reason],
          reason,
          httpStatus: trace.httpStatus,
          cloudflareCode: trace.cloudflareCode,
          summaryHint: trace.summaryHint,
          shape: trace.shape,
          ...trace.completion,
          ...mismatch,
          totalTokens: trace.totalTokens,
        }),
      );
      if (verdict !== 'validated') return false;
    }
    return true;
  } finally {
    await session?.close();
  }
}
if (import.meta.main && !(await runSmoke(process.argv.slice(2)).catch(() => false)))
  process.exitCode = 1;
