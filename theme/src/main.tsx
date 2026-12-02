import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { App } from './app';
import { LoginView } from '@/views/login-view';
import { api, isFilePreview } from '@/lib/api';

function Boot() {
  const [session, setSession] = useState<'checking' | 'in' | 'out'>('checking');
  const [user, setUser] = useState('admin');

  useEffect(() => {
    if (isFilePreview) {
      setSession('in');
      return;
    }
    api.auth.me()
      .then((me) => {
        setUser(me.username);
        setSession('in');
      })
      .catch(() => setSession('out'));
  }, []);

  if (session === 'checking') {
    return <div className="grid min-h-screen place-items-center bg-background text-xs text-muted-foreground">Checking session…</div>;
  }
  if (session === 'out') {
    return <LoginView onSignedIn={() => window.location.reload()} />;
  }
  return (
    <App
      user={user}
      onSignOut={() => {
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
