import { Pool } from 'pg';
import { localConfig } from '../server/database.ts';
import { Generation, workersAI, models, type Task } from '../server/generation.ts';
import { lineTask } from '../server/commentary.ts';
import { askTask } from '../server/ask.ts';
import { summaryTask } from '../server/recaps.ts';
import { deliver, newMatch } from '../shared/scoring.ts';

async function smoke() {
  if (process.argv.slice(2).join(' ') !== '--confirmed-free') return false;
  const pool = new Pool({ connectionString: localConfig().url, connectionTimeoutMillis: 4000 });
  pool.on('error', () => {
    process.exitCode = 1;
  });
  try {
    const ai = new Generation(
      pool,
      workersAI(process.env),
      Number(process.env.AI_GENERATION_UNITS ?? 20),
    );
    const balls = [];
    let match = newMatch();
    for (const value of [4, ...Array<'W'>(10).fill('W')] as const) {
      const next = deliver(match, value, '2026-01-01T00:00:00Z');
      balls.push(next.ball);
      match = next.match;
    }
    const specs = {
      commentary: lineTask(balls[0]!),
      ask: askTask('Who is the top scorer?', 1, { tool: 'leader', innings: 1 }),
      summary: summaryTask({
        matchId: 'demo',
        round: 1,
        innings: 1,
        through: match.seq,
        balls,
        ended: true,
      }),
    };
    for (const task of Object.keys(specs) as Task[]) {
      const start = performance.now();
      const { text, tokens } = await ai.call(task, specs[task].prompt);
      const verdict = !text ? 'unavailable' : specs[task].validate(text) ? 'validated' : 'rejected';
      console.log(
        JSON.stringify({
          task,
          model: models[task],
          verdict,
          tokens,
          latencyMs: Math.round(performance.now() - start),
        }),
      );
      if (verdict !== 'validated') return false;
    }
    return true;
  } finally {
    await pool.end();
  }
}
if (!(await smoke().catch(() => false))) process.exitCode = 1;
