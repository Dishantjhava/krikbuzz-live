import { useEffect, useState } from 'react';
import type { Ball, Snapshot } from '../shared/cricket.ts';
import { applyBall, Gap, retryDelay, socketUrl } from './stream.ts';
import { newer, type Board } from '../shared/standings.ts';

export type Status = 'Connecting' | 'Catching up' | 'Live' | 'Reconnecting' | 'Offline' | 'Error';
type View = { match?: Snapshot; status: Status; recovered: number };

export function useMatch() {
  const [missed, remember] = useState<Ball[]>([]);
  const [board, setBoard] = useState<Board>();
  const [view, setView] = useState<View>({ status: 'Connecting', recovered: 0 });
  const [retry, setRetry] = useState<() => void>(() => () => {});
  useEffect(() => {
    let applied: Snapshot | undefined;
    let snapshotNeeded = true;
    let stopped = false;
    let socket: WebSocket | undefined;
    let pending: AbortController | undefined;
    let timer: number, deadline: number, confirmation: number, stable: number;
    let failures = 0,
      recovered = 0;
    let catching = false;
    let previouslyLive = false;
    const recoveredBalls: Ball[] = [];
    let hiddenAt = 0;
    let lastActivity = Date.now();

    function show(status: Status, count = 0) {
      if (!stopped) setView({ match: applied, status, recovered: count });
    }
    function cancel() {
      clearTimeout(timer);
      clearTimeout(deadline);
      clearTimeout(stable);
      clearTimeout(confirmation);
      pending?.abort();
      pending = undefined;
      const old = socket;
      socket = undefined;
      if (old) {
        old.onopen = old.onmessage = old.onerror = old.onclose = null;
        old.close();
      }
    }
    function again(refresh = false) {
      cancel();
      snapshotNeeded ||= refresh;
      if (stopped) return;
      if (!navigator.onLine) return show('Offline');
      show(snapshotNeeded ? 'Error' : 'Reconnecting');
      timer = window.setTimeout(connect, retryDelay(failures++));
    }
    function watchdog() {
      clearTimeout(deadline);
      deadline = window.setTimeout(() => again(), 12000);
    }
    async function connect() {
      cancel();
      if (stopped) return;
      if (!navigator.onLine) return show('Offline');
      show(applied ? 'Reconnecting' : 'Connecting');
      if (snapshotNeeded || !applied) {
        const request = new AbortController();
        pending = request;
        try {
          const res = await fetch('/api/matches', {
            signal: AbortSignal.any([request.signal, AbortSignal.timeout(4500)]),
          });
          if (!res.ok) throw Error();
          const { matches } = (await res.json()) as { matches: Snapshot[] };
          if (request.signal.aborted) return;
          const demo = matches.find((m) => m.id === 'demo');
          if (
            !demo ||
            !Number.isSafeInteger(demo.seq) ||
            demo.seq < 0 ||
            !demo.innings.length ||
            !Array.isArray(demo.recent)
          )
            throw Error();
          pending = undefined;
          applied = demo;
          snapshotNeeded = false;
          recovered = 0;
          recoveredBalls.length = 0;
          previouslyLive = false;
          remember([]);
          show('Connecting');
        } catch {
          if (!request.signal.aborted) again(true);
          return;
        }
      }
      let ws: WebSocket;
      try {
        ws = new WebSocket(socketUrl(window.location, applied.seq), 'krikbuzz.v2');
      } catch {
        again();
        return;
      }
      lastActivity = Date.now();
      socket = ws;
      catching = true;
      watchdog();
      ws.onopen = () => show('Catching up');
      ws.onclose = () => again();
      ws.onerror = () => again();
      ws.onmessage = ({ data }) => {
        if (socket !== ws || !applied) return;
        lastActivity = Date.now();
        try {
          const event = JSON.parse(data);
          if (event.type === 'leaderboard') {
            if (
              event.matchId === applied.id &&
              Number.isSafeInteger(event.round) &&
              Number.isSafeInteger(event.version) &&
              Array.isArray(event.entries)
            )
              setBoard((old) => (newer(event, old) ? event : old));
            return;
          }
          if (event.type === 'synced' || event.type === 'catchingUp') {
            if (event.matchId !== applied.id || event.seq !== applied.seq) throw new Gap();
            if (event.type === 'catchingUp') {
              catching = true;
              show('Catching up');
              watchdog();
              return;
            }
            catching = false;
            clearTimeout(deadline);
            clearTimeout(stable);
            stable = window.setTimeout(() => {
              failures = 0;
            }, 5000);
            const count = recovered;
            // Never present a suffix of a long recovery as the whole interval.
            if (count && previouslyLive)
              remember(count === recoveredBalls.length ? recoveredBalls.slice() : []);
            previouslyLive = true;
            recoveredBalls.length = 0;
            recovered = 0;
            show('Live', count);
            clearTimeout(confirmation);
            if (count)
              confirmation = window.setTimeout(
                () => setView((v) => ({ ...v, recovered: 0 })),
                3500,
              );
            return;
          }
          const next = applyBall(applied, event);
          if (next === applied) return;
          applied = next;
          // WebSocket dispatches each message as a separate browser task.
          // Keep only the latest state and publish one render at the sync marker.
          if (catching) {
            recovered++;
            if (previouslyLive && recovered <= 128) recoveredBalls.push(next.recent.at(-1)!);
            if (recovered % 32 === 0) watchdog();
          } else {
            setView((v) => ({ ...v, match: next }));
          }
        } catch (error) {
          again(!(error instanceof Gap));
        }
      };
    }
    const restart = () => {
      void connect();
    };
    const offline = () => {
      cancel();
      show('Offline');
    };
    function visibility() {
      if (document.hidden) hiddenAt = Date.now();
      else if (hiddenAt) {
        if (Date.now() - hiddenAt > 15000 || socket?.readyState !== WebSocket.OPEN) restart();
        hiddenAt = 0;
      }
    }
    function restore(e: PageTransitionEvent) {
      if (e.persisted) restart();
    }
    // Sleep can leave an apparently open TCP socket even in a visible tab.
    function focus() {
      if (socket && Date.now() - lastActivity > 30000) restart();
    }
    setRetry(() => restart);
    window.addEventListener('offline', offline);
    window.addEventListener('online', restart);
    window.addEventListener('pagehide', cancel);
    window.addEventListener('pageshow', restore);
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', visibility);
    // Strict Mode can mount and immediately clean up the first effect.
    timer = window.setTimeout(restart, 0);
    return () => {
      stopped = true;
      cancel();
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', restart);
      window.removeEventListener('pagehide', cancel);
      window.removeEventListener('pageshow', restore);
      window.removeEventListener('focus', focus);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);
  return { ...view, retry, board, missed };
}
