import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './app';
import { LoginView } from '@/views/login-view';
import { api, isFilePreview, isUnauthorized, setUnauthorizedHandler } from '@/lib/api';

function Boot() {
  const [session, setSession] = useState<'checking' | 'in' | 'out'>('checking');
  const [reason, setReason] = useState<'expired' | 'signed-out' | ''>('');
  const [user, setUser] = useState('admin');

  useEffect(() => {
    if (isFilePreview) {
      setSession('in');
      return;
    }

    // Any 401 from any page (expired or revoked session) returns to sign-in.
    setUnauthorizedHandler(() => {
      setReason((current) => current || 'expired');
      setSession('out');
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    if (isFilePreview) return;
    if (session !== 'checking') return;
    let cancelled = false;
    api.auth.me()
      .then((me) => {
        if (cancelled) return;
        setUser(me.username);
        setSession('in');
      })
      .catch((error: unknown) => {
        // 401, revoked cookie or a stopped service all land on the sign-in card.
        if (cancelled) return;
        setReason(isUnauthorized(error) ? '' : '');
        setSession('out');
      });
    return () => {
      cancelled = true;
    };
  }, [session]);

  // A login during a non-401 failure (for example the service was still
  // starting) re-checks instead of assuming the session is valid.
  useEffect(() => {
    if (session !== 'in') return;
    const timer = window.setInterval(() => {
      api.auth.me().catch(() => setSession('out'));
    }, 120_000);
    return () => window.clearInterval(timer);
  }, [session]);

  // Revalidate when the tab regains focus so an expired cookie is caught early.
  useEffect(() => {
    if (isFilePreview) return;
    const onFocus = () => {
      api.auth.me()
        .then(() => undefined)
        .catch((error: unknown) => {
          if (isUnauthorized(error)) setSession('out');
        });
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  if (session === 'checking') {
    return <div className="grid min-h-screen place-items-center bg-background text-xs text-muted-foreground">Checking session…</div>;
  }
  if (session === 'out') {
    return <LoginView reason={reason} onSignedIn={() => window.location.reload()} />;
  }
  return (
    <App
      user={user}
      onSignOut={() => {
        setReason('signed-out');
        void api.auth.logout().finally(() => window.location.reload());
      }}
    />
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Boot />
  </StrictMode>,
);
