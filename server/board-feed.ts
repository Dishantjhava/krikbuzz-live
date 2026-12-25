import { setImmediate as yieldTurn } from 'node:timers/promises';
import { WebSocket } from 'ws';
import type { Pool } from 'pg';
import { newer, type Board } from '../shared/standings.ts';
import { leaderboard, revision } from './leaderboard.ts';
import { maxBufferedBytes } from './replay.ts';

// One bounded public snapshot per active v2 room. No fan-specific data here.
export class BoardFeed {
  private sockets = new Set<WebSocket>();
  private current?: Board;
  private frame?: string;
  private running?: Promise<void>;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  constructor(
    private pool: Pool,
    private id: string,
    private warn: () => void,
  ) {}
  join(socket: WebSocket) {
    if (socket.protocol !== 'krikbuzz.v2') return;
    this.sockets.add(socket);
    socket.once('close', () => {
      this.sockets.delete(socket);
      if (!this.sockets.size) {
        clearInterval(this.timer);
        this.timer = undefined;
      }
    });
    if (this.frame) this.send(socket, this.frame);
    if (!this.timer) {
      this.timer = setInterval(() => this.check(), 1000);
      this.check();
    }
  }
  check() {
    if (this.stopped || !this.sockets.size || this.running) return;
    this.running = this.refresh()
      .catch(this.warn)
      .finally(() => {
        this.running = undefined;
      });
  }
  private send(socket: WebSocket, text: string) {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount + Buffer.byteLength(text) + 10 > maxBufferedBytes)
      return socket.terminate();
    socket.send(text, (error) => {
      if (error) socket.terminate();
    });
  }
  private async refresh() {
    const head = await revision(this.pool, this.id);
    if (!head || !newer(head, this.current) || this.stopped) return;
    const board = await leaderboard(this.pool, this.id);
    if (!board || this.stopped || !newer(board, this.current)) return;
    this.current = board;
    const frame = (this.frame = JSON.stringify({ type: 'leaderboard', ...board }));
    let sent = 0;
    for (const socket of this.sockets) {
      if (this.stopped) break;
      this.send(socket, frame);
      if (++sent % 256 === 0) await yieldTurn();
    }
  }
  close() {
    this.stopped = true;
    clearInterval(this.timer);
    this.sockets.clear();
    return this.running;
  }
}
