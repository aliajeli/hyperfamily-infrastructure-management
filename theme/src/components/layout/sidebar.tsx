import { useEffect, useState } from 'react';
import { IconChevronLeft, IconX } from '@tabler/icons-react';
import { cn } from '@/lib/utils';
import { navGroups } from './nav-config';
import { Badge } from '@/components/ui/badge';

export function Sidebar({
  current,
  onNavigate,
  showLabels,
  mobileOpen,
  onCloseMobile,
}: {
  current: string;
  onNavigate: (page: string) => void;
  showLabels: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}) {
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({ Workspace: true, Operations: true, System: true });

  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseMobile();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen, onCloseMobile]);

  return (
    <>
      {mobileOpen && (
        <button
          type="button"
          className="fixed inset-0 z-30 cursor-default bg-black/60 lg:hidden"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          tabIndex={-1}
        />
      )}
      <aside
        aria-label="Main navigation"
        className={cn(
          'fixed inset-y-0 left-0 z-40 flex w-[15.5rem] flex-col border-r border-sidebar-border bg-sidebar transition-transform duration-200',
          mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0',
        )}
      >
        <div className="flex h-16 shrink-0 items-center gap-2.5 px-4">
          <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-cyan-400 to-teal-600 text-base font-extrabold text-slate-950 shadow-md">
            H
          </div>
          <div className="min-w-0">
            <p className="truncate text-xs font-bold tracking-wide text-white">
              HYPER<span className="text-primary">FAMILY</span>
            </p>
            <p className="truncate text-[10px] tracking-[0.14em] text-sidebar-foreground/70">INFRASTRUCTURE</p>
          </div>
          <button className="ml-auto rounded-md p-1 text-sidebar-foreground lg:hidden" onClick={onCloseMobile} aria-label="Close menu">
            <IconX className="size-4" />
          </button>
        </div>

        <nav className="min-h-0 flex-1 space-y-3 overflow-y-auto px-2 py-3">
          {navGroups.map((group) => (
            <section key={group.title}>
              <button
                type="button"
                aria-expanded={Boolean(openGroups[group.title])}
                className="mb-1 flex min-h-7 w-full items-center justify-between rounded px-2 text-[10px] font-semibold uppercase tracking-[0.12em] text-sidebar-foreground/70 transition-colors hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                onClick={() => setOpenGroups((state) => ({ ...state, [group.title]: !state[group.title] }))}
              >
                {group.title}
                <IconChevronLeft className={cn('size-3 transition-transform', openGroups[group.title] && '-rotate-90')} />
              </button>
              {openGroups[group.title] && (
                <ul className="grid grid-cols-2 gap-1.5">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const active = current === item.id;
                    return (
                      <li key={item.id} className="min-w-0">
                        <button
                          type="button"
                          onClick={() => {
                            onNavigate(item.id);
                            onCloseMobile();
                          }}
                          title={item.label}
                          aria-label={item.label}
                          aria-current={active ? 'page' : undefined}
                          className={cn(
                            'group relative flex min-h-[4.15rem] w-full flex-col items-center justify-center gap-1.5 rounded-lg border px-1.5 py-2 text-center transition-colors',
                            active
                              ? 'border-sidebar-accent-foreground/20 bg-sidebar-accent text-sidebar-accent-foreground shadow-sm'
                              : 'border-transparent text-sidebar-foreground hover:border-sidebar-border hover:bg-sidebar-accent/50 hover:text-foreground',
                            !showLabels && 'min-h-[3.5rem]',
                          )}
                        >
                          <span className={cn('grid size-8 shrink-0 place-items-center rounded-md', active ? 'bg-sidebar-accent-foreground/10' : 'bg-sidebar-accent/40')}>
                            <Icon className="size-5" stroke={1.7} />
                          </span>
                          {showLabels && <span className="line-clamp-2 w-full text-[10px] font-medium leading-tight">{item.label}</span>}
                          {showLabels && item.badge && (
                            <Badge variant="outline" className="absolute right-1 top-1 px-1 py-0 text-[8px] uppercase">
                              {item.badge}
                            </Badge>
                          )}
                          {active && <span aria-hidden="true" className="absolute inset-x-2 bottom-0 h-[2px] rounded-full bg-sidebar-accent-foreground" />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          ))}
        </nav>

        <div className="shrink-0 border-t border-sidebar-border p-3">
          <div className="rounded-lg border border-sidebar-border bg-sidebar-accent/40 px-3 py-2.5">
            <p className="text-[10px] font-semibold text-foreground">Local Windows service</p>
            <p className="mt-1 text-[9px] leading-relaxed text-sidebar-foreground">Everything runs on this machine. No cloud dependency.</p>
          </div>
        </div>
      </aside>
    </>
  );
}
