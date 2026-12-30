import { useEffect, useState } from 'react';
import { IconAlertTriangle, IconMenu2 } from '@tabler/icons-react';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Sidebar } from '@/components/layout/sidebar';
import { ConsoleProvider } from '@/state/console-provider';
import { TerminalProvider } from '@/state/terminal-provider';
import { useConsole } from '@/state/use-console';
import { DashboardView } from '@/views/dashboard-view';
import { BranchesView } from '@/views/branches-view';
import { BranchView } from '@/views/branch-view';
import { BranchEditorView, DeviceEditorView } from '@/views/editors';
import { DevicesView } from '@/views/devices-view';
import { MonitoringView } from '@/views/monitoring-view';
import { SettingsView } from '@/views/settings-view';
import { CamerasView } from '@/views/cameras-view';
import { DiagnosticsView, HelpCenterView, NotificationsView } from '@/views/operations-views';
import { RemoteDesktopView } from '@/views/remote-desktop-view';
import { CredentialManagerView } from '@/views/credential-manager-view';
import { TopologyView } from '@/views/topology-view';
import { SwitchManagerView } from '@/views/switch-manager-view';
import { SwitchDetailsView } from '@/views/switch-details-view';
import { TerminalView } from '@/views/terminal-view';
import { TerminalLauncher } from '@/components/terminal/terminal-panel';
import { cn } from '@/lib/utils';
import { api } from '@/lib/api';
import { PageFrame } from '@/components/layout/page-frame';

type Theme =
  | 'hyperfamily-dark'
  | 'hyperfamily-light'
  | 'midnight-blue'
  | 'graphite'
  | 'ocean'
  | 'emerald'
  | 'sandstone';

const THEMES: Theme[] = ['hyperfamily-dark', 'hyperfamily-light', 'midnight-blue', 'graphite', 'ocean', 'emerald', 'sandstone'];
const storedSidebarLabels = () => {
  try { return localStorage.getItem('hf-sidebar-show-labels') !== 'false'; }
  catch { return true; }
};

const storedTheme = (): Theme => {
  const saved = localStorage.getItem('hf-theme-mode');
  if (saved && THEMES.includes(saved as Theme)) return saved as Theme;
  // Migrate the previous two-value preference without losing the operator's choice.
  return saved === 'light' ? 'hyperfamily-light' : 'hyperfamily-dark';
};

/** Page title shown in the header and browser tab. */
function pageTitle(page: string): string {
  return page === 'BranchEditor' ? 'Branch editor'
    : page === 'DeviceEditor' ? 'Device editor'
    : page === 'Branch' ? 'Branch details'
    : page === 'SwitchManager' ? 'Switch Manager'
    : page === 'SwitchDetails' ? 'Switch details'
    : page === 'RemoteDesktop' ? 'Remote desktop'
    : page === 'Credentials' ? 'Credential Manager'
    : page === 'HelpCenter' ? 'Help centre'
    : page;
}

