import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowDown, MessageCircle, Send } from 'lucide-react';
import { chatLimit, type ChatMessage, type ChatPage } from '../shared/chat.ts';

const endpoint = '/api/matches/demo/chat';
const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const maxRows = 120;
async function read(signal: AbortSignal, before?: number): Promise<ChatPage> {
  const response = await fetch(endpoint + (before ? '?before=' + before : ''), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
  });
  if (!response.ok) throw Error();
  return response.json();
}

export function Chat({
  token,
  openAccount,
  score,
}: {
  token: string | null;
  openAccount: () => void;
  score: string;
}) {
  const [rows, setRows] = useState<ChatMessage[]>([]);
  const [status, setStatus] = useState('Loading');
  const [more, setMore] = useState(false);
  const [olderBusy, setOlderBusy] = useState(false);
  const [unread, setUnread] = useState(0);
  const [revision, reload] = useState(0);
  const list = useRef<HTMLOListElement>(null);
  const reading = useRef(false);
  const anchor = useRef<{ seq: string; top: number } | null>(null);
  const [problem, setProblem] = useState('');
  const tail = useRef(0);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    function resize() {
      const el = panel.current;
      el?.style.setProperty('--visible', viewport!.height + 'px');
      if (el?.querySelector('textarea:focus')) el.scrollIntoView({ block: 'end' });
    }
    resize();
    viewport.addEventListener('resize', resize);
    return () => viewport.removeEventListener('resize', resize);
  }, []);
  const historyRequest = useRef<AbortController | null>(null);
  const latest = () => {
    reading.current = false;
    anchor.current = null;
    setUnread(0);
    reload((n) => n + 1);
  };
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    if (anchor.current) {
      const held = el.querySelector('[data-seq="' + anchor.current.seq + '"]');
      if (held) el.scrollTop += held.getBoundingClientRect().top - anchor.current.top;
      anchor.current = null;
    } else if (!reading.current) el.scrollTop = el.scrollHeight;
  }, [rows]);
  useEffect(() => {
    let socket: WebSocket | undefined, timer: number | undefined, watchdog: number | undefined;
    let since = 0,
      loaded = false,
      attempt = 0;
    let controller: AbortController | undefined;
    function stop() {
      controller?.abort();
      clearTimeout(timer);
      clearTimeout(watchdog);
      socket?.close();
      socket = undefined;
    }
    function retry() {
      stop();
      if (!navigator.onLine) {
        setStatus('Offline');
        return;
      }
      setStatus('Reconnecting');
      timer = window.setTimeout(
        connect,
        Math.min(8000, 500 * 2 ** attempt++) * (0.5 + Math.random() / 2),
      );
    }
    async function connect() {
      stop();
      if (!navigator.onLine) {
        setStatus('Offline');
        return;
      }
      const current = (controller = new AbortController());
      setStatus(loaded ? 'Reconnecting' : 'Loading');
      try {
        if (!loaded) {
          const page = await read(current.signal);
          if (current.signal.aborted) return;
          setRows(page.messages);
          setMore(page.more);
          setProblem('');
          tail.current = since = page.messages.at(-1)?.seq ?? 0;
          loaded = true;
        }
        const base = location.protocol === 'https:' ? 'wss://' : 'ws://';
        const ws = (socket = new WebSocket(
          base + location.host + '/ws/chat?matchId=demo&since=' + since,
        ));
        watchdog = window.setTimeout(retry, 10000);
        ws.onclose = () => {
          if (socket === ws) retry();
        };
        ws.onmessage = ({ data }) => {
          if (socket !== ws) return;
          try {
            const event = JSON.parse(data);
            if (event.matchId !== 'demo' || !Number.isSafeInteger(event.seq)) throw Error();
            if (event.type === 'chatSynced' && event.seq === since) {
              clearTimeout(watchdog);
              attempt = 0;
              setStatus('Live');
              return;
            }
            if (
              event.type !== 'chat' ||
              typeof event.text !== 'string' ||
              typeof event.sender !== 'string' ||
              !Number.isFinite(Date.parse(event.at))
            )
              throw Error();
            if (event.seq <= since) return;
            if (event.seq !== since + 1) throw Error();
            since = event.seq;
            if (reading.current) {
              setUnread((n) => n + 1);
            } else {
              tail.current = since;
              setRows((old) => [...old, event].slice(-maxRows));
              if (since > maxRows) setMore(true);
            }
          } catch {
            retry();
          }
        };
      } catch {
        if (!current.signal.aborted) retry();
      }
    }
    window.addEventListener('online', connect);
    window.addEventListener('offline', retry);
    window.addEventListener('pageshow', connect);
    window.addEventListener('pagehide', stop);
    void connect();
    return () => {
      stop();
      historyRequest.current?.abort();
      setOlderBusy(false);
      window.removeEventListener('online', connect);
      window.removeEventListener('offline', retry);
      window.removeEventListener('pageshow', connect);
      window.removeEventListener('pagehide', stop);
    };
  }, [revision]);
  async function earlier() {
    const el = list.current;
    if (!el || olderBusy || !rows.length) return;
    const request = (historyRequest.current = new AbortController());
    reading.current = true;
    setOlderBusy(true);
    setProblem('');
    try {
      const page = await read(request.signal, rows[0]!.seq);
      if (request.signal.aborted) return;
      const marker = el.querySelector<HTMLElement>('li[data-seq]');
      if (marker)
        anchor.current = { seq: marker.dataset.seq!, top: marker.getBoundingClientRect().top };
      const merged = [...page.messages, ...rows].slice(0, maxRows);
      if (merged.at(-1)?.seq !== tail.current) setUnread((n) => Math.max(1, n));
      setRows(merged);
      setMore(page.more);
    } catch {
      if (!request.signal.aborted) setProblem('Could not load older messages. Try again.');
    } finally {
      if (!request.signal.aborted) setOlderBusy(false);
    }
  }
  return (
    <section ref={panel} className="panel chat" aria-label="Fan chat">
      <div className="panel-title">
        <h2>
          <MessageCircle /> Fan chat
        </h2>
        <span className="chat-state" data-live={status === 'Live'} role="status">
          {status}
        </span>
      </div>
      <div className="chat-score">{score}</div>
      <div className="chat-scroll">
        <ol
          ref={list}
          role="log"
          aria-label="Match messages"
          aria-relevant="additions"
          tabIndex={0}
          onScroll={(e) => {
            const el = e.currentTarget;
            if (!unread && !olderBusy)
              reading.current = el.scrollHeight - el.scrollTop - el.clientHeight > 24;
          }}
        >
          {more && (
            <li className="chat-older">
              <button disabled={olderBusy} onClick={earlier}>
                {olderBusy ? 'Loading…' : 'Older messages'}
              </button>
            </li>
          )}
          {rows.map((m) => (
            <li key={m.seq} data-seq={m.seq}>
              <div>
                <b>{m.sender}</b>
                <time dateTime={m.at}>{time.format(new Date(m.at))}</time>
              </div>
              <p dir="auto">{m.text}</p>
            </li>
          ))}
          {!rows.length && (
            <li className="chat-empty">
              {status === 'Live'
                ? 'Start the conversation about this match.'
                : status === 'Loading'
                  ? 'Loading chat…'
                  : 'Waiting for a connection…'}
            </li>
          )}
        </ol>
        {unread > 0 && (
          <button className="chat-jump" onClick={latest}>
            <ArrowDown size={16} />
            New messages · Jump to latest
          </button>
        )}
      </div>
      {problem && <p role="alert">{problem}</p>}
      {status === 'Reconnecting' && (
        <button className="chat-retry" onClick={latest}>
          Reconnect now
        </button>
      )}
      {token ? (
        <Composer key={token} token={token} live={status === 'Live'} />
      ) : (
        <div className="chat-guest">
          Everyone can read match chat.
          <button className="primary" onClick={openAccount}>
            Sign in to chat
          </button>
        </div>
      )}
    </section>
  );
}

