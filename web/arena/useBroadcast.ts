import { useEffect, useState } from 'react';
import type { Ball } from '../../shared/cricket';
import { bufferMs, clockSample } from './timeline';

// Sample once on entry, then stagger refreshes. A slow probe gets one second sample.
// Failure leaves local animation, the score stream and replay controls available.
export function useBroadcast(latest?: Ball, previous?: Ball) {
  const [offset, setOffset] = useState<number>();
  const [due, setDue] = useState<number>();
  useEffect(() => {
    let timer = 0;
    let controller: AbortController | undefined;
    async function sync() {
      window.clearTimeout(timer);
      controller?.abort();
      if (document.hidden || !navigator.onLine) return;
      const attempt = (controller = new AbortController());
      let best: ReturnType<typeof clockSample>;
      for (let i = 0; i < 2; i++) {
        try {
          const start = performance.now();
          const res = await fetch('/api/clock', {
            cache: 'no-store',
            signal: AbortSignal.any([attempt.signal, AbortSignal.timeout(2500)]),
          });
          const end = performance.now();
          if (!res.ok) break;
          const { serverMs } = await res.json();
          const sample = clockSample(start, end, serverMs);
          if (sample && (!best || sample.rtt < best.rtt)) best = sample;
          if (best && best.rtt <= 80) break;
        } catch {
          break;
        }
        if (attempt.signal.aborted) return;
      }
      if (attempt.signal.aborted) return;
      if (best) {
        setOffset(best.offset);
        performance.clearMeasures('stadium-clock');
        performance.measure('stadium-clock', { start: performance.now() - best.rtt,
          duration: best.rtt, detail: { halfRttMs: best.rtt / 2 } });
      }
      timer = window.setTimeout(sync, (best ? 60000 : 10000) + Math.random() * 15000);
    }
    void sync();
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('online', sync);
    return () => {
      controller?.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('online', sync);
    };
  }, []);
  const start = latest && offset !== undefined ? Date.parse(latest.at) + bufferMs - offset : 0;
  const seq = latest?.seq;
  const wait = start - performance.now();
  const waiting = due !== seq && wait > 0 && wait <= bufferMs + 750;
  useEffect(() => {
    if (!waiting) return;
    const delay = Math.max(0, start - performance.now());
    const timer = window.setTimeout(() => setDue(seq), Math.ceil(delay));
    return () => window.clearTimeout(timer);
  }, [waiting, start, seq]);
  return { ball: waiting && previous ? previous : latest, offset };
}
