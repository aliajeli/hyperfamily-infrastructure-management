import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { navGroups } from '@/components/layout/nav-config';

/**
 * Stage-1 placeholder. The production app keeps its existing pages untouched;
 * this view only proves the shell, navigation and typography in the new theme.
 */
export function PlaceholderView({ page }: { page: string }) {
  const item = navGroups.flatMap((group) => group.items).find((entry) => entry.id === page);
  const Icon = item?.icon;
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            {Icon && <Icon className="size-4 text-primary" />} {page}
          </CardTitle>
          <CardDescription>Theme stage 1 — the shell and components are ready for this page.</CardDescription>
        </div>
        <Badge variant="outline">Not migrated yet</Badge>
      </CardHeader>
      <CardContent className="space-y-2 text-xs leading-relaxed text-muted-foreground">
        <p>
          The dashboard is fully rebuilt in this theme and reads live data from the local service. The remaining pages still
          live in the existing application and keep working exactly as before.
        </p>
        <p>Once you approve the look, each page is ported one by one and nothing in the current app breaks in the meantime.</p>
      </CardContent>
    </Card>
  );
}
