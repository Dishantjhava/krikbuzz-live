import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Check, Share2 } from 'lucide-react';
import { useMatch } from './useMatch.ts';
import { AccountMenu } from './Account.tsx';
import { Hero } from './Hero.tsx';
import { Feed } from './Feed.tsx';
import { Predictions } from './Predictions.tsx';
import { Chat } from './Chat.tsx';
import { current, overs, teams } from '../shared/cricket.ts';
import { ScorePanel, FullScore } from './Scorecard.tsx';
import '@fontsource-variable/inter';
import '@fontsource/barlow-condensed/latin-600.css';
import './styles.css';
import './predictions.css';
import './chat.css';
import { Arena } from './arena/Arena';
import './arena/arena.css';

function Share() {
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!message) return;
    const id = setTimeout(() => setMessage(''), 2500);
    return () => clearTimeout(id);
  }, [message]);
  async function share() {
    const url = window.location.href;
    if (navigator.share) {
      try {
        await navigator.share({ title: document.title, url });
        return;
      } catch (e) {
        if (e instanceof Error && e.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setMessage('Link copied');
    } catch {
      setMessage('Copy the link from your address bar');
    }
  }
  return (
    <div className="share">
      <button className="icon" aria-label="Share match" onClick={share} title="Share match">
        {message === 'Link copied' ? <Check /> : <Share2 />}
      </button>
      {message && <span role="status">{message}</span>}
    </div>
  );
}
const pages = {
  live: 'Match centre',
  scorecard: 'Scorecard',
  deliveries: 'Ball by ball',
  predict: 'Predict',
  chat: 'Chat',
};
function currentPage() {
  const key = window.location.hash.slice(1);
  return Object.hasOwn(pages, key) ? key : 'live';
}
function go(key: string) {
  window.location.hash = key;
}
import { Story } from './Story.tsx';
import { Away } from './Away.tsx';
function App() {
  const { match, status, recovered, retry, board, missed } = useMatch();
  const [token, setToken] = useState(() => sessionStorage.getItem('token'));
  const account = useRef<HTMLButtonElement>(null);
  const [page, setPage] = useState(currentPage);
  const innings = match && current(match);
  useEffect(() => {
    function change() {
      setPage(currentPage());
      window.scrollTo(0, 0);
    }
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);
  return (
    <>
      <header>
        <div className="wrap">
          <a href="#live" className="logo" aria-label="Krikbuzz Live">
            <img src="/ball.svg" alt="" />
            Krikbuzz<span>LIVE</span>
          </a>
          <nav aria-label="Match views">
            {Object.entries(pages).map(([key, label]) => (
              <a
                key={key}
                href={'#' + key}
                aria-label={label}
                aria-current={key === page ? 'page' : undefined}
              >
                <span>{label}</span>
                {(key === 'live' || key === 'deliveries') && (
                  <span className="short-nav">{key === 'live' ? 'Match' : 'Balls'}</span>
                )}
              </a>
            ))}
          </nav>
          <div className="tools">
            <Share />
            <AccountMenu trigger={account} onSession={setToken} />
          </div>
        </div>
      </header>
      <main className="wrap">
        {match ? (
          <>
            {page === 'live' ? (
              <Arena
                key={match.round}
                match={match}
                status={status}
                recovered={recovered}
                retry={retry}
              />
            ) : (
              <Hero match={match} status={status} recovered={recovered} retry={retry} />
            )}
            {page === 'live' && missed.length > 0 && <Away key={missed[0]!.seq} balls={missed} />}
            {page === 'live' && <Story match={match} />}
            {page === 'chat' && innings ? (
              <Chat
                token={token}
                openAccount={() => account.current?.click()}
                score={
                  teams[innings.team].name +
                  ' ' +
                  innings.runs +
                  '/' +
                  innings.wickets +
                  ' · ' +
                  overs(innings.legal) +
                  ' ov · ' +
                  status
                }
              />
            ) : page === 'predict' ? (
              <Predictions
                key={token ? 'member' : 'viewer'}
                match={match}
                board={board?.round === match.round ? board : undefined}
                status={status}
                token={token}
                openAccount={() => account.current?.click()}
              />
            ) : page === 'scorecard' ? (
              <FullScore match={match} />
            ) : page === 'deliveries' ? (
              <Feed key={'all' + match.round} match={match} />
            ) : (
              <div className="columns">
                <Feed key={match.round} match={match} openAll={() => go('deliveries')} />
                <ScorePanel match={match} openAll={() => go('scorecard')} />
              </div>
            )}
          </>
        ) : (
          <div className="panel loading" role="status">
            {status === 'Offline' || status === 'Error' ? (
              <>
                <h2>Match temporarily unavailable</h2>
                <button className="primary" onClick={retry}>
                  Try again
                </button>
              </>
            ) : (
              'Loading live match…'
            )}
          </div>
        )}
      </main>
      <footer className="wrap">
        Krikbuzz Live · Simulated match · Scores update automatically
      </footer>
    </>
  );
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
