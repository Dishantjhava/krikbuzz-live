import type { Pool } from 'pg';
import { WebSocket } from 'ws';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { history } from './chat.ts';
import { createRedisClient, createSubscriber } from './redis.ts';

type Fan = { socket: WebSocket; seq: number; ready: boolean; alive: boolean };
const pageSize = 24;
export function chatWrite(socket: WebSocket, text: string) {
  if (socket.readyState !== WebSocket.OPEN) return false;
  if (socket.bufferedAmount + Buffer.byteLength(text) + 10 > 65536) {
    socket.terminate();
    return false;
  }
  socket.send(text, (error) => {
    if (error) socket.terminate();
  });
  return true;
}

// A wake-up hint has no authority over the cursor. Lost hints only cost a probe interval.
class Room {
  readonly fans = new Set<Fan>();
  private disposed = false;
  private dirty = false;
  private running?: Promise<void>;
  private sub?: ReturnType<typeof createSubscriber>;
  private timer: NodeJS.Timeout;
  constructor(
    private pool: Pool,
    private id: string,
    private channel: string,
    private hub: ChatHub,
  ) {
    this.timer = setInterval(() => {
      this.subscribe();
      this.wake();
    }, 1000);
    this.subscribe();
  }
  private subscribe() {
    if (this.sub || this.disposed) return;
    const client = (this.sub = createSubscriber());
    client.on('error', () => {});
    client.on('ready', () => this.wake());
    this.hub.track(
      (async () => {
        try {
          await client.connect();
          if (!this.disposed) await client.subscribe(this.channel, () => this.wake());
        } catch {
          if (client.isOpen) client.destroy();
          this.sub = undefined;
        }
      })(),
    );
  }
  add(socket: WebSocket, seq: number) {
    const fan = { socket, seq, ready: false, alive: true };
    this.fans.add(fan);
    socket.on('pong', () => {
      fan.alive = true;
    });
    socket.on('message', () => socket.close(1008, 'Read only'));
    socket.once('close', () => {
      this.fans.delete(fan);
      if (!this.fans.size) this.close();
    });
    this.wake();
  }
  wake() {
    if (this.disposed) return;
    this.dirty = true;
    if (this.running || this.hub.readers >= 4) return;
    this.hub.readers++;
    this.running = this.pump()
      .catch(() => {
        for (const f of this.fans) f.socket.close(1013, 'Resume chat');
        this.close();
      })
      .finally(() => {
        this.running = undefined;
        this.hub.readers--;
        if (this.dirty && !this.disposed) this.wake();
      });
    this.hub.track(this.running);
  }
  private async pump() {
    while (this.dirty && !this.disposed) {
      this.dirty = false;
      // Serve current readers as well as the oldest backlog on each pass.
      let low = Infinity,
        high = -1,
        n = 0;
      for (const f of this.fans) {
        low = Math.min(low, f.seq);
        high = Math.max(high, f.seq);
        if (++n % 256 === 0) await yieldTurn();
      }
      if (high < 0 || this.disposed) return;
      for (const after of new Set([high, low])) {
        if (this.disposed) return;
        const { messages, more } = await history(this.pool, this.id, { after, limit: pageSize });
        const frames = messages.map((message) => JSON.stringify({ type: 'chat', ...message }));
        for (const f of this.fans) {
          if (this.disposed) return;
          if (f.seq >= after && f.seq <= after + messages.length) {
            for (let i = f.seq - after; i < frames.length; i++) {
              if (messages[i]!.seq !== f.seq + 1) throw Error('Chat history gap');
              if (!chatWrite(f.socket, frames[i]!)) break;
              f.seq++;
            }
            if (!more && !f.ready && f.seq === after + messages.length) {
              f.ready = chatWrite(
                f.socket,
                JSON.stringify({ type: 'chatSynced', matchId: this.id, seq: f.seq }),
              );
            }
          }
          if (++n % 32 === 0) await yieldTurn();
        }
        if (more) this.dirty = true;
      }
      if (this.dirty) await yieldTurn();
    }
  }
  close() {
    this.disposed = true;
    clearInterval(this.timer);
    if (this.sub?.isOpen) this.sub.destroy();
    if (this.hub.rooms.get(this.id) === this) this.hub.rooms.delete(this.id);
  }
}

export class ChatHub {
  readonly rooms = new Map<string, Room>();
  readers = 0;
  private tasks = new Set<Promise<unknown>>();
  private boundaries = new Map<string, Promise<number | undefined>>();
  private publisher?: ReturnType<typeof createRedisClient>;
  private sending = false;
  private stopped = false;
  constructor(
    private pool: Pool,
    private prefix: string,
  ) {}
  private channel(id: string) {
    return this.prefix + ':chat:' + id;
  }
  track<T>(task: Promise<T>) {
    this.tasks.add(task);
    const remove = () => this.tasks.delete(task);
    void task.then(remove, remove);
    return task;
  }
  boundary(id: string) {
    const pending = this.boundaries.get(id);
    if (pending) return pending;
    if (this.boundaries.size >= 4) throw Error('Chat busy');
    const statement = {
      text: 'SELECT coalesce(h.seq,0)::float8 AS seq FROM matches m LEFT JOIN chat_heads h ON m.id=h.match_id WHERE m.id=$1',
      values: [id],
      query_timeout: 2000,
    };
    const read = this.pool
      .query<{ seq: number }>(statement)
      .then((r) => r.rows[0]?.seq)
      .finally(() => this.boundaries.delete(id));
    this.boundaries.set(id, this.track(read));
    return read;
  }
  join(id: string, socket: WebSocket, since: number) {
    let room = this.rooms.get(id);
    if (!room) {
      room = new Room(this.pool, id, this.channel(id), this);
      this.rooms.set(id, room);
    }
    room.add(socket, since);
  }
  notify = (id: string) => {
    if (this.stopped) return;
    this.rooms.get(id)?.wake();
    // Coalesce while one hint is in flight. No growing publish queue.
    if (this.sending) return;
    this.sending = true;
    this.track(
      this.publish(id).finally(() => {
        this.sending = false;
      }),
    );
  };
  private async publish(id: string) {
    const client = (this.publisher ??= createRedisClient(() => {}));
    const timer = setTimeout(() => {
      if (client.isOpen) client.destroy();
    }, 2000);
    try {
      if (!client.isReady) await client.connect();
      if (!this.stopped) await client.publish(this.channel(id), '1');
    } catch {
      if (client.isOpen) client.destroy();
      this.publisher = undefined;
    } finally {
      clearTimeout(timer);
    }
  }
  async heartbeat() {
    let n = 0;
    for (const room of this.rooms.values())
      for (const f of room.fans) {
        if (f.socket.readyState !== WebSocket.OPEN) continue;
        if (!f.alive) f.socket.terminate();
        else {
          f.alive = false;
          f.socket.ping();
        }
        if (++n % 256 === 0) await yieldTurn();
      }
  }
  async close() {
    this.stopped = true;
    for (const room of this.rooms.values()) room.close();
    if (this.publisher?.isOpen) this.publisher.destroy();
    await Promise.allSettled(this.tasks);
  }
}
