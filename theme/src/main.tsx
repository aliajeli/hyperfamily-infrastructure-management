import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Sidebar } from '@/components/layout/sidebar';
import { Header } from '@/components/layout/header';
import { DashboardView } from '@/views/dashboard-view';
import { PlaceholderView } from '@/views/placeholder-view';
import { LoginView } from '@/views/login-view';
import { auth, isFilePreview } from '@/lib/api';
import { cn } from '@/lib/utils';

type Theme = 'dark' | 'light';

function App() {
  const [page, setPage] = useState('Dashboard');
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [theme, setTheme] = useState<Theme>('dark');
  const [session, setSession] = useState<'checking' | 'in' | 'out'>('checking');

  useEffect(() => {
    // A file:// preview cannot sign in; it renders the dashboard on demo data.
    if (isFilePreview) {
      setSession('in');
      return;
    }
    auth
      .me()
      .then(() => setSession('in'))
      .catch(() => setSession('out'));
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('light', theme === 'light');
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  if (session === 'checking') {
    return <div className="grid min-h-screen place-items-center bg-background text-xs text-muted-foreground">Checking session…</div>;
  }
  if (session === 'out') {
    return <LoginView onSignedIn={() => setSession('in')} />;
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <Sidebar
        current={page}
        onNavigate={setPage}
        collapsed={collapsed}
        onToggleCollapse={() => setCollapsed((value) => !value)}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
      />
      <div className={cn('flex min-h-screen flex-col transition-[padding] duration-200', collapsed ? 'lg:pl-[74px]' : 'lg:pl-[248px]')}>
        <Header
          page={page}
          onOpenMobile={() => setMobileOpen(true)}
          theme={theme}
          onToggleTheme={() => setTheme((value) => (value === 'dark' ? 'light' : 'dark'))}
          user="admin"
          onSignOut={() => {
            void auth.logout().finally(() => setSession('out'));
          }}
        />
        <main className="flex-1 p-4 lg:p-6">
          {page === 'Dashboard' ? <DashboardView /> : <PlaceholderView page={page} />}
        </main>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TooltipProvider delayDuration={200}>
      <App />
    </TooltipProvider>
  </StrictMode>,
);
