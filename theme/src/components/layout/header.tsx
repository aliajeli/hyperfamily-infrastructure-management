import { useEffect, useMemo, useRef, useState } from 'react';
import { IconBell, IconMenu2, IconSearch, IconUserCircle, IconX } from '@tabler/icons-react';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { api, type SystemStatus } from '@/lib/api';
import { isAttention } from '@/lib/status';
import { useConsole } from '@/state/use-console';
import type { Route } from '@/state/use-console';
import { cn } from '@/lib/utils';

type Theme =
  | 'hyperfamily-dark'
  | 'hyperfamily-light'
  | 'midnight-blue'
  | 'graphite'
  | 'ocean'
  | 'emerald'
  | 'sandstone';

type Hit = { key: string; label: string; sub: string; route: Route };

/**
 * Quick search over the inventory the console already holds: branches and
 * devices from the open session, no extra request per keystroke. A branch opens
 * its page, a switch opens Switch Manager's detail view, any other device lands
 * on the device list. Results only appear for a real query, and an empty result
 * says so instead of showing a dead panel.
 */
function useQuickSearch(query: string): Hit[] {
  const { branches, devices } = useConsole();
  return useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 1) return [];
    const branchHits: Hit[] = branches
      .filter((branch) => branch.name.toLowerCase().includes(q) || branch.warehouseId.toLowerCase().includes(q))
      .slice(0, 4)
      .map((branch) => ({
        key: `b:${branch.id}`,
        label: branch.name,
        sub: branch.warehouseId ? `Branch · warehouse ${branch.warehouseId}` : 'Branch',
        route: { page: 'Branch', branchId: branch.id },
      }));
    const deviceHits: Hit[] = devices
      .filter(
        (device) =>
          device.name.toLowerCase().includes(q) ||
          device.ip.toLowerCase().includes(q) ||
          device.type.toLowerCase().includes(q) ||
          device.branch.toLowerCase().includes(q),
      )
      .slice(0, 5)
      .map((device) => ({
        key: `d:${device.id}`,
        label: device.name,
        sub: `${device.type} · ${device.branch}${device.ip ? ` · ${device.ip}` : ''}`,
        route:
          device.type.toLowerCase() === 'switch'
            ? { page: 'SwitchDetails', deviceId: device.id }
            : { page: 'Devices' },
      }));
    return [...branchHits, ...deviceHits].slice(0, 8);
  }, [query, branches, devices]);
}

/** Honest service state: measured from the backend, never assumed. */
function useServiceStatus(): { state: 'checking' | 'online' | 'offline'; version: string } {
  const [state, setState] = useState<'checking' | 'online' | 'offline'>('checking');
  const [version, setVersion] = useState('');
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const status: SystemStatus = await api.system.status();
        if (!alive) return;
        setVersion(status.applicationVersion);
        setState(status.database.ready ? 'online' : 'offline');
      } catch {
        if (alive) setState('offline');
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 30_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);
  return { state, version };
}

