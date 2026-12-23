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
          className="fixed inset-0 z-30 cursor-default bg-black/60 backdrop-blur-[2px] lg:hidden"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          tabIndex={-1}
        />
      )}
      <aside
        aria-label="Main navigation"
        className={cn(
          'fixed inset-y-0 left-0 z-40 flex w-[15.5rem] flex-col overflow-hidden border-r border-sidebar-border bg-gradient-to-b from-sidebar via-sidebar to-sidebar-accent/20 shadow-[8px_0_30px_rgba(0,0,0,0.10)] transition-transform duration-200',
          mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0',
        )}
      >
        <div className="relative flex h-16 shrink-0 items-center gap-2.5 border-b border-sidebar-border/80 bg-gradient-to-r from-sidebar-accent/30 via-transparent to-primary/5 px-4">
          <div className="grid size-9 shrink-0 place-items-center rounded-xl border border-primary/20 bg-gradient-to-br from-cyan-400 via-teal-500 to-teal-700 text-base font-extrabold text-slate-950 shadow-[0_4px_14px_rgba(0,165,181,0.25)]">
            H
          </div>
          <div className="min-w-0">
            <p className="truncate text-xs font-extrabold tracking-[0.08em] text-foreground">
              HYPER<span className="text-primary">FAMILY</span>
            </p>
            <p className="mt-0.5 truncate text-[9px] font-medium tracking-[0.2em] text-sidebar-foreground/65">INFRASTRUCTURE</p>
          </div>
          <button className="ml-auto rounded-lg p-1.5 text-sidebar-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground lg:hidden" onClick={onCloseMobile} aria-label="Close menu">
            <IconX className="size-4" />
          </button>
        </div>

        <nav className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-4">
          {navGroups.map((group) => (
            <section key={group.title}>
              <button
                type="button"
                aria-expanded={Boolean(openGroups[group.title])}
                className="mb-2 flex min-h-7 w-full items-center gap-2 rounded-lg px-1.5 text-[9px] font-bold uppercase tracking-[0.16em] text-sidebar-foreground/75 transition-colors hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                onClick={() => setOpenGroups((state) => ({ ...state, [group.title]: !state[group.title] }))}
              >
                <span className="size-1.5 shrink-0 rounded-full bg-primary/80 shadow-[0_0_7px_color-mix(in_srgb,var(--primary)_55%,transparent)]" />
                <span>{group.title}</span>
                <span className="h-px min-w-0 flex-1 bg-sidebar-border/80" />
                <IconChevronLeft className={cn('size-3 shrink-0 transition-transform duration-200', openGroups[group.title] && '-rotate-90')} />
              </button>
              {openGroups[group.title] && (
                <ul className="grid grid-cols-3 gap-1.5">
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
                            'group relative flex min-h-[4.35rem] w-full flex-col items-center justify-center gap-1.5 rounded-xl border px-1 py-2 text-center transition-all duration-200 ease-out focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary',
                            active
                              ? 'border-primary/30 bg-gradient-to-b from-primary/15 to-sidebar-accent/70 text-sidebar-accent-foreground shadow-[0_4px_14px_color-mix(in_srgb,var(--primary)_12%,transparent)]'
                              : 'border-transparent bg-sidebar-accent/15 text-sidebar-foreground hover:-translate-y-0.5 hover:border-sidebar-border hover:bg-sidebar-accent/65 hover:text-foreground hover:shadow-sm',
                            !showLabels && 'min-h-[3.55rem]',
                          )}
                        >
                          <span className={cn(
                            'grid size-7 shrink-0 place-items-center rounded-lg border transition-colors',
                            active
                              ? 'border-primary/20 bg-primary/15 text-primary'
                              : 'border-sidebar-border/50 bg-sidebar-accent/45 text-sidebar-foreground group-hover:border-primary/20 group-hover:bg-primary/10 group-hover:text-primary',
                          )}>
                            <Icon className="size-[17px]" stroke={1.8} />
                          </span>
                          {showLabels && <span className="line-clamp-2 w-full text-[9px] font-semibold leading-[1.25] tracking-[-0.01em]">{item.label}</span>}
                          {showLabels && item.badge && (
                            <Badge variant="outline" className="absolute -right-1 -top-1 min-h-0 border-warning/40 bg-sidebar px-1 py-0 text-[7px] font-bold uppercase leading-3 text-warning shadow-sm">
                              {item.badge}
                            </Badge>
                          )}
                          {active && <span aria-hidden="true" className="absolute inset-x-2 bottom-0 h-[2px] rounded-full bg-primary shadow-[0_0_8px_var(--primary)]" />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          ))}
        </nav>

        <div className="shrink-0 border-t border-sidebar-border/80 bg-gradient-to-t from-sidebar-accent/20 to-transparent p-3">
          <div className="rounded-xl border border-sidebar-border/80 bg-sidebar-accent/30 px-3 py-2.5 shadow-inner">
            <div className="flex items-center gap-2">
              <span className="size-1.5 rounded-full bg-success shadow-[0_0_8px_var(--success)]" />
              <p className="text-[10px] font-bold text-foreground">Local Windows service</p>
            </div>
            <p className="mt-1.5 pl-3.5 text-[9px] leading-relaxed text-sidebar-foreground/75">Everything runs on this machine. No cloud dependency.</p>
          </div>
        </div>
      </aside>
    </>
  );
}
