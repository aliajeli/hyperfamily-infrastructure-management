import { useEffect, useState } from 'react';
import { IconChevronLeft, IconLayoutSidebarLeftCollapse, IconLayoutSidebarLeftExpand, IconX } from '@tabler/icons-react';
import { cn } from '@/lib/utils';
import { navGroups } from './nav-config';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

export function Sidebar({
  current,
  onNavigate,
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
}: {
  current: string;
  onNavigate: (page: string) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}) {
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({ Workspace: true, Operations: true, System: true });

  // Escape dismisses the mobile drawer, matching the overlay click.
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
          'fixed inset-y-0 left-0 z-40 flex flex-col border-r border-sidebar-border bg-sidebar transition-[width,transform] duration-200',
          collapsed ? 'w-[4.625rem]' : 'w-[15.5rem]',
          mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0',
        )}
      >
        <div className={cn('flex h-16 shrink-0 items-center gap-2.5 px-4', collapsed && 'justify-center px-0')}>
          <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-cyan-400 to-teal-600 text-base font-extrabold text-slate-950 shadow-md">
            H
          </div>
          {!collapsed && (
            <div className="min-w-0">
              <p className="truncate text-xs font-bold tracking-wide text-white">
                HYPER<span className="text-primary">FAMILY</span>
              </p>
              <p className="truncate text-[10px] tracking-[0.14em] text-sidebar-foreground/70">INFRASTRUCTURE</p>
            </div>
          )}
          <button className="ml-auto rounded-md p-1 text-sidebar-foreground lg:hidden" onClick={onCloseMobile} aria-label="Close menu">
            <IconX className="size-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-4 overflow-y-auto px-2 py-3">
          {navGroups.map((group) => (
            <div key={group.title}>
              {!collapsed && (
                <button
                  type="button"
                  aria-expanded={Boolean(openGroups[group.title])}
                  className="mb-1 flex min-h-9 w-full items-center justify-between rounded px-2 text-[10px] font-semibold uppercase tracking-[0.12em] text-sidebar-foreground/70 transition-colors hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                  onClick={() => setOpenGroups((state) => ({ ...state, [group.title]: !state[group.title] }))}
                >
                  {group.title}
                  <IconChevronLeft className={cn('size-3 transition-transform', openGroups[group.title] && '-rotate-90')} />
                </button>
              )}
              {(openGroups[group.title] || collapsed) && (
                <ul className="space-y-0.5">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const active = current === item.id;
                    return (
                      <li key={item.id}>
                        <button
                          onClick={() => {
                            onNavigate(item.id);
                            onCloseMobile();
                          }}
                          title={collapsed ? item.label : undefined}
                          aria-current={active ? 'page' : undefined}
                          className={cn(
                            'group relative flex min-h-10 w-full items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium transition-colors sm:min-h-9',
                            collapsed && 'justify-center px-0',
                            active
                              ? 'bg-sidebar-accent text-sidebar-accent-foreground shadow-sm'
                              : 'text-sidebar-foreground hover:bg-sidebar-accent/50 hover:text-foreground',
                          )}
                        >
                          {/* The active marker makes the current page obvious in every palette,
                              including themes where the accent fill alone is subtle. */}
                          {active && (
                            <span
                              aria-hidden="true"
                              className={cn(
                                'absolute inset-y-1.5 left-0 w-[3px] rounded-full bg-sidebar-accent-foreground',
                                collapsed && 'inset-y-2',
                              )}
                            />
                          )}
                          <Icon className="size-[18px] shrink-0" stroke={1.7} />
                          {!collapsed && <span className="flex-1 truncate text-left">{item.label}</span>}
                          {!collapsed && item.badge && (
                            <Badge variant="outline" className="px-1.5 py-0 text-[9px] uppercase">
                              {item.badge}
                            </Badge>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ))}
        </nav>

        <div className="shrink-0 border-t border-sidebar-border p-2">
          {!collapsed && (
            <div className="mb-2 rounded-lg border border-sidebar-border bg-sidebar-accent/40 p-3">
              <p className="text-[11px] font-semibold text-foreground">Local Windows service</p>
              <p className="mt-1 text-[10px] leading-relaxed text-sidebar-foreground">
                Everything runs on this machine. No cloud dependency.
              </p>
            </div>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-center text-sidebar-foreground"
            onClick={onToggleCollapse}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
          >
            {collapsed ? <IconLayoutSidebarLeftExpand className="size-4" /> : <IconLayoutSidebarLeftCollapse className="size-4" />}
            {!collapsed && <span className="text-xs">Collapse</span>}
          </Button>
        </div>
      </aside>
    </>
  );
}
