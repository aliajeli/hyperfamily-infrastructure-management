import { useMemo, useState } from 'react';
import { IconBuildingWarehouse, IconPlus, IconSearch } from '@tabler/icons-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { isAttention } from '@/lib/status';
import { useConsole } from '@/state/use-console';
import { PageActions } from '@/components/layout/page-frame';

export function BranchesView() {
  const { branches, devices, navigate } = useConsole();
  const [query, setQuery] = useState('');

  const rows = useMemo(() => branches.map((branch) => {
    const branchDevices = devices.filter((device) => device.branch === branch.name);
    return {
      ...branch,
      devices: branchDevices.length,
      online: branchDevices.filter((device) => device.status === 'Online').length,
      // Unknown means "never measured", so it is not counted as attention.
      attention: branchDevices.filter((device) => isAttention(device.status)).length,
      // A branch where nothing has ever been measured must not read as healthy.
      measured: branchDevices.filter((device) => device.status !== 'Unknown').length,
    };
  }).filter((row) => (row.name + row.warehouseId + row.manager).toLowerCase().includes(query.toLowerCase())), [branches, devices, query]);

  return (
    <div className="flex flex-col gap-3">
      <PageActions><div className="flex flex-wrap items-center justify-end gap-2"><div className="relative w-full min-w-[180px] sm:w-auto"><IconSearch className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"/><Input aria-label="Search branches" value={query} onChange={(event)=>setQuery(event.target.value)} placeholder="Search branches…" className="w-full sm:w-64 pl-8"/></div><Button size="sm" onClick={()=>navigate({page:'BranchEditor'})}><IconPlus className="size-4"/> Add branch</Button></div></PageActions>

      <Card>
        <CardHeader>
          <div>
            <CardTitle className="flex items-center gap-1.5"><IconBuildingWarehouse className="size-4 text-primary" /> Branch registry</CardTitle>
            <CardDescription>{branches.length} registered locations · {devices.length} assigned devices</CardDescription>
          </div>
          <Badge variant="secondary">{rows.length} shown</Badge>
        </CardHeader>
        <CardContent className="px-2 pb-2 pt-3">
          <div className="w-full overflow-x-auto" role="region" aria-label="Branch registry table" tabIndex={0}>
          <Table>
            <THead>
              <TR>
                <TH>Branch</TH>
                <TH>Warehouse</TH>
                <TH>Manager</TH>
                <TH>Devices</TH>
                <TH>Health</TH>
                <TH className="text-right">Actions</TH>
              </TR>
            </THead>
            <TBody>
              {rows.map((row) => (
                <TR key={row.id}>
                  <TD>
                    <button type="button" className="rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2" aria-label={`Open branch ${row.name}`} onClick={() => navigate({ page: 'Branch', branchId: row.id })}>
                      <span className="block text-xs font-semibold hover:text-primary">{row.name}</span>
                      <span className="block text-[10px] text-muted-foreground">{row.managerPhone || 'No phone'}</span>
                    </button>
                  </TD>
                  <TD><code className="rounded bg-secondary px-1.5 py-0.5 text-[10px]">{row.warehouseId || '—'}</code></TD>
                  <TD className="text-xs">{row.manager || '—'}</TD>
                  <TD className="text-xs">{row.devices}</TD>
                  <TD>
                    <Badge
                      variant={row.attention > 0 ? 'warning' : row.devices > 0 && row.measured === 0 ? 'secondary' : row.devices === 0 ? 'secondary' : 'success'}
                    >
                      {row.attention > 0
                        ? `${row.attention} need review`
                        : row.devices === 0
                          ? 'no devices'
                          : row.measured === 0
                            ? 'not measured yet'
                            : 'healthy'}
                    </Badge>
                  </TD>
                  <TD className="text-right">
                    <div className="flex justify-end gap-1">
                      <Button variant="ghost" size="xs" onClick={() => navigate({ page: 'Branch', branchId: row.id })}>Open</Button>
                      <Button variant="ghost" size="xs" onClick={() => navigate({ page: 'BranchEditor', branchId: row.id })}>Edit</Button>
                    </div>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
          </div>
          {rows.length === 0 && <p className="p-6 text-center text-xs text-muted-foreground">No branches match this search.</p>}
        </CardContent>
      </Card>
    </div>
  );
}