export function Header({
  page,
  onOpenMobile,
  theme,
  onThemeChange,
  user,
  onSignOut,
}: {
  page: string;
  onOpenMobile: () => void;
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  user: string;
  onSignOut: () => void;
}) {
  const { navigate, devices } = useConsole();
  const service = useServiceStatus();

  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const searchRef = useRef<HTMLDivElement>(null);
  const hits = useQuickSearch(query);

  // Clicking away closes the result list; picking a row uses onMouseDown so it
  // fires before this blur does.
  useEffect(() => {
    if (!open) return;
    const onDocDown = (event: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [open]);

  useEffect(() => setActive(0), [query]);

  const pick = (hit: Hit) => {
    navigate(hit.route);
    setQuery('');
    setOpen(false);
  };

  /** Attention count comes from measured device status only. */
  const attention = devices.filter((device) => isAttention(device.status)).length;

  return (
    <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-border bg-background/85 px-4 backdrop-blur-md lg:px-6">
      <Button variant="ghost" size="iconSm" className="lg:hidden" onClick={onOpenMobile} aria-label="Open menu">
        <IconMenu2 className="size-5" />
      </Button>

      <div className="min-w-0">
        <p className="hidden truncate text-[10px] uppercase tracking-[0.14em] text-muted-foreground sm:block">
          HyperFamily · LAN workspace
        </p>
        <h1 className="truncate text-base font-semibold leading-tight">{page}</h1>
      </div>

      <div className="ml-auto flex items-center gap-2">
        <Button
          variant="ghost"
          size="iconSm"
          className="md:hidden"
          aria-label={mobileSearchOpen ? 'Close search' : 'Open search'}
          aria-expanded={mobileSearchOpen}
          onClick={() => {
            setMobileSearchOpen((value) => !value);
            setOpen(false);
          }}
        >
          {mobileSearchOpen ? <IconX className="size-4" /> : <IconSearch className="size-4" />}
        </Button>
        <div ref={searchRef} className="relative hidden md:block">
          <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setOpen(false);
                event.currentTarget.blur();
              } else if (event.key === 'ArrowDown' && hits.length > 0) {
                event.preventDefault();
                setOpen(true);
                setActive((index) => Math.min(index + 1, hits.length - 1));
              } else if (event.key === 'ArrowUp' && hits.length > 0) {
                event.preventDefault();
                setActive((index) => Math.max(index - 1, 0));
              } else if (event.key === 'Enter' && open && hits[active]) {
                event.preventDefault();
                pick(hits[active]);
              }
            }}
            placeholder="Search branches, devices…"
            role="combobox"
            aria-expanded={open && query.trim().length > 0}
            aria-controls="header-search-results"
            aria-autocomplete="list"
            aria-label="Search branches and devices"
            className="h-9 w-56 pl-8 pr-8 text-xs xl:w-72"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setQuery('');
                setOpen(false);
              }}
            >
              <IconX className="size-3.5" />
            </button>
          )}
          {open && query.trim().length > 0 && (
            <div
              id="header-search-results"
              role="listbox"
              aria-label="Search results"
              className="absolute left-0 top-[calc(100%+6px)] z-30 w-72 overflow-hidden rounded-md border border-border bg-popover shadow-lg"
            >
              {hits.length === 0 ? (
                <p className="px-3 py-2.5 text-xs text-muted-foreground">No branches or devices match “{query.trim()}”.</p>
              ) : (
                hits.map((hit, index) => (
                  <button
                    key={hit.key}
                    type="button"
                    role="option"
                    aria-selected={index === active}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => pick(hit)}
                    className={cn(
                      'flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left transition-colors',
                      index === active ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
                    )}
                  >
                    <span className="w-full truncate text-xs font-semibold">{hit.label}</span>
                    <span className="w-full truncate text-[10px] text-muted-foreground">{hit.sub}</span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        {mobileSearchOpen && (
          <div className="absolute left-3 right-3 top-[calc(100%+6px)] z-40 rounded-lg border border-border bg-popover p-2 shadow-xl md:hidden">
            <div className="relative">
              <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                autoFocus
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setOpen(true);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    setMobileSearchOpen(false);
                    setOpen(false);
                  } else if (event.key === 'ArrowDown' && hits.length > 0) {
                    event.preventDefault();
                    setOpen(true);
                    setActive((index) => Math.min(index + 1, hits.length - 1));
                  } else if (event.key === 'ArrowUp' && hits.length > 0) {
                    event.preventDefault();
                    setActive((index) => Math.max(index - 1, 0));
                  } else if (event.key === 'Enter' && open && hits[active]) {
                    event.preventDefault();
                    pick(hits[active]);
                    setMobileSearchOpen(false);
                  }
                }}
                placeholder="Search branches, devices…"
                aria-label="Search branches and devices"
                className="h-10 pl-8 text-sm"
              />
            </div>
            {query.trim().length > 0 && (
              <div className="mt-2 max-h-[min(50vh,320px)] overflow-y-auto rounded-md border border-border" role="listbox" aria-label="Search results">
                {hits.length === 0 ? (
                  <p className="px-3 py-3 text-xs text-muted-foreground">No branches or devices match “{query.trim()}”.</p>
                ) : hits.map((hit, index) => (
                  <button
                    key={hit.key}
                    type="button"
                    role="option"
                    aria-selected={index === active}
                    onClick={() => {
                      pick(hit);
                      setMobileSearchOpen(false);
                    }}
                    className={cn(
                      'flex min-h-11 w-full flex-col items-start justify-center gap-0.5 border-b border-border/60 px-3 py-2 text-left last:border-0',
                      index === active ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
                    )}
                  >
                    <span className="w-full truncate text-xs font-semibold">{hit.label}</span>
                    <span className="w-full truncate text-[10px] text-muted-foreground">{hit.sub}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {service.state === 'online' ? (
          <Badge variant="success" className="hidden items-center gap-1.5 md:inline-flex" title={`Application version ${service.version}`}>
            <span className="size-1.5 rounded-full bg-success" />
            Service online
          </Badge>
        ) : service.state === 'offline' ? (
          <Badge variant="error" className="hidden items-center gap-1.5 md:inline-flex" title="The backend did not answer its status endpoint">
            <span className="size-1.5 rounded-full bg-error" />
            Service unreachable
          </Badge>
        ) : (
          <Badge variant="secondary" className="hidden items-center gap-1.5 md:inline-flex">
            <span className="size-1.5 animate-pulse rounded-full bg-muted-foreground" />
            Checking service…
          </Badge>
        )}

        <label className="hidden items-center gap-1.5 sm:flex">
          <span className="sr-only">Application theme</span>
          <select
            value={theme}
            onChange={(event) => onThemeChange(event.target.value as Theme)}
            aria-label="Application theme"
            className="h-8 max-w-36 rounded-md border border-border bg-card px-2 text-[10px] text-foreground outline-none focus:ring-2 focus:ring-ring"
          >
            <option value="hyperfamily-dark">HyperFamily Dark</option>
            <option value="hyperfamily-light">HyperFamily Light</option>
            <option value="midnight-blue">Midnight Blue</option>
            <option value="graphite">Graphite</option>
            <option value="ocean">Ocean</option>
            <option value="emerald">Emerald</option>
            <option value="sandstone">Sandstone</option>
          </select>
        </label>

        <Button
          variant="ghost"
          size="iconSm"
          className="relative"
          aria-label={attention > 0 ? `Notifications, ${attention} device${attention === 1 ? '' : 's'} need attention` : 'Notifications'}
          title={attention > 0 ? `${attention} device${attention === 1 ? '' : 's'} need attention` : 'No devices need attention'}
          onClick={() => navigate({ page: 'Notifications' })}
        >
          <IconBell className="size-4" />
          {attention > 0 && <span className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-error" />}
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button className="flex items-center gap-2 rounded-md px-1 py-1 transition-colors hover:bg-accent" aria-label="Account">
              <Avatar className="size-8">
                <AvatarFallback>{(user.slice(0, 2) || 'HF').toUpperCase()}</AvatarFallback>
              </Avatar>
              <span className="hidden text-left xl:block">
                <span className="block text-xs font-semibold leading-tight">{user}</span>
                <span className="block text-[10px] text-muted-foreground">Administrator</span>
              </span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>Account</DropdownMenuLabel>
            <DropdownMenuItem disabled>
              <IconUserCircle /> Profile · not available
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => navigate({ page: 'Settings' })}>Settings</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-error focus:text-error" onSelect={onSignOut}>
              Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
