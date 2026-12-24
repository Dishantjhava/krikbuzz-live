import { setImmediate as yieldTurn } from 'node:timers/promises';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool, QueryResultRow } from 'pg';
import { WebSocket } from 'ws';
import type { Ball } from '../shared/cricket.ts';
import { createSubscriber } from './redis.ts';

type Fan = { socket: WebSocket; cursor: number; alive: boolean };

const maxBufferedBytes = 64 * 1024;

function sendFrame(socket: WebSocket, text: string, bytes: number) {
  if (socket.readyState !== WebSocket.OPEN) return false;
  // Include space for a server frame header. Never queue a slow fan's backlog in JS.
  if (socket.bufferedAmount + bytes + 10 > maxBufferedBytes) {
    socket.terminate();
    return false;
  }
  socket.send(text, (error) => {
    if (error) socket.terminate();
  });
  return true;
}

async function eachFan(fans: Set<Fan>, visit: (fan: Fan) => void) {
  let count = 0;
  for (const fan of fans) {
    visit(fan);
    if (++count % 256 === 0) await yieldTurn();
  }
}

// One instance per active match on this gateway. All work for a channel is
// serialized, including the check for missed notifications on Redis recovery.
export class LiveMatch {
  readonly fans = new Set<Fan>();
  readonly ready: Promise<boolean>;
  pending = 0;
  private subscriber?: ReturnType<typeof createSubscriber>;
  private closed = false;
  private readonly setupTimer: NodeJS.Timeout;
  private latest = 0;
  private headRead?: Promise<number>;
  private work = Promise.resolve();
  private queued = 0;

  constructor(
    private readonly pool: Pool,
    private readonly id: string,
    private readonly log: FastifyBaseLogger,
    channel: string,
  ) {
    // Bound initial setup even if Redis accepts TCP but never replies. New
    // arrivals must not keep an unresolved shared handshake alive indefinitely.
    this.setupTimer = setTimeout(() => this.dispose(), 4000);
    this.ready = this.subscribe(channel).finally(() => clearTimeout(this.setupTimer));
  }

  get available() {
    return !this.closed && this.subscriber?.isReady === true;
  }

  get disposed() {
    return this.closed;
  }

  // A stalled read must interrupt this stream even if no further ball arrives.
  private read<T extends QueryResultRow>(text: string, values: (string | number)[]) {
    const query = { text, values, query_timeout: 3000 };
    return this.pool.query<T>(query);
  }

  private async subscribe(channel: string) {
    const exists = await this.read('SELECT 1 FROM matches WHERE id=$1', [this.id]);
    if (!exists.rowCount || this.closed) return false;
    const subscriber = createSubscriber();
    this.subscriber = subscriber;
    subscriber.on('error', (error) => {
      if (!this.closed)
        this.log.warn({ matchId: this.id, reason: error.name }, 'Redis subscriber unavailable');
    });
    await subscriber.connect();
    await subscriber.subscribe(channel, (raw) => {
      if (this.closed || raw.length > 8192) return;
      try {
        const event = JSON.parse(raw);
        if (
          event?.type === 'ball' &&
          event.matchId === this.id &&
          Number.isSafeInteger(event.seq) &&
          event.seq > 0
        ) {
          this.enqueue(event.seq);
        }
      } catch {
        // Malformed notifications must never reach spectators.
      }
    });
    // node-redis restores registered subscriptions before emitting ready again.
    subscriber.on('ready', () => this.enqueue('reconcile'));
    return true;
  }

  // Collapse concurrent handshakes into one sequence read after SUBSCRIBE.
  async boundary() {
    if (!this.available) throw Error('Subscriber unavailable');
    this.headRead ??= this.readHead().finally(() => {
      this.headRead = undefined;
    });
    const head = await this.headRead;
    if (!this.available) throw Error('Subscriber unavailable');
    return Math.max(head, this.latest);
  }

