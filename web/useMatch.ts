import { useEffect, useState } from 'react';
import type { Snapshot } from '../shared/cricket.ts';

// Day 1 transport. The view consumes immutable snapshots independently of the timer.
export function useMatch() {
  const [match, setMatch] = useState<Snapshot>();
  const [offline, setOffline] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let stopped = false;
    let timer: number;
    const controller = new AbortController();
    async function refresh() {
      let delay = 1000;
      try {
        const res = await fetch('/api/matches', {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4500)]),
        });
        if (!res.ok) throw Error();
        const { matches } = (await res.json()) as { matches: Snapshot[] };
        const demo = matches.find((m) => m.id === 'demo');
        if (!demo) throw Error();
        if (stopped) return;
        setMatch((old) => (old?.seq === demo.seq ? old : demo));
        setOffline(false);
      } catch {
        if (!stopped) setOffline(true);
        delay = 3000;
      } finally {
        if (!stopped) timer = window.setTimeout(refresh, delay);
      }
    }
    function reconnect() {
      setRetry((i) => i + 1);
    }
    void refresh();
    window.addEventListener('online', reconnect);
    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener('online', reconnect);
    };
  }, [retry]);
  return { match, offline, retry: () => setRetry((n) => n + 1) };
}
