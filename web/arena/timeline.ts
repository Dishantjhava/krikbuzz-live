import { duration } from './motion';

// A short playout delay absorbs normal variation in WebSocket delivery time.
// Neither the phone's wall clock nor accumulated frame durations drive live playback.
export const bufferMs = 500;
export function clockSample(start: number, end: number, serverMs: number) {
  const rtt = end - start;
  if (!Number.isSafeInteger(serverMs) || serverMs <= 0 || !(rtt >= 0 && rtt <= 1500)) return;
  return { offset: serverMs - (start + end) / 2, rtt };
}
export function liveSeconds(at: number, serverNow: number) {
  return Math.min(duration, Math.max(0, (serverNow - at - bufferMs) / 1000));
}
