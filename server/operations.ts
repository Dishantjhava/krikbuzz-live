import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { WebSocket } from 'ws';

function timing() {
  const buckets = [0, 0, 0, 0, 0];
  return {
    buckets,
    observe(ms: number) {
      const index = ms <= 1 ? 0 : ms <= 10 ? 1 : ms <= 100 ? 2 : ms <= 500 ? 3 : 4;
      buckets[index]!++;
    },
  };
}

export const loop = monitorEventLoopDelay({ resolution: 20 });
loop.enable();
export const ops = {
  attempts: 0, rejected: 0, score: 0, chat: 0, resumed: 0,
  normal: 0, restart: 0, retry: 0, other: 0,
  replaying: 0, replays: 0, slow: 0, duplicates: 0,
  simulationFailures: 0, lastPollMs: 0,
  replayMs: timing(), broadcastMs: timing(), publicationMs: timing(),
};

export function track(ws: WebSocket, kind: 'score' | 'chat', since: number) {
  ops[kind]++;
  if (since > 0) ops.resumed++;
  ws.once('close', (code) => {
    ops[kind]--;
    ops[code === 1000 ? 'normal' : code === 1001 ? 'restart' : code === 1013 ? 'retry' : 'other']++;
  });
}
