import { useEffect, useState } from 'react';
import { IconAlertTriangle, IconCheck, IconLoader2, IconShieldCheck, IconX } from '@tabler/icons-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, type OperationResult } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { ContextAction } from './port-context-menu';

const ACTION_TITLES: Partial<Record<ContextAction, string>> = {
  enable: 'Enable ports',
  disable: 'Disable ports',
  restart: 'Restart ports (5-second downtime)',
  vlan: 'Configure VLAN',
  description: 'Change description',
  speed: 'Set port speed',
  duplex: 'Set duplex mode',
  poe: 'Power over Ethernet',
};

const ACTION_VALUES: Partial<Record<ContextAction, { label: string; kind: 'text' | 'number' | 'choice'; options?: string[]; placeholder?: string }>> = {
  vlan: { label: 'VLAN id', kind: 'number', placeholder: '1–4094' },
  description: { label: 'Description', kind: 'text', placeholder: 'Max 200 characters' },
  speed: { label: 'Speed', kind: 'choice', options: ['auto', '10', '100', '1000', '2500', '5000', '10000'] },
  duplex: { label: 'Duplex', kind: 'choice', options: ['auto', 'full', 'half'] },
  poe: { label: 'PoE state', kind: 'choice', options: ['enable', 'disable'] },
};

type Props = {
  open: boolean;
  deviceId: string;
  action: ContextAction | null;
  interfaces: string[];
  terminalSessionId?: string;
  onClose: () => void;
  onFinished: (result: OperationResult) => void;
};

export function OperationDialog({ open, deviceId, action, interfaces, terminalSessionId, onClose, onFinished }: Props) {
  const [value, setValue] = useState('');
  const [result, setResult] = useState<OperationResult | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = action ? ACTION_VALUES[action] : undefined;
  const mapped = action && ACTION_TITLES[action] ? action : null;

  useEffect(() => {
    if (!open) {
      setValue('');
      setResult(null);
      setWarnings([]);
      setError('');
      setBusy(false);
    }
  }, [open]);

  useEffect(() => {
    if (mapped && field?.kind === 'choice' && !value) setValue(field.options?.[0] ?? '');
  }, [mapped, field, value]);

  const execute = async () => {
    if (!mapped || busy) return;
    setBusy(true);
    setError('');
    setResult(null);
    setWarnings([]);
    try {
      const payload = {
        action: mapped === 'poe' ? 'poe' : mapped,
        interfaces,
        ...(field ? { value: field.kind === 'number' ? Number(value) : value } : {}),
        ...(terminalSessionId ? { terminalSessionId } : {}),
      };
      // Validation and command generation stay in the backend. The operator no longer
      // has a separate Preview screen; one explicit action starts and verifies the change.
      const prepared = await api.switchManager.preview(deviceId, payload);
      setWarnings(prepared.warnings);
      if (prepared.blocked.length) throw new Error(prepared.blocked.join(' '));
      if (!prepared.commands.length) throw new Error('No commands were generated; nothing was sent.');
      const finished = await api.switchManager.execute(prepared.previewId);
      setResult(finished);
      onFinished(finished);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The change could not be completed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogContent className="w-[min(94vw,720px)]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-sm">
            <IconShieldCheck className="size-4 text-primary" />
            {mapped ? ACTION_TITLES[mapped] : 'Port action'}
          </DialogTitle>
          <DialogDescription className="text-[11px]">
            {interfaces.length} port{interfaces.length === 1 ? '' : 's'}: {interfaces.slice(0, 8).join(', ')}
            {interfaces.length > 8 ? ` and ${interfaces.length - 8} more` : ''}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          {field && !result && (
            <div className="flex flex-col gap-1.5">
              <Label className="text-[11px]">{field.label}</Label>
              {field.kind === 'choice' ? (
                <div className="flex flex-wrap gap-1">
                  {field.options?.map((option) => (
                    <button
                      key={option}
                      type="button"
                      className={cn(
                        'rounded border px-2.5 py-1 text-[11px]',
                        value === option ? 'border-primary bg-primary/15 text-primary' : 'border-border hover:bg-accent',
                      )}
                      onClick={() => setValue(option)}
                    >
                      {option}
                    </button>
                  ))}
                </div>
              ) : (
                <Input
                  value={value}
                  inputMode={field.kind === 'number' ? 'numeric' : 'text'}
                  placeholder={field.placeholder}
                  onChange={(event) => setValue(event.target.value)}
                />
              )}
            </div>
          )}

          {!result && !error && (
            <div className="rounded-lg border border-border bg-secondary/30 p-2.5 text-[11px] text-muted-foreground">
              The selected operation will be sent to the switch and its resulting state will be checked.
              {mapped === 'restart' ? ' Each selected port will be unavailable briefly.' : ''}
            </div>
          )}

          {warnings.map((warning) => (
            <p key={warning} className="flex items-start gap-1.5 text-[11px] text-warning">
              <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {warning}
            </p>
          ))}

          {result && (
            <div className="flex flex-col gap-2">
              <div
                className={cn(
                  'flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[11px]',
                  result.result === 'succeeded'
                    ? 'border-success/40 bg-success/10 text-success'
                    : result.result === 'partial'
                      ? 'border-warning/40 bg-warning/10 text-warning'
                      : 'border-error/40 bg-error/10 text-error',
                )}
              >
                {result.result === 'succeeded' ? <IconCheck className="size-4" /> : <IconAlertTriangle className="size-4" />}
                {result.result === 'succeeded'
                  ? 'Every port was verified on the device.'
                  : result.result === 'partial'
                    ? 'Some ports could not be verified. See the per-port result below.'
                    : 'The change did not take effect.'}
              </div>
              <div className="max-h-56 overflow-auto rounded-lg border border-border">
                <table className="w-full text-[11px]">
                  <thead className="bg-secondary/40 text-[10px] uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-2 py-1 text-left">Port</th>
                      <th className="px-2 py-1 text-left">Result</th>
                      <th className="px-2 py-1 text-left">Device reports</th>
                      <th className="px-2 py-1 text-left">Message</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.details.map((detail) => (
                      <tr key={detail.interfaceName} className="border-t border-border/60">
                        <td className="px-2 py-1 font-mono">{detail.interfaceName}</td>
                        <td className={cn('px-2 py-1', detail.status === 'succeeded' ? 'text-success' : detail.status === 'failed' ? 'text-error' : 'text-muted-foreground')}>
                          {detail.status}
                        </td>
                        <td className="px-2 py-1 text-muted-foreground">{detail.verified || '—'}</td>
                        <td className="px-2 py-1 text-muted-foreground">{detail.message || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {result.configBackupId && (
                <p className="text-[10px] text-muted-foreground">
                  The configuration was recorded before the change and is available in Settings → backups.
                </p>
              )}
            </div>
          )}

          {error && <p className="rounded border border-error/40 bg-error/10 px-2 py-1 text-[11px] text-error">{error}</p>}
        </div>

        <div className="mt-4 flex items-center justify-end gap-1.5">
          {!result ? (
            <>
              <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>Cancel</Button>
              <Button size="sm" variant={mapped === 'disable' ? 'destructive' : 'default'} onClick={() => void execute()} disabled={busy || !mapped || (Boolean(field) && !value)}>
                {busy ? <IconLoader2 className="size-4 animate-spin" /> : <IconShieldCheck className="size-4" />}
                {busy ? 'Applying…' : 'Apply changes'}
              </Button>
            </>
          ) : (
            <Button size="sm" onClick={onClose}><IconX className="size-4" /> Close</Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