  private async readHead() {
    const result = await this.read<{ seq: string }>(
      "SELECT snapshot->>'seq' AS seq FROM matches WHERE id=$1",
      [this.id],
    );
    const seq = Number(result.rows[0]?.seq);
    if (!Number.isSafeInteger(seq) || seq < 0) throw Error('Invalid match boundary');
    return seq;
  }

  private gap(fan: Fan, through: number) {
    if (through <= fan.cursor) return;
    const text = JSON.stringify({ type: 'gap', matchId: this.id, since: fan.cursor, through });
    if (sendFrame(fan.socket, text, Buffer.byteLength(text))) fan.cursor = through;
  }

  join(socket: WebSocket, since: number, head: number, release: () => void) {
    const fan = { socket, cursor: since, alive: true };
    // Only an empty room can skip notifications covered by this handshake.
    // Existing fans may still need a committed ball waiting in the outbox.
    if (!this.fans.size) this.latest = Math.max(head, this.latest);
    this.fans.add(fan);
    socket.on('error', () => socket.terminate());
    socket.on('pong', () => {
      fan.alive = true;
    });
    socket.on('message', () => socket.close(1008, 'Read-only spectator stream'));
    socket.once('close', () => {
      this.fans.delete(fan);
      release();
    });
    // An update may have started fan-out while this handshake was awaiting SQL.
    this.gap(fan, Math.max(head, this.latest));
  }

  private enqueue(item: number | 'reconcile') {
    if (this.closed || (typeof item === 'number' && item <= this.latest)) return;
    if (this.queued >= 256) {
      this.fail('Match queue full');
      return;
    }
    this.queued++;
    this.work = this.work
      .then(async () => {
        if (this.closed) return;
        if (item === 'reconcile') {
          const head = await this.readHead();
          if (this.closed) return;
          this.latest = Math.max(this.latest, head);
          await eachFan(this.fans, (fan) => this.gap(fan, head));
        } else if (item > this.latest) {
          await this.broadcast(item);
        }
      })
      .catch(() => this.fail('Delivery verification failed'))
      .finally(() => {
        this.queued--;
      });
  }

  private async broadcast(seq: number) {
    // Treat Pub/Sub as a hint. Only committed, recorded data can go on the wire.
    const { rows } = await this.read<{ event: Ball }>(
      'SELECT event FROM balls WHERE match_id=$1 AND seq=$2',
      [this.id, seq],
    );
    const ball = rows[0]?.event;
    if (this.closed || seq <= this.latest) return;
    // Ignore invented future notifications. A missing committed row or a
    // corrupt payload cannot safely be treated as a successful live update.
    if (!ball && seq > (await this.readHead())) return;
    if (!ball || ball.type !== 'ball' || ball.seq !== seq)
      throw Error('Invalid committed delivery');
    this.latest = seq;
    const text = JSON.stringify({ ...ball, matchId: this.id });
    const bytes = Buffer.byteLength(text);
    await eachFan(this.fans, (fan) => {
      if (fan.cursor >= seq) return;
      this.gap(fan, seq - 1);
      if (sendFrame(fan.socket, text, bytes)) fan.cursor = seq;
    });
  }

  heartbeat() {
    return eachFan(this.fans, (fan) => {
      if (this.closed || fan.socket.readyState !== WebSocket.OPEN) return;
      if (!fan.alive || fan.socket.bufferedAmount >= maxBufferedBytes)
        return fan.socket.terminate();
      fan.alive = false;
      fan.socket.ping();
    });
  }

  private fail(reason: string) {
    if (this.closed) return;
    this.log.warn({ matchId: this.id, reason }, 'Live feed interrupted');
    this.dispose();
    for (const { socket } of this.fans)
      socket.close(1013, reason + '. Reconnect from last received sequence');
  }

  dispose() {
    clearTimeout(this.setupTimer);
    this.closed = true;
    this.subscriber?.destroy();
    this.subscriber = undefined;
  }

  async shutdown() {
    this.dispose();
    await Promise.allSettled([this.ready, this.headRead, this.work]);
  }
}
