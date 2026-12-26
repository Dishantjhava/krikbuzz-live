import { useEffect, useState } from 'react';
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
    const stream = new EventSource(url + '/live');
    stream.onmessage = (event) => apply(JSON.parse(event.data));
    stream.onopen = async () => {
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
    };
    return () => {
      controller.abort();
      stream.close();
    };
    // through is the upper bound on mount. Live results arrive on the shared stream.
  }, [first, full]);
  return map;
}
