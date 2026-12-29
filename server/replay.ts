import { setImmediate as yieldTurn, setTimeout as delay } from 'node:timers/promises';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool } from 'pg';
import { WebSocket } from 'ws';
import type { Ball } from '../shared/cricket.ts';
import { ops } from './operations.ts';

export const maxBufferedBytes = 64 * 1024;
const pageSize = 128;
type Frame = { seq: number; text: string; bytes: number };

function encode(id: string, ball: Ball, expected: number): Frame {
  if (ball?.type !== 'ball' || ball.seq !== expected) throw Error('Noncontiguous history');
  const text = JSON.stringify({ ...ball, matchId: id });
  return { seq: expected, text, bytes: Buffer.byteLength(text) + 10 };
}

// Per gateway. Waiting on a socket never occupies a database slot.
export class ReplayBudget {
  private readonly active = new Set<Promise<void>>();
  private readonly waiting: Array<() => void> = [];
  private reading = 0;

  get full() {
    return this.active.size >= 64;
  }

  start(task: () => Promise<void>) {
    if (this.full) return false;
    const running = task().finally(() => this.active.delete(running));
    this.active.add(running);
    return true;
  }

  async read<T>(query: () => Promise<T>) {
    if (this.reading < 4) this.reading++;
    else await new Promise<void>((resolve) => this.waiting.push(resolve));
    try {
      return await query();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.reading--;
    }
  }

  async drain() {
    await Promise.allSettled(this.active);
  }
}

// The live buffer is shared. Each spectator stores only the upper bound of
// its backlog. Evicted frames remain available from the indexed history.
export class MatchHistory {
  private readonly recent = new Map<number, Frame>();
  private readonly pages = new Map<string, { read: Promise<Frame[]>; clients: Set<WebSocket> }>();

  constructor(
    private readonly pool: Pool,
    readonly id: string,
    readonly budget: ReplayBudget,
  ) {}

  remember(ball: Ball, seq: number) {
    const frame = encode(this.id, ball, seq);
    this.recent.set(seq, frame);
    if (this.recent.size > pageSize) this.recent.delete(this.recent.keys().next().value!);
    return frame;
  }

  buffered(seq: number) {
    return this.recent.get(seq);
  }

  page(after: number, through: number, client: WebSocket) {
    const end = Math.min(through, after + pageSize);
    const cached: Frame[] = [];
    for (let seq = after + 1; seq <= end; seq++) {
      const frame = this.recent.get(seq);
      if (!frame) break;
      cached.push(frame);
    }
    if (cached.length === end - after) return Promise.resolve(cached);
    const key = after + ':' + end;
    const pending = this.pages.get(key);
    if (pending) {
      pending.clients.add(client);
      return pending.read;
    }
    const clients = new Set([client]);
    const read = this.budget
      .read(async () => {
        if (![...clients].some((socket) => socket.readyState === WebSocket.OPEN)) return [];
        const query = {
          text: `SELECT event FROM balls WHERE match_id=$1 AND seq>$2 AND seq<=$3
               ORDER BY seq LIMIT $4`,
          values: [this.id, after, end, pageSize],
          query_timeout: 3000,
        };
        const { rows } = await this.pool.query<{ event: Ball }>(query);
        if (rows.length !== end - after) throw Error('Incomplete history');
        return rows.map(({ event }, i) => encode(this.id, event, after + i + 1));
      })
      .finally(() => this.pages.delete(key));
    this.pages.set(key, { read, clients });
    return read;
  }
}

export class Fan {
  alive = true;
  phase: 'REPLAYING' | 'DRAINING' | 'LIVE' | 'CLOSED' = 'LIVE';
  private target: number;

  constructor(
    readonly socket: WebSocket,
    public cursor: number,
    private readonly history: MatchHistory,
    private readonly log: FastifyBaseLogger,
  ) {
    this.target = cursor;
    socket.once('close', () => {
      this.phase = 'CLOSED';
    });
  }

  // Only browsers opting into this protocol receive control frames. Plain
  // competition clients continue to receive the original ball stream.
  status() {
    if (
      !['krikbuzz.v1', 'krikbuzz.v2'].includes(this.socket.protocol) ||
      this.socket.readyState !== WebSocket.OPEN
    )
      return;
    const type = this.phase === 'LIVE' ? 'synced' : 'catchingUp';
    const text = JSON.stringify({ type, matchId: this.history.id, seq: this.cursor });
    if (this.socket.bufferedAmount + Buffer.byteLength(text) + 10 > maxBufferedBytes) {
      this.socket.terminate();
      return;
    }
    this.socket.send(text, (error) => {
      if (error) this.socket.terminate();
    });
  }

  // Always synchronous. A live fan either queues the exact successor or
  // switches to one independent writer before yielding to another event.
  offer(through: number, frame?: Frame) {
    if (this.socket.readyState !== WebSocket.OPEN || through <= this.target) return;
    this.target = through;
    if (this.phase !== 'LIVE') return;
    if (frame && frame.seq === this.cursor + 1) {
      this.send(frame);
      return;
    }
    this.phase = 'REPLAYING';
    this.status();
    // A verified jump already has its last frame in the shared buffer.
    const boundary = frame ? through - 1 : through;
    const admitted = this.history.budget.start(async () => {
      const started = performance.now();
      ops.replaying++;
      ops.replays++;
      try {
        await this.catchUp(boundary);
      } catch {
        if (this.socket.readyState !== WebSocket.OPEN) return;
        this.log.warn({ matchId: this.history.id, seq: this.cursor }, 'Replay interrupted');
        this.socket.close(1013, 'Replay failed. Reconnect from last applied sequence');
      } finally {
        ops.replaying--;
        ops.replayMs.observe(performance.now() - started);
      }
    });
    if (!admitted) this.socket.close(1013, 'Replay busy. Retry with backoff');
  }

  private readonly sent = (error?: Error | null) => {
    if (error) this.socket.terminate();
  };

  private send(frame: Frame) {
    if (this.socket.readyState !== WebSocket.OPEN) return false;
    if (
      frame.seq !== this.cursor + 1 ||
      this.socket.bufferedAmount + frame.bytes > maxBufferedBytes
    ) {
      if (frame.seq === this.cursor + 1) ops.slow++;
      this.socket.terminate();
      return false;
    }
    this.socket.send(frame.text, this.sent);
    // Queued locally. Only the spectator knows its last applied sequence.
    this.cursor = frame.seq;
    return true;
  }

  async writeReplay(frame: Frame) {
    const deadline = performance.now() + 5000;
    while (this.socket.bufferedAmount + frame.bytes > maxBufferedBytes / 2) {
      if (this.socket.readyState !== WebSocket.OPEN) return false;
      if (performance.now() >= deadline) throw Error('Replay stalled');
      await delay(10);
    }
    return this.send(frame);
  }

  private async catchUp(boundary: number) {
    let count = 0;
    while (this.cursor < this.target) {
      if (this.socket.readyState !== WebSocket.OPEN) return;
      const draining = this.cursor >= boundary;
      if (draining) this.phase = 'DRAINING';
      const buffered = draining && this.history.buffered(this.cursor + 1);
      const frames = buffered
        ? [buffered]
        : await this.history.page(this.cursor, draining ? this.target : boundary, this.socket);
      for (const frame of frames) {
        if (!(await this.writeReplay(frame))) return;
        if (++count % 32 === 0) await yieldTurn();
      }
    }
    // No await between checking target and enabling direct writes.
    if (this.socket.readyState === WebSocket.OPEN) {
      this.phase = 'LIVE';
      this.status();
    }
  }
}
