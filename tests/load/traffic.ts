import { randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import { distribution, epoch, round } from './metrics.ts';
import { requireCheck, type Rig } from './day3.ts';
import type { Standing, Board } from '../../shared/standings.ts';
import type { Ball } from '../../shared/cricket.ts';

export type Target = { round: number; innings: number; over: number };
export const key = (t: Target) => [t.round, t.innings, t.over].join('.');
const buckets = ['0-5', '6-10', '11+'];
type Account = { token: string; id: string; name: string };
export class Traffic {
  accounts: Account[] = [];
  times = new Map<string, number[]>();
  accepted = new Map<string, string>();
  bursts: { size: number; elapsedMs: number; requestsPerSec: number }[] = [];
  constructor(readonly r: Rig) {}
  base(i: number) {
    return this.r.address(i).replace('ws:', 'http:') + '/api/';
  }
  // Model separate loopback households. No spoofed headers, synthetic JWTs
  // or disabled authentication. At most ten signups per address per server.
  async signup(count: number) {
    for (let i = 0; i < count; i++) {
      if (i % 10 === 0) {
        requireCheck(os.freemem() > 512 * 1024 ** 2, 'account memory reserve');
        await delay(50);
      }
      const name = 'Test fan ' + i;
      const body = JSON.stringify({
        name,
        email: 'load' + i + '@example.test',
        password: randomBytes(20).toString('hex'),
      });
      const data = await new Promise<Account>((resolve, reject) => {
        const req = request(
          this.base(i) + 'auth/signup',
          {
            method: 'POST',
            agent: false,
            localAddress: '127.0.0.' + (1 + Math.floor(i / 20)),
            headers: { 'Content-Type': 'application/json' },
          },
          (res) => {
            let raw = '';
            res.on('data', (chunk) => (raw += chunk));
            res.on('end', () => {
              if (res.statusCode !== 201) return reject(Error('check:signup ' + res.statusCode));
              try {
                const parsed = JSON.parse(raw);
                resolve({ name, id: parsed.user.id, token: parsed.token });
              } catch {
                reject(Error('check:signup response'));
              }
            });
          },
        );
        req.on('error', reject);
        req.setTimeout(6000, () => req.destroy(Error('check:signup timeout')));
        req.end(body);
      });
      this.accounts.push(data);
    }
  }
  async send(i: number, kind: string, path: string, target?: Target, bucket?: string) {
    const t = epoch();
    const token = this.accounts[i]?.token;
    const response = await fetch(this.base(i) + 'matches/demo/' + path, {
      method: target ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(target
          ? { 'Content-Type': 'application/json', 'X-Prediction-Round': String(target.round) }
          : {}),
      },
      body: target
        ? JSON.stringify({ innings: target.innings, over: target.over, bucket })
        : undefined,
    });
    const data = await response.json();
    const at = epoch();
    if (!this.times.has(kind)) this.times.set(kind, []);
    this.times.get(kind)!.push(at - t);
    const conflict =
      kind === 'late' ? 'WINDOW_CLOSED' : kind === 'duplicate' ? 'DUPLICATE_PREDICTION' : undefined;
    requireCheck(
      response.status === (conflict ? 409 : target ? 201 : 200) &&
        (!conflict || data.code === conflict),
      kind + ' HTTP ' + response.status + ' fan ' + i + (target ? ' target ' + key(target) : ''),
    );
    return { data, at };
  }
  async pick(i: number, target: Target, kind = 'accepted') {
    const bucket = buckets[(i + (kind === 'duplicate' ? 1 : 0)) % 3]!;
    const { data } = await this.send(i, kind, 'predictions', target, bucket);
    const id = key(target) + '/' + this.accounts[i]!.id;
    if (kind === 'late') return;
    if (kind === 'accepted') {
      requireCheck(!this.accepted.has(id), 'second acceptance');
      this.accepted.set(id, bucket);
    }
    requireCheck(
      data.prediction.bucket === this.accepted.get(id) && key(data.prediction) === key(target),
      'receipt mismatch',
    );
  }
  async burst(n: number, target: Target, start = 0) {
    const before = epoch();
    await Promise.all(Array.from({ length: n }, (_, j) => this.pick(j + start, target)));
    const elapsed = epoch() - before;
    this.bursts.push({
      size: n,
      elapsedMs: round(elapsed),
      requestsPerSec: round((1000 * n) / elapsed),
    });
  }
  async read(i: number, kind = 'receipt') {
    const { data } = await this.send(i, kind, 'predictions');
    for (const p of data.recent)
      requireCheck(
        this.accepted.get(key(p) + '/' + this.accounts[i]!.id) === p.bucket,
        'foreign receipt',
      );
    return data;
  }
  report() {
    return {
      requestsMs: Object.fromEntries([...this.times].map(([k, list]) => [k, distribution(list)])),
      bursts: this.bursts,
    };
  }
}

