import { useEffect, useState } from 'react';
import { IconAlertTriangle, IconCheck, IconLoader2, IconPlus, IconTrash } from '@tabler/icons-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type ManagedVlan, type VlanChangeResult } from '@/lib/api';
import { cn } from '@/lib/utils';

/**
 * Create, rename and delete a VLAN on the switch.
 *
 * The VLAN list was read-only, which left a name typo or a VLAN that should not
 * exist as something to fix in a terminal. This dialog is the smallest honest
 * shape of a change: the operator says what they want, the switch's own answer is
 * shown afterwards, and the list is replaced by what the device reports rather
 * than by what we asked for.
 */

export type VlanDialogMode = { kind: 'create' } | { kind: 'rename'; vlan: ManagedVlan } | { kind: 'delete'; vlan: ManagedVlan };

type Props = {
  open: boolean;
  deviceId: string;
  mode: VlanDialogMode | null;
  onClose: () => void;
  onFinished: (result: VlanChangeResult) => void;
};

export function VlanDialog({ open, deviceId, mode, onClose, onFinished }: Props) {
  const [vlanId, setVlanId] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<VlanChangeResult | null>(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError('');
    setResult(null);
    setBusy(false);
    setConfirming(false);
    if (mode?.kind === 'create') {
      setVlanId('');
      setName('');
    } else if (mode) {
      setVlanId(String(mode.vlan.vlanId));
      setName(mode.vlan.name);
    }
  }, [open, mode]);

  const submit = async () => {
    if (!mode) return;
    setBusy(true);
    setError('');
    try {
      const id = Number(vlanId);
      const answer =
        mode.kind === 'create'
          ? await api.switchManager.createVlan(deviceId, { vlanId: id, name: name.trim() })
          : mode.kind === 'rename'
            ? await api.switchManager.renameVlan(deviceId, mode.vlan.vlanId, name.trim())
            : await api.switchManager.deleteVlan(deviceId, mode.vlan.vlanId);
      setResult(answer);
      onFinished(answer);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The VLAN change was not accepted.');
    } finally {
      setBusy(false);
    }
  };

  const title =
    mode?.kind === 'create' ? 'Create VLAN' : mode?.kind === 'rename' ? `Rename VLAN ${mode.vlan.vlanId}` : mode ? `Delete VLAN ${mode.vlan.vlanId}` : 'VLAN';
  const destructive = mode?.kind === 'delete';
  const memberPorts = mode && mode.kind !== 'create' ? mode.vlan.interfaces : [];

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogContent className="w-[min(94vw,640px)]">
        <DialogHeader>
          <DialogTitle className="text-sm">{title}</DialogTitle>
          <DialogDescription className="text-[11px]">
            {destructive
              ? 'The VLAN is removed from the switch. Ports must not still belong to it.'
              : 'The change is sent to the switch and then read back; what the switch reports is what is shown.'}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          {!result && mode?.kind === 'create' && (
            <div className="flex flex-col gap-1.5">
              <Label className="text-[11px]">VLAN id</Label>
              <Input
                value={vlanId}
                inputMode="numeric"
                placeholder="1–4094"
                className="h-8 font-mono text-[11px]"
                onChange={(event) => setVlanId(event.target.value)}
              />
            </div>
          )}

          {!result && mode?.kind !== 'delete' && (
            <div className="flex flex-col gap-1.5">
              <Label className="text-[11px]">Name</Label>
              <Input
                value={name}
                placeholder="e.g. cameras"
                className="h-8 text-[11px]"
                onChange={(event) => setName(event.target.value)}
              />
              <p className="text-[10px] text-muted-foreground">
                Letters, digits, dot, dash, underscore and spaces; up to 32 characters.
              </p>
            </div>
          )}

          {destructive && memberPorts.length > 0 && (
            <div className="rounded border border-error/40 bg-error/10 p-2 text-[11px] text-error">
              {memberPorts.length} port{memberPorts.length === 1 ? '' : 's'} still belong to this VLAN ({memberPorts.slice(0, 8).join(', ')}
              {memberPorts.length > 8 ? ', …' : ''}). Move them to another VLAN first; the switch will reject the delete.
            </div>
          )}

          {error && (
            <div className="flex items-start gap-1.5 rounded border border-error/40 bg-error/10 p-2 text-[11px] text-error">
              <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span className="whitespace-pre-wrap break-words">{error}</span>
            </div>
          )}

          {result && (
            <div className="flex flex-col gap-2">
              <div
                className={cn(
                  'flex items-center gap-2 rounded border px-2 py-1.5 text-[11px]',
                  result.result === 'succeeded'
                    ? 'border-success/40 bg-success/10 text-success'
                    : 'border-error/40 bg-error/10 text-error',
                )}
              >
                {result.result === 'succeeded' ? <IconCheck className="size-4" /> : <IconAlertTriangle className="size-4" />}
                {result.message}
              </div>
              <div>
                <p className="mb-1 text-[11px] font-semibold">Commands sent</p>
                <pre className="max-h-32 overflow-auto rounded border border-border bg-background p-2 text-[11px]">
                  {result.commands.join('\n') || '(none)'}
                </pre>
              </div>
              {result.output && (
                <div>
                  <p className="mb-1 text-[11px] font-semibold">Switch answered</p>
                  <pre className="max-h-40 overflow-auto rounded border border-border bg-background p-2 text-[11px] whitespace-pre-wrap">
                    {result.output}
                  </pre>
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-1.5">
            {result ? (
              <Button size="sm" variant="outline" onClick={onClose}>
                Close
              </Button>
            ) : (
              <>
                <Button size="sm" variant="ghost" onClick={onClose} disabled={busy}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  variant={destructive ? 'destructive' : 'default'}
                  disabled={busy || (destructive && !confirming && memberPorts.length > 0)}
                  onClick={() => {
                    if (destructive && !confirming) {
                      setConfirming(true);
                      return;
                    }
                    void submit();
                  }}
                >
                  {busy ? <IconLoader2 className="size-3.5 animate-spin" /> : destructive ? <IconTrash className="size-3.5" /> : <IconPlus className="size-3.5" />}
                  {destructive ? (confirming ? 'Delete anyway' : 'Delete VLAN') : mode?.kind === 'rename' ? 'Save name' : 'Create VLAN'}
                </Button>
              </>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