function Composer({ token, live }: { token: string; live: boolean }) {
  const [draft, setDraft] = useState('');
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [uncertain, setUncertain] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const identity = useRef('');
  const until = useRef(0);
  const length = [...draft].length;
  const allowed = live && !busy && !seconds && !!draft.trim() && length <= chatLimit;
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (!seconds) return;
    const timer = setTimeout(
      () => setSeconds(Math.max(0, Math.ceil((until.current - Date.now()) / 1000))),
      1000,
    );
    return () => clearTimeout(timer);
  }, [seconds]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!allowed || pending.current) return;
    const controller = (pending.current = new AbortController());
    setBusy(true);
    setFeedback('Checking message…');
    const unknown = () => {
      setFeedback('Delivery uncertain. Check chat or retry this message.');
      setUncertain(true);
    };
    try {
      identity.current ||= Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
          'Idempotency-Key': identity.current,
        },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
        body: JSON.stringify({ text: draft.trim() }),
      });
      if (controller.signal.aborted) return;
      if (response.status === 201 || response.status === 200) {
        setDraft('');
        setFeedback('Message sent');
        identity.current = '';
        setUncertain(false);
      } else if (response.status === 429) {
        const wait = Math.max(1, Number(response.headers.get('retry-after')) || 10);
        until.current = Date.now() + wait * 1000;
        setSeconds(wait);
        setFeedback('');
      } else if (response.status === 422) setFeedback('Message blocked. Keep it respectful.');
      else if (response.status === 503) setFeedback('Moderation unavailable. Try again later.');
      else if (response.status === 401) setFeedback('Sign in again to send.');
      else if (response.status === 400 || response.status === 409)
        setFeedback('Edit this message before sending.');
      else unknown();
    } catch {
      if (!controller.signal.aborted) unknown();
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <form onSubmit={submit}>
      <textarea
        aria-label="Chat message"
        aria-describedby="chat-count"
        rows={2}
        placeholder="Share a thought about the match…"
        value={draft}
        readOnly={busy}
        onChange={(e) => {
          setDraft(e.target.value);
          identity.current = '';
          setFeedback('');
          setUncertain(false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }
        }}
      />
      <div className="chat-actions">
        <span id="chat-count" className={length > chatLimit ? 'over-limit' : ''}>
          {length}/{chatLimit}
        </span>
        <button type="submit" className="primary" disabled={!allowed}>
          <Send size={16} />
          {busy ? 'Sending…' : uncertain ? 'Retry send' : 'Send'}
        </button>
      </div>
      <p role="status">
        {seconds
          ? 'Rate limit · Try again in ' + seconds + 's'
          : feedback || 'Keep it respectful. Messages are moderated.'}
      </p>
    </form>
  );
}
