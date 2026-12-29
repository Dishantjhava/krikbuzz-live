import { setImmediate as yieldTurn } from 'node:timers/promises';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool, QueryResultRow } from 'pg';
import { WebSocket } from 'ws';
import type { Ball } from '../shared/cricket.ts';
import { createSubscriber } from './redis.ts';
import { ops } from './operations.ts';
import { BoardFeed } from './board-feed.ts';
import { Fan, MatchHistory, maxBufferedBytes, type ReplayBudget } from './replay.ts';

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
  readonly connecting = new Set<{ through: number }>();
  private readonly history: MatchHistory;
  private readonly board: BoardFeed;
  private reconcileTimer?: NodeJS.Timeout;
  private checking = false;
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
    budget: ReplayBudget,
    private readonly reconcileMs = 500,
  ) {
    this.history = new MatchHistory(pool, id, budget);
    this.board = new BoardFeed(pool, id, () =>
      log.warn({ matchId: id }, 'Standings refresh deferred'),
    );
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
    if (this.closed) return false;
    subscriber.on('ready', () => {
      this.enqueue('reconcile');
      this.board.check();
    });
    // A lost final notification has no successor to expose the gap.
    this.reconcileTimer = setInterval(() => {
      if (this.fans.size) this.enqueue('reconcile');
    }, this.reconcileMs);
    return true;
  }

  // Collapse concurrent handshakes into one sequence read after SUBSCRIBE.
  async boundary(cursor = 0): Promise<number> {
    if (!this.available) throw Error('Subscriber unavailable');
    const shared = Boolean(this.headRead);
    const head = await this.sharedHead();
    if (!this.available) throw Error('Subscriber unavailable');
    // Another handshake's SQL snapshot may predate this client's last ball.
    if (shared && cursor > Math.max(head, this.latest)) return this.boundary();
    return Math.max(head, this.latest);
  }

  private sharedHead(reconcile = false) {
    return (this.headRead ??= this.readHead(reconcile).finally(() => {
      this.headRead = undefined;
    }));
  }

  private async readHead(reconcile: boolean) {
    const result = await this.read<{ seq: string }>(
      "SELECT snapshot->>'seq' AS seq FROM matches WHERE id=$1" +
        (reconcile ? ' /* reconcile */' : ''),
      [this.id],
    );
    const seq = Number(result.rows[0]?.seq);
    if (!Number.isSafeInteger(seq) || seq < 0) throw Error('Invalid match boundary');
    return seq;
  }

  private async notify(through: number, ball?: Ball) {
    if (this.closed || through <= this.latest) return;
    const frame = ball && this.history.remember(ball, through);
    this.latest = through;
    for (const ticket of this.connecting) ticket.through = Math.max(ticket.through, through);
    const started = performance.now();
    await eachFan(this.fans, (fan) => fan.offer(through, frame));
    ops.broadcastMs.observe(performance.now() - started);
    this.board.check();
  }

  join(socket: WebSocket, since: number, head: number, buffered: number, release: () => void) {
    const fan = new Fan(socket, since, this.history, this.log);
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
    fan.offer(head);
    fan.offer(Math.max(buffered, this.latest));
    if (fan.phase === 'LIVE') fan.status();
    this.board.join(socket);
  }

  private enqueue(item: number | 'reconcile') {
    if (this.closed) return;
    if (typeof item === 'number' && item <= this.latest) {
      ops.duplicates++;
      return;
    }
    // Reserve a FIFO position even during bursts, but never accumulate periodic checks.
    if (item === 'reconcile' && this.checking) return;
    if (this.queued >= 256) {
      this.fail('Match queue full');
      return;
    }
    if (item === 'reconcile') this.checking = true;
    this.queued++;
    this.work = this.work
      .then(async () => {
        if (this.closed) return;
        if (item === 'reconcile') {
          const head = await this.sharedHead(true);
          if (this.closed) return;
          // The common lost-final-ball case needs just one shared broadcast.
          if (head === this.latest + 1) await this.broadcast(head);
          else await this.notify(head);
        } else if (item > this.latest) {
          await this.broadcast(item);
        }
      })
      .catch(() => this.fail('Delivery verification failed'))
      .finally(() => {
        if (item === 'reconcile') this.checking = false;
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
    if (!ball && seq > (await this.sharedHead())) return;
    if (!ball || ball.type !== 'ball' || ball.seq !== seq)
      throw Error('Invalid committed delivery');
    await this.notify(seq, ball);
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
    void this.board.close();
    clearTimeout(this.setupTimer);
    clearInterval(this.reconcileTimer);
    this.closed = true;
    this.subscriber?.destroy();
    this.subscriber = undefined;
  }

  async shutdown() {
    this.dispose();
    await Promise.allSettled([this.ready, this.headRead, this.work, this.board.close()]);
  }
}
