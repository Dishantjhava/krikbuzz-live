import { Pool } from 'pg';
import { localConfig } from '../server/database.ts';
import {
  Generation,
  workersAI,
  models,
  stages,
  type Diagnostic,
  type Task,
} from '../server/generation.ts';
import { lineTask } from '../server/commentary.ts';
import { askTask, battingOrder, interpret } from '../server/ask.ts';
import { summaryTask } from '../server/recaps.ts';
import { deliver, newMatch } from '../shared/scoring.ts';
import type { Match } from '../shared/cricket.ts';

function askFixture(match: Match) {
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
  return askTask(question, current, parsed, order);
}

function openLocal() {
  const pool = new Pool({ connectionString: localConfig().url, connectionTimeoutMillis: 4000 });
  pool.on('error', () => {
    process.exitCode = 1;
  });
  const ai = new Generation(
    pool,
    workersAI(process.env),
    Number(process.env.AI_GENERATION_UNITS ?? 20),
  );
  return { ai, close: () => pool.end() };
}

export async function runSmoke(
  args: string[],
  open = openLocal,
  write: (s: string) => void = console.log,
) {
  if (args[0] !== '--confirmed-free' || args.length > 2) return false;
  const all: Task[] = ['commentary', 'ask', 'summary'];
  const tasks = args.length === 1 ? all : all.filter((task) => args[1] === '--task=' + task);
  if (!tasks.length) return false;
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
      let verdict: 'unavailable' | 'rejected' | 'validated' = 'unavailable';
      try {
        const spec = task === 'ask' ? askFixture(match) : specs[task];
        if (!spec) {
          trace.reason = 'smoke_expectation_mismatch';
        } else {
          session ??= open();
          const response = await session.ai.call(
            task,
            spec.prompt,
            trace,
            'factIds' in spec ? spec.factIds : undefined,
          );
          if (response.text) {
            if ('check' in spec) {
              const result = spec.check(response.text);
              trace.reason = result.ok ? 'accepted' : result.reason;
            } else {
              trace.reason = spec.validate(response.text) ? 'accepted' : 'content_rejected';
            }
            verdict = trace.reason === 'accepted' ? 'validated' : 'rejected';
          }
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
          stage: stages[reason],
          reason,
          httpStatus: trace.httpStatus,
          cloudflareCode: trace.cloudflareCode,
          shape: trace.shape,
          ...trace.completion,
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