function Shell() {
  const console = useConsole();
  const [showSidebarLabels, setShowSidebarLabels] = useState(storedSidebarLabels);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [theme, setTheme] = useState<Theme>(storedTheme);
  const { route, navigate } = console;

  useEffect(() => {
    let stopped = false;
    const checkCalendarReminders = async () => {
      try {
        const events = await api.calendar.events();
        if (stopped) return;
        const now = Date.now();
        for (const event of events) {
          if (event.notificationSentAt) continue;
          const dueAt = Date.parse(event.startsAtUtc) - event.reminderMinutes * 60_000;
          const age = now - dueAt;
          if (age < 0 || age > 15 * 60_000) continue;
          const acknowledged = await api.calendar.acknowledge(event.id);
          if (!acknowledged.acknowledged || stopped) continue;
          const body = event.title + (event.description ? ' — ' + event.description : '');
          console.notify('Calendar reminder: ' + body);
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            const alert = new Notification('HyperFamily calendar reminder', {
              body,
              tag: 'hyperfamily-calendar-' + event.id,
              requireInteraction: true,
            });
            alert.onclick = () => { window.focus(); alert.close(); };
          }
        }
      } catch {
        // A temporary API failure must not interrupt the console shell.
      }
    };
    void checkCalendarReminders();
    const timer = window.setInterval(() => void checkCalendarReminders(), 30_000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [console.notify]);

  const updateSidebarLabels = (show: boolean) => {
    setShowSidebarLabels(show);
    try { localStorage.setItem('hf-sidebar-show-labels', show ? 'true' : 'false'); }
    catch { /* the current session still keeps the preference */ }
  };

  useEffect(() => {
    document.documentElement.classList.toggle('light', theme === 'hyperfamily-light');
    document.documentElement.classList.toggle('dark', theme !== 'hyperfamily-light');
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('hf-theme-mode', theme);
  }, [theme]);

  useEffect(() => {
    document.title = `${pageTitle(route.page)} · HyperFamily Infrastructure`;
    window.scrollTo({ top: 0 });
  }, [route]);

  const navId = route.page === 'Branch' ? route.from ?? 'Branches'
    : route.page === 'BranchEditor' ? 'Branches'
    : route.page === 'DeviceEditor' ? 'Devices'
    : route.page === 'SwitchDetails' ? 'SwitchManager'
    : route.page === 'Notifications' ? 'Notifications'
    : route.page === 'Reports' ? 'Devices'
    : route.page;

  const view = (() => {
    switch (route.page) {
      case 'Dashboard': return <DashboardView />;
      case 'Branches': return <BranchesView />;
      case 'Branch': return <BranchView branchId={route.branchId} tab={route.tab} returnTo={route.from ?? 'Branches'} />;
      case 'BranchEditor': return <BranchEditorView branchId={route.branchId} />;
      case 'Devices': return <DevicesView />;
      case 'Reports': return <DevicesView key="reports" initialTab="reports" />;
      case 'DeviceEditor': return <DeviceEditorView deviceId={route.deviceId} />;
      case 'Monitoring': return <MonitoringView />;
      case 'Cameras': return <CamerasView />;
      case 'Topology': return <TopologyView />;
      case 'Diagnostics': return <DiagnosticsView />;
      case 'Notifications': return <NotificationsView />;
      case 'Settings': return <SettingsView showSidebarLabels={showSidebarLabels} onSidebarLabelsChange={updateSidebarLabels} theme={theme} onThemeChange={setTheme} />;
      case 'SwitchManager': return <SwitchManagerView />;
      case 'SwitchDetails': return <SwitchDetailsView deviceId={route.deviceId} tab={route.tab} />;
      case 'Terminal': return <TerminalView />;
      case 'RemoteDesktop': return <RemoteDesktopView targetType={route.targetType} targetId={route.targetId} />;
      case 'Credentials': return <CredentialManagerView />;
      case 'HelpCenter': return <HelpCenterView />;
      default: return <DashboardView />;
    }
  })();

  return (
    <div className="min-h-screen bg-background text-foreground">
      <Sidebar
        current={navId}
        onNavigate={(id) => navigate({ page: id } as never)}
        showLabels={showSidebarLabels}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
        user={console.user}
        onSignOut={console.signOut}
      />
      <div className="min-h-screen transition-[padding] duration-200 lg:pl-[15.5rem]">
        <button
          type="button"
          className="fixed left-3 top-3 z-30 grid size-9 place-items-center rounded-xl border border-border bg-card/95 text-foreground shadow-lg backdrop-blur lg:hidden"
          onClick={() => setMobileOpen(true)}
          aria-label="Open navigation"
        >
          <IconMenu2 className="size-5" />
        </button>
        <main data-page={route.page} className={cn('min-w-0 min-h-screen overflow-x-clip p-4 pt-14 lg:p-6', route.page === 'Dashboard' && 'dashboard-page', route.page === 'RemoteDesktop' && 'remote-desktop-main')}>
          {console.error && (
            <div className="mb-3 flex items-center gap-2 rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-xs text-error">
              <IconAlertTriangle className="size-4 shrink-0" /> {console.error}
            </div>
          )}
          <PageFrame page={route.page}>{view}</PageFrame>
        </main>
        {/**
          * The terminal is drawn on the Terminal page itself.
          *
          * Reported requirement: the terminal appears only on its own page, and no other page has one
          * along the bottom. The launcher stays — it is the small notice that says a session is still
          * running and takes you to the page — but the panel is gone from here.
          */}
        <TerminalLauncher />
        {console.notice && (
          <div className="fixed bottom-4 right-4 z-50 max-w-sm rounded-lg border border-border bg-card px-3 py-2 text-xs shadow-lg" role="status">
            {console.notice}
          </div>
        )}
      </div>
    </div>
  );
}

export function App({ user, onSignOut }: { user: string; onSignOut: () => void }) {
  return (
    <TooltipProvider delayDuration={200}>
      <ConsoleProvider user={user} onSignOut={onSignOut}>
        <TerminalProvider>
          <Shell />
        </TerminalProvider>
      </ConsoleProvider>
    </TooltipProvider>
  );
}
