import { useEffect, useState, type FormEvent } from 'react';
import { AlertCircle, LoaderCircle, LockKeyhole, LogOut, ShieldCheck } from 'lucide-react';
import App from './App';
import { api, ApiError, type AuthUser } from './services/api-client';
type GateState = 'checking' | 'login' | 'bootstrap' | 'error' | 'authenticated';
export default function AuthGate() {
  const [state, setState] = useState<GateState>('checking');
  const [user, setUser] = useState<AuthUser | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function checkSession() {
    setState('checking'); setError('');
    try {
      const status = await api.auth.bootstrapStatus();
      if (!status.initialized) { setState('bootstrap'); return; }
      try { const currentUser = await api.auth.me(); setUser(currentUser); setState('authenticated'); }
      catch (reason) { if (reason instanceof ApiError && reason.status === 401) { setUser(null); setState('login'); } else throw reason; }
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Unable to initialize the application.'); setState('error'); }
  }
  useEffect(() => { void checkSession(); }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy) return; setBusy(true); setError('');
    try {
      const result = state === 'bootstrap' ? await api.auth.bootstrap(username.trim(), password) : await api.auth.login(username.trim(), password);
      setUser(result.user); setPassword(''); setState('authenticated');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Authentication failed.'); }
    finally { setBusy(false); }
  }
  async function logout() {
    if (busy) return; setBusy(true); setError('');
    try { await api.auth.logout(); setUser(null); setPassword(''); setState('login'); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not end the session.'); }
    finally { setBusy(false); }
  }
  if (state === 'authenticated' && user) return <><div className="auth-session-bar"><span><ShieldCheck size={15} /> Signed in as <b>{user.username}</b></span><button type="button" onClick={logout} disabled={busy}><LogOut size={14} /> Sign out</button></div><App />{error && <div className="auth-toast" role="alert">{error}</div>}</>;
  return <div className="auth-screen"><section className="auth-card" aria-labelledby="auth-title">
    <div className="auth-brand"><span className="auth-logo">H</span><div><b>HYPER<span>FAMILY</span></b><small>INFRASTRUCTURE MANAGEMENT</small></div></div>
    <div className="auth-icon"><LockKeyhole size={22} /></div>
    <p className="auth-eyebrow">{state === 'bootstrap' ? 'FIRST-TIME SETUP' : 'SECURE WORKSPACE'}</p>
    <h1 id="auth-title">{state === 'bootstrap' ? 'Create administrator' : state === 'error' ? 'Backend unavailable' : state === 'checking' ? 'Checking session' : 'Welcome back'}</h1>
    <p className="auth-description">{state === 'bootstrap' ? 'Create the single administrator account for this workstation. The password must contain at least 12 characters.' : state === 'error' ? 'The browser could not complete its connection to the local service.' : state === 'checking' ? 'Verifying the local service and your current session.' : 'Sign in to access the infrastructure inventory and management workspace.'}</p>
    {state === 'checking' ? <div className="auth-loading"><LoaderCircle size={19} className="auth-spin" /> Checking local service…</div> : state === 'error' ? <div className="auth-error" role="alert"><AlertCircle size={16} />{error}</div> :
      <form onSubmit={submit} className="auth-form">
        <label htmlFor="auth-username">Username</label><input id="auth-username" autoComplete="username" value={username} onChange={event => setUsername(event.target.value)} minLength={3} maxLength={64} required disabled={busy} />
        <label htmlFor="auth-password">Password</label><input id="auth-password" type="password" autoComplete={state === 'bootstrap' ? 'new-password' : 'current-password'} value={password} onChange={event => setPassword(event.target.value)} minLength={state === 'bootstrap' ? 12 : 1} maxLength={128} required disabled={busy} />
        {error && <div className="auth-error" role="alert"><AlertCircle size={16} />{error}</div>}
        <button className="auth-submit" type="submit" disabled={busy || !username.trim() || password.length < (state === 'bootstrap' ? 12 : 1)}>{busy ? <LoaderCircle size={16} className="auth-spin" /> : <ShieldCheck size={16} />}{busy ? 'Please wait…' : state === 'bootstrap' ? 'Create administrator' : 'Sign in'}</button>
      </form>}
    <div className="auth-foot"><ShieldCheck size={13} /> Passwords are verified by the local service. No credentials are stored in browser storage.</div>
    {(state === 'error' || state === 'checking') && <button className="auth-retry" type="button" onClick={() => void checkSession()}>Retry connection</button>}
  </section><p className="auth-copyright">HYPERFAMILY INFRASTRUCTURE · LOCAL WORKSTATION</p></div>;
}