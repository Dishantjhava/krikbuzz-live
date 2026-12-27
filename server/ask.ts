import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { teams, type Match } from '../shared/cricket.ts';
import { batting, oversOf, type Book, type Answer, type Focus } from '../shared/book.ts';
import { bookAt } from './book.ts';
import type { Generation } from './generation.ts';

const tools = [
  'leader',
  'player',
  'score',
  'wickets',
  'boundaries',
  'sixes',
  'fours',
  'highestOver',
  'lastOver',
  'lastFour',
  'target',
] as const;
const plan = z.strictObject({
  tool: z.enum(tools),
  innings: z.number().int().min(1).max(2),
  player: z.string().optional(),
});
type Plan = z.infer<typeof plan>;
const battingSide = (i: number) => (i === 1 ? 'India' : 'Australia');
const rules: [Plan['tool'], RegExp][] = [
  [
    'leader',
    /^(?:(?:who (?:is|was) )?(?:the )?(?:top|highest)(?: run)? scorer|who (?:has )?(?:made|scored|got) (?:the )?most runs|sabse (?:zyada|jyada) run kisne banaye|सबसे ज्यादा रन किसने बनाए)$/u,
  ],
  ['score', /^(?:(?:current|live|team) )?score(?: now| so far)?$|^score kya hai$/],
  ['wickets', /^wickets(?: lost| have fallen| fell| down| taken)?$/],
  ['boundaries', /^boundaries(?: have been hit| hit)?$/],
  ['fours', /^fours(?: were hit)?$/],
  ['sixes', /^sixes(?: have been hit| were hit| hit| lage)?$|^kitne chakke lage$/],
  [
    'highestOver',
    /^(?:(?:the )?(?:biggest|most expensive|highest scoring|costliest|best) over|which over (?:was (?:the )?(?:most expensive|costliest|biggest)|(?:had|produced|went for|brought|gave away|yielded) (?:the )?most runs))$/,
  ],
  ['lastOver', /^(?:runs (?:in|from) (?:the )?)?last completed over$/],
  ['lastFour', /^(?:runs (?:in|from) (?:the )?)?last (?:four|4) (?:completed )?overs$/],
  [
    'target',
    /^(?:chase )?target$|^runs (?:needed|required)(?: to win)?$|^runs (?:do|does) australia need(?: to win)?$/,
  ],
];
// Consume the whole question. Only recognized scorebook vocabulary can reach the provider.
export function interpret(question: string, current: number): Plan | string {
  let q = question
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[?？]+$/, '')
    .replace(/\s+/gu, ' ')
    .replace(/’/g, "'")
    .trim();
  if (/speed|fastest|km\/h/.test(q)) return 'The simulator does not measure ball speed.';
  if (/^(?:runs in (?:the )?)?last over$/.test(q)) return 'Do you mean the last completed over?';
  const cost = q.match(/^which over cost (australia|india) the most(?: runs)?$/);
  if (cost) return { tool: 'highestOver', innings: cost[1] === 'india' ? 2 : 1 };
  const player = q.match(
    /^(?:(?:how many (?:runs|balls) did )?([a-z]+(?: [a-z]+)?) (?:score|face|make)|([a-z]+(?: [a-z]+)?)(?:'s)? (?:runs(?: and balls faced)?|balls faced)|(?:runs|balls faced) (?:by|for) ([a-z]+(?: [a-z]+)?))$/,
  );
  if (player && !/^(?:current|live|team) score$/.test(q) && !q.startsWith('most ')) {
    const name = player[1] ?? player[2] ?? player[3]!;
    const people = [...teams.IND.players, ...teams.AUS.players].filter(
      (n) => n.toLowerCase() === name || n.toLowerCase().split(' ').includes(name),
    );
    if (people.length > 1) return 'Please give the full player name.';
    if (people.length)
      return {
        tool: 'player',
        innings: teams.IND.players.some((n) => n === people[0]) ? 1 : 2,
        player: people[0],
      };
  }
  let innings = current;
  const period = q.match(
    / (?:in |for |during )(?:the )?(first innings|second innings|this innings|india|australia)$/,
  );
  if (period) {
    if (period[1] !== 'this innings')
      innings = ['first innings', 'india'].includes(period[1]!) ? 1 : 2;
    q = q.slice(0, -period[0].length);
  }
  q = q
    .replace(/^(?:what is |what was |what's |show me |tell me |how many )/, '')
    .replace(/^the /, '');
  const team = q.match(
    /^(india|australia)(?:'s)? (score|wickets lost|sixes|boundaries|top scorer)$/,
  );
  if (team && !period) {
    innings = team[1] === 'india' ? 1 : 2;
    q = team[2]!;
  }
  for (const [tool, re] of rules) if (re.test(q)) return { tool, innings };
  return 'I can only verify recorded cricket statistics. Try a full batter name, the current score or a completed over.';
}
export function askTask(question: string, current: number, expected: Plan) {
  return {
    prompt:
      'Classify the cricket question. Return only JSON {"tool":"...","innings":1}. Tools ' +
      tools.join(', ') +
      '. For player only include "player" with full name ' +
      (expected.player ?? '') +
      '. India bat in 1, Australia in 2. Cost to a team means their bowling innings. Default innings ' +
      current +
      '. Question ' +
      JSON.stringify(question),
    validate(raw: string) {
      try {
        const p = plan.parse(JSON.parse(raw));
        if (
          p.tool === expected.tool &&
          p.innings === expected.innings &&
          p.player === expected.player
        )
          return p;
      } catch {
        /* untrusted text */
      }
    },
  };
}
export function answerAt(book: Book, p: Plan): Answer {
  const { balls, innings, target } = book,
    side = battingSide(innings),
    end = balls.at(-1);
  if (!end) return { answer: 'No deliveries recorded yet.' };
  function result(answer: string, focus: Focus = { over: end!.over }) {
    return { answer, evidence: { book, focus } };
  }
  const rows = batting(balls),
    groups = oversOf(balls),
    complete = groups.filter((o) => o.complete);
  switch (p.tool) {
    case 'leader':
    case 'player': {
      const leaders = p.player
        ? rows.filter((r) => r.name === p.player)
        : rows.filter((r) => r.runs === rows[0]!.runs);
      if (!leaders.length) return { answer: 'No deliveries recorded for that batter yet.' };
      const first = leaders[0]!;
      return result(
        (!p.player && first.runs === 0 ? 'No batter has scored. ' : '') +
          (!p.player && leaders.length > 1 ? 'Tied leaders · ' : '') +
          leaders
            .map((r) => r.name + ' · ' + r.runs + ' runs from ' + r.balls + ' legal balls')
            .join(', ') +
          '.',
        { over: first.events[0]!.over, player: first.name },
      );
    }
    case 'score':
      return result(
        side +
          ' ' +
          end.score +
          '/' +
          end.wickets +
          ' after ' +
          balls.filter((b) => b.legal).length +
          ' legal balls.',
      );
    case 'wickets':
      return result(side + ' lost ' + end.wickets + ' wickets.');
    case 'target':
      return target === undefined
        ? { answer: 'No chase target yet.' }
        : result(
            'Target ' +
              target +
              '. Australia ' +
              (end.score >= target
                ? 'reached the target.'
                : book.ended
                  ? 'finished ' + (target - end.score) + ' short of the target.'
                  : 'need ' + (target - end.score) + ' more runs.'),
          );
    case 'sixes':
    case 'fours':
    case 'boundaries': {
      const n = balls.filter(
        (b) => (b.outcome === 6 && p.tool !== 'fours') || (b.outcome === 4 && p.tool !== 'sixes'),
      ).length;
      return result(side + ' · ' + n + ' ' + p.tool + '.');
    }
    default: {
      const count = p.tool === 'lastFour' ? 4 : 1;
      if (complete.length < count)
        return { answer: 'Only ' + complete.length + ' complete overs recorded.' };
      const highest = Math.max(...complete.map((o) => o.runs));
      const range =
        p.tool === 'highestOver'
          ? complete.filter((o) => o.runs === highest)
          : complete.slice(-count);
      const n = range.reduce((s, o) => s + o.runs, 0);
      return result(
        (range.length === 1 ? 'Over ' : 'Overs ') +
          range.map((o) => o.over).join(', ') +
          ' · ' +
          (p.tool === 'highestOver' ? highest : n) +
          ' runs' +
          (range.length > 1 && p.tool === 'highestOver' ? ' each' : '') +
          ' including extras.' +
          (!groups.at(-1)!.complete ? ' Partial over excluded.' : ''),
        { over: range[0]!.over, range: range.map((o) => o.over) },
      );
    }
  }
}

export function installAsk(app: FastifyInstance, pool: Pool, ai?: Generation) {
  const cache = new Map<string, { value: Answer; expires: number }>();
  let busy = 0;
  app.post<{ Params: { id: string } }>(
    '/api/matches/:id/ask',
    { bodyLimit: 1024, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const body = z
        .strictObject({ question: z.string().trim().min(2).max(180) })
        .safeParse(req.body);
      const query = z.strictObject({ evidence: z.literal('1').optional() }).safeParse(req.query);
      if (!body.success || !query.success)
        return reply.code(400).send({ error: 'Enter a short match question.' });
      if (req.params.id !== 'demo') return reply.code(404).send({ error: 'Unknown match.' });
      if (busy >= 6) return reply.code(429).send({ error: 'Busy. Try again shortly.' });
      const send = (a: Answer) => (query.data.evidence ? a : { answer: a.answer });
      busy++;
      try {
        const m: Match = (await pool.query("SELECT snapshot FROM matches WHERE id='demo'")).rows[0]
          .snapshot;
        const q = body.data.question,
          current = m.innings.length,
          p = interpret(q, current);
        if (typeof p === 'string') return send({ answer: p });
        if (p.innings > current) return send({ answer: 'That innings has not started yet.' });
        const key = JSON.stringify([m.id, m.round, m.seq, p]),
          hit = cache.get(key);
        if (hit && hit.expires > Date.now()) return send(hit.value);
        let verified = p;
        if (ai) {
          const task = askTask(q, current, p),
            replyAI = await ai.call('ask', task.prompt);
          if (!replyAI.text)
            return reply
              .code(replyAI.status === 429 ? 429 : 503)
              .send({ error: 'Match assistant unavailable. Try again shortly.' });
          const checked = task.validate(replyAI.text);
          if (!checked)
            return send({ answer: 'I could not verify that interpretation. Please rephrase.' });
          verified = checked;
        }
        const result = answerAt(await bookAt(pool, m, verified.innings), verified);
        if (
          !(
            await pool.query(
              "SELECT 1 FROM matches WHERE id='demo' AND (snapshot->>'round')::int=$1",
              [m.round],
            )
          ).rowCount
        )
          return reply.code(409).send({ error: 'The round changed. Ask again.' });
        result.source = ai?.provider.source ?? 'Scorebook';
        if (cache.size >= 64) cache.delete(cache.keys().next().value!);
        cache.set(key, { value: result, expires: Date.now() + 5000 });
        return send(result);
      } catch {
        return reply.code(503).send({ error: 'Scorebook temporarily unavailable.' });
      } finally {
        busy--;
      }
    },
  );
}