type Score = { points: number; correct: number; predictions: number; name: string; id: string };
// Derive completed overs from the event stream alone, independent of jobs and awards.
export async function audit(traffic: Traffic, history: Ball[]) {
  const { pool } = traffic.r.db;
  const groups = new Map<string, { runs: number; legal: number; last: Ball; complete: boolean }>();
  const totals = new Map<string, number>(),
    finished = new Set<string>();
  for (const [index, b] of history.entries()) {
    requireCheck(b.seq === index + 1, 'noncontiguous source');
    const inning = b.round + '.' + b.innings;
    const total = (totals.get(inning) ?? 0) + b.runs;
    totals.set(inning, total);
    const group = groups.get(key(b)) ?? { runs: 0, legal: 0, last: b, complete: false };
    requireCheck(!group.complete, 'delivery after over');
    group.runs += b.runs;
    group.legal += Number(b.legal);
    group.last = b;
    if (
      b.wickets === 10 ||
      (b.over === 20 && group.legal === 6) ||
      (b.innings === 2 && total > totals.get(b.round + '.1')!)
    )
      finished.add(inning);
    group.complete = group.legal === 6 || finished.has(inning);
    groups.set(key(b), group);
  }
  const completed = [...groups.values()].filter((g) => g.complete);
  const jobs = (
    await pool.query(`SELECT round_no AS round,innings,over_no AS "over",runs,end_seq::int AS seq,
    extract(epoch from completed_at)*1000 AS ms FROM over_settlements WHERE match_id='demo' ORDER BY completed_at`)
  ).rows;
  requireCheck(jobs.length === completed.length, 'job count');
  const boards = new Map<string, { at: number; rows: { id: string; standing: Standing }[] }>();
  const picks = (
    await pool.query(`SELECT p.round_no AS round,p.innings,p.over_no AS "over",p.bucket,p.user_id AS id,w.status,a.points
    FROM predictions p JOIN prediction_windows w USING(match_id,round_no,innings,over_no)
    LEFT JOIN prediction_awards a USING(match_id,round_no,innings,over_no,user_id) WHERE p.match_id='demo'`)
  ).rows;
  const accounts = new Map(traffic.accounts.map((a) => [a.id, a.name]));
  requireCheck(picks.length === traffic.accepted.size, 'accepted row count');
  let voids = 0,
    pending = 0,
    awards = 0;
  const pairs = new Set<string>();
  const versions = new Map<number, number>();
  const scores = new Map<string, Score>();
  const settlement: number[] = [];
  for (const p of picks) {
    requireCheck(traffic.accepted.get(key(p) + '/' + p.id) === p.bucket, 'unexpected durable pick');
    if (groups.get(key(p))?.complete) continue;
    const skipped = !groups.has(key(p)) && finished.has(p.round + '.' + p.innings);
    requireCheck(
      p.points === null && (skipped ? p.status === 'void' : p.status !== 'void'),
      'void/pending award',
    );
    if (skipped) voids++;
    else pending++;
  }
  for (const j of jobs) {
    const g = groups.get(key(j));
    requireCheck(
      g?.complete && j.ms && j.seq === g.last.seq && j.runs === g.runs,
      'wrong job ' + key(j),
    );
    settlement.push(Number(j.ms) - Date.parse(g.last.at));
    for (const p of picks.filter((p) => key(p) === key(j))) {
      const actual = g.runs < 6 ? 0 : g.runs < 11 ? 1 : 2;
      const predicted = buckets.indexOf(p.bucket);
      const points = [
        [10, 3, 0],
        [3, 10, 3],
        [0, 3, 10],
      ][actual]![predicted]!;
      pairs.add(predicted + '/' + actual);
      requireCheck(p.points === points && p.status === 'locked', 'award mismatch ' + key(p));
      awards++;
      const k = j.round + '/' + p.id;
      const row = scores.get(k) ?? {
        points: 0,
        correct: 0,
        predictions: 0,
        name: accounts.get(p.id)!,
        id: p.id,
      };
      row.points += points;
      row.correct += Number(points === 10);
      row.predictions++;
      scores.set(k, row);
    }
    const ordered = [...scores]
      .filter(([id]) => id.startsWith(j.round + '/'))
      .map(([, s]) => s)
      .sort((a, b) => b.points - a.points || (a.id < b.id ? -1 : 1));
    const rows = ordered.map(({ id, ...s }) => ({
      id,
      standing: { ...s, rank: 1 + ordered.findIndex((a) => a.points === s.points) },
    }));
    const v = (versions.get(j.round) ?? 0) + 1;
    versions.set(j.round, v);
    boards.set(j.round + '/' + v, { rows, at: Number(j.ms) });
  }
  requireCheck(
    awards + voids + pending === picks.length &&
      (await pool.query('SELECT 1 FROM prediction_awards')).rowCount === awards,
    'award count',
  );
  return {
    boards,
    summary: {
      picks: picks.length,
      awards,
      pending,
      voids,
      bucketPairs: pairs.size,
      completed: jobs.length,
      partial: completed.filter((g) => g.legal < 6).length,
      extras: history.filter((b) => ['Wd', 'Nb', 'B'].includes(String(b.outcome))).length,
      settlementMs: distribution(settlement),
    },
  };
}

export function verifyBoard(
  board: Board,
  oracle: Awaited<ReturnType<typeof audit>>,
  user?: Account,
  offset = 0,
) {
  const ref = oracle.boards.get(board.round + '/' + board.version);
  requireCheck(ref || board.version === 0, 'unknown revision');
  const rows = ref?.rows ?? [];
  requireCheck(
    isDeepStrictEqual(
      board.entries,
      rows.slice(offset, offset + 10).map((r) => r.standing),
    ) && board.more === rows.length > offset + 10,
    'page mismatch',
  );
  requireCheck(
    isDeepStrictEqual(board.me, rows.find((r) => r.id === user?.id)?.standing ?? null),
    'personal rank mismatch',
  );
  return ref?.at;
}
