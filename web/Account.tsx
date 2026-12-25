import { useEffect, useRef, useState, type FormEvent } from 'react';
import { UserRound, LogOut, X } from 'lucide-react';

type Account = { name: string; email: string; role: 'fan' | 'admin' };
export function AccountMenu({
  onSession,
  trigger,
}: {
  onSession: (token: string | null) => void;
  trigger: React.Ref<HTMLButtonElement>;
}) {
  const [user, setUser] = useState<Account>();
  const [signup, setSignup] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const token = sessionStorage.getItem('token');
    if (!token) return;
    fetch('/api/auth/me', { headers: { Authorization: 'Bearer ' + token } })
      .then(async (res) => {
        if (token !== sessionStorage.getItem('token')) return;
        if (res.status === 401) {
          sessionStorage.removeItem('token');
          onSession(null);
        }
        if (res.ok) setUser((await res.json()).user);
      })
      .catch(() => {});
  }, []);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const payload = Object.fromEntries(new FormData(e.currentTarget));
      const res = await fetch('/api/auth/' + (signup ? 'signup' : 'login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error);
        return;
      }
      sessionStorage.setItem('token', data.token);
      onSession(data.token);
      setUser(data.user);
      dialog.current?.close();
    } catch {
      setError('Connection failed. Please try again.');
    } finally {
      setBusy(false);
    }
  }
  function logOut() {
    sessionStorage.removeItem('token');
    onSession(null);
    setUser(undefined);
    dialog.current?.close();
  }
  return (
    <>
      <button
        className="account"
        ref={trigger}
        onClick={() => {
          setError('');
          setSignup(false);
          dialog.current?.showModal();
        }}
      >
        <UserRound size={17} />
        <span>{user?.name ?? 'Sign in'}</span>
      </button>
      <dialog
        ref={dialog}
        aria-labelledby="account-title"
        onClose={() => dialog.current?.querySelector('form')?.reset()}
      >
        <button aria-label="Close" className="icon close" onClick={() => dialog.current?.close()}>
          <X size={21} />
        </button>
        <img src="/ball.svg" alt="" width="45" />
        <h2 id="account-title">{user ? 'Your account' : signup ? 'Create account' : 'Sign in'}</h2>
        {user ? (
          <>
            <p>
              {user.name} · {user.role}
            </p>
            <p>{user.email}</p>
            <button className="primary" onClick={logOut}>
              <LogOut size={16} /> Sign out
            </button>
          </>
        ) : (
          <form onSubmit={submit}>
            {signup && (
              <label>
                Name
                <input name="name" maxLength={64} required autoComplete="name" />
              </label>
            )}
            <label>
              Email
              <input name="email" type="email" required autoComplete="email" />
            </label>
            <label>
              Password
              <input
                name="password"
                type="password"
                required
                minLength={8}
                maxLength={128}
                autoComplete={signup ? 'new-password' : 'current-password'}
                placeholder="At least 8 characters"
              />
            </label>
            {error && <p role="alert">{error}</p>}
            <button className="primary" disabled={busy}>
              {busy ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}
            </button>
            <button
              className="switch"
              type="button"
              disabled={busy}
              onClick={() => {
                setSignup(!signup);
                setError('');
              }}
            >
              {signup ? 'Already a fan? Sign in' : 'New here? Create account'}
            </button>
          </form>
        )}
      </dialog>
    </>
  );
}
