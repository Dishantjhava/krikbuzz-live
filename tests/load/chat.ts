import { WebSocket } from 'ws';
import { once } from 'node:events';
import type { ChatMessage } from '../../shared/chat.ts';
import { until } from './harness.ts';
import { epoch } from './metrics.ts';
import type { Traffic } from './traffic.ts';

export async function watchChat(base: string, since = 0, id = 'demo') {
  const socket = new WebSocket(base + '/ws/chat?matchId=' + id + '&since=' + since, {
    handshakeTimeout: 4000,
  });
  const received: { message: ChatMessage; at: number }[] = [];
  let synced = false,
    invalid = false;
  socket.on('error', () => {
    invalid = true;
  });
  socket.on('message', (raw) => {
    const at = epoch();
    try {
      const m = JSON.parse(raw.toString());
      if (m.matchId !== id) throw Error();
      if (m.type === 'chatSynced' && m.seq === since + received.length && !synced) {
        synced = true;
        return;
      }
      if (m.type !== 'chat' || m.seq !== since + received.length + 1) throw Error();
      received.push({ message: m, at });
    } catch {
      invalid = true;
    }
  });
  try {
    await once(socket, 'open');
    await until(() => synced, 'Chat synchronization failed', 5000);
    return { socket, received, ok: () => !invalid && socket.readyState === WebSocket.OPEN };
  } catch (error) {
    socket.terminate();
    throw error;
  }
}
export async function sendChat(
  t: Traffic,
  server: number,
  account: number,
  text: string,
  key?: string,
) {
  const start = epoch();
  const response = await fetch(t.base(server) + 'matches/demo/chat', {
    method: 'POST',
    signal: AbortSignal.timeout(6000),
    headers: {
      Authorization: 'Bearer ' + t.accounts[account]!.token,
      'Content-Type': 'application/json',
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    body: JSON.stringify({ text }),
  });
  const { message } = await response.json();
  return {
    status: response.status,
    seq: message?.seq as number | undefined,
    start,
    ms: epoch() - start,
  };
}
