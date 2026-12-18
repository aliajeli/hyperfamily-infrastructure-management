import { IconBell, IconMenu2, IconSearch, IconUserCircle } from '@tabler/icons-react';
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
  theme: 'hyperfamily-dark' | 'hyperfamily-light' | 'midnight-blue' | 'graphite' | 'ocean' | 'emerald' | 'sandstone';
  onThemeChange: (theme: 'hyperfamily-dark' | 'hyperfamily-light' | 'midnight-blue' | 'graphite' | 'ocean' | 'emerald' | 'sandstone') => void;
  user: string;
  onSignOut: () => void;
}) {
  return (
    <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-border bg-background/85 px-4 backdrop-blur-md lg:px-6">
      <Button variant="ghost" size="iconSm" className="lg:hidden" onClick={onOpenMobile} aria-label="Open menu">
        <IconMenu2 className="size-5" />
      </Button>

      <div className="hidden min-w-0 sm:block">
        <p className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">HyperFamily · LAN workspace</p>
        <h1 className="truncate text-base font-semibold leading-tight">{page}</h1>
      </div>

      <div className="ml-auto flex items-center gap-2">
        <div className="relative hidden md:block">
          <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input placeholder="Search branches, devices…" className="h-9 w-56 pl-8 text-xs xl:w-72" />
        </div>

        <Badge variant="success" className="hidden items-center gap-1.5 md:inline-flex">
          <span className="size-1.5 rounded-full bg-success" />
          Service online
        </Badge>

        <label className="hidden items-center gap-1.5 sm:flex">
          <span className="sr-only">Application theme</span>
          <select
            value={theme}
            onChange={(event) => onThemeChange(event.target.value as typeof theme)}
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

        <Button variant="ghost" size="iconSm" className="relative" aria-label="Notifications">
          <IconBell className="size-4" />
          <span className="absolute right-2 top-2 size-1.5 rounded-full bg-error" />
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
            <DropdownMenuItem>
              <IconUserCircle /> Profile
            </DropdownMenuItem>
            <DropdownMenuItem>Settings</DropdownMenuItem>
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
