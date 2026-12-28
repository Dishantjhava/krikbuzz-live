import { useEffect, useState } from 'react';
import type { Recap } from '../shared/book.ts';
type Page = { matchId: string; lines: Line[]; recaps: Recap[] };
// Feed, replay and recap share a single optional connection in this tab.
let stream: EventSource | undefined, last: Page | undefined;
const listeners = new Set<{ data: (p: Page) => void; open: () => void }>();
let retry: ReturnType<typeof setTimeout> | undefined;
function connect() {
  const current = new EventSource('/api/matches/demo/insights/live');
  stream = current;
  current.onmessage = (e) => {
    if (stream !== current) return;
    const page: Page = JSON.parse(e.data);
    if (page.matchId !== 'demo') return;
    last = page;
    for (const l of listeners) l.data(page);
  };
  current.onopen = () => {
    if (stream === current) for (const l of listeners) l.open();
  };
  current.onerror = () => {
    // Native retries cover a dropped connection. A rejected handshake can be terminal.
    if (stream !== current || current.readyState !== EventSource.CLOSED || retry !== undefined)
      return;
    retry = setTimeout(
      () => {
        retry = undefined;
        if (listeners.size && stream === current) connect();
      },
      5000 + Math.floor(Math.random() * 5000),
    );
  };
}
export function listen(data: (p: Page) => void, open = () => {}) {
  const listener = { data, open };
  listeners.add(listener);
  if (!stream) connect();
  if (last) data(last);
  if (stream?.readyState === 1) open();
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      clearTimeout(retry);
      retry = undefined;
      stream?.close();
      stream = undefined;
      last = undefined;
    }
  };
}
export type Line = { seq: number; line: string; source: string };
export function useLines(first: number, through: number, full: boolean) {
  const [map, set] = useState(new Map<number, Line>());
  useEffect(() => {
    const controller = new AbortController();
    const url = '/api/matches/demo/insights';
    function apply(page: { matchId: string; lines: Line[] }) {
      if (page.matchId !== 'demo' || controller.signal.aborted) return;
      set((old) => {
        const next = new Map(old);
        for (const item of page.lines) next.set(item.seq, item);
        if (next.size > 640)
          for (const key of [...next.keys()].sort((a, b) => a - b).slice(0, next.size - 640))
            next.delete(key);
        return next;
      });
    }
    const stop = listen(apply, async () => {
      if (!full) return;
      let before = through + 1;
      try {
        for (let i = 0; i < 5 && before > first; i++) {
          const res = await fetch(url + '?before=' + before, { signal: controller.signal });
          if (!res.ok) return;
          const page = await res.json();
          apply(page);
          if (page.lines.length < 128) return;
          before = page.lines.at(-1).seq;
        }
      } catch {
        /* The immediate scorebook remains visible. */
      }
    });
    return () => {
      controller.abort();
      stop();
    };
    // through is the upper bound on mount. Live results arrive on the shared stream.
  }, [first, full]);
  return map;
}
