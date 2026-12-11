import { useEffect, useState } from 'react';
import { IconAlertTriangle, IconCheck, IconLoader2, IconPlugConnected } from '@tabler/icons-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api, type SwitchConnection } from '@/lib/api';

/**
 * The switch's connection settings, as a pop-up on its own card.
 *
 * Reported requirement: an icon on the switch card opens exactly four fields — the connection type,
 * the username, the password and the enable password — and the read then uses them.
 *
 * ## Why this is not the Settings tab
 *
 * It was the Settings tab. That tab held the connection form, the capability list and the FTP
 * account on one page, three screens away from the port map an operator is actually reading. The
 * tab is gone: what the read needs is here, where the switch is, and the page it opens onto is the
 * port map.
 *
 * ## What is saved, and what is only used
 *
 * Anything typed is used for the **read that follows**, and nothing else: a password typed here
 * must not silently replace the stored one for every later read, and it is not written to the
 * database until the operator presses *Save on the switch*. So the pop-up has two exits — *Read
 * switch* uses the values once, *Save* stores them — and the second is explicit.
 */

export type ConnectionInput = {
  protocol: 'ssh' | 'telnet';
  username: string;
  password: string;
  enableSecret: string;
};

type Props = {
  open: boolean;
  deviceId: string;
  deviceName: string;
  address: string;
  connection: SwitchConnection | null;
  onClose: () => void;
  /** Type the values in and start the read, without storing anything. */
  onRead: (input: ConnectionInput) => void;
  /** Store the values, then close. */
  onSaved: () => Promise<void> | void;
  notify: (message: string) => void;
};

export function ConnectionDialog({ open, deviceId, deviceName, address, connection, onClose, onRead, onSaved, notify }: Props) {
  const [protocol, setProtocol] = useState<'ssh' | 'telnet'>('ssh');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [enableSecret, setEnableSecret] = useState('');
  const [port, setPort] = useState('22');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  /**
   * The form starts from what is stored, and never from a secret.
   *
   * A stored password is reported as present, not shown: it cannot be read back, so the field is
   * empty with "leave blank to keep" — and a blank field on save means "keep", which is why the
   * two exits differ in what they send.
   */
  useEffect(() => {
    if (!open) {
      setPassword('');
      setEnableSecret('');
      setError('');
      setBusy('');
      return;
    }
    const next = connection?.protocol === 'telnet' ? 'telnet' : 'ssh';
    setProtocol(next);
    setUsername(connection?.username ?? '');
    setPort(String(connection?.sshPort ?? (next === 'telnet' ? 23 : 22)));
  }, [open, connection]);

  const typed = (): ConnectionInput => ({ protocol, username, password, enableSecret });

  const save = async () => {
    setBusy('save');
    setError('');
    try {
      await api.switchManager.saveCredentials(deviceId, {
        protocol,
        username,
        sshPort: Number(port),
        // A blank field means "keep what is stored", so it is not sent at all.
        ...(password ? { password } : {}),
        ...(enableSecret ? { enableSecret } : {}),
      });
      setPassword('');
      setEnableSecret('');
      notify('Connection settings saved. Secrets are stored encrypted and never shown again.');
      await onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The settings could not be saved.');
    } finally {
      setBusy('');
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="text-sm">Connection — {deviceName}</DialogTitle>
          <DialogDescription className="text-[11px]">
            How the console reaches <span className="font-mono">{address || 'this switch'}</span>. A password typed here is
            kept in memory until you press <span className="font-medium">Save</span>.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2.5">
          <div className="flex flex-col gap-1">
            <Label className="text-[11px]">Connection type</Label>
            <Select
              value={protocol}
              onValueChange={(value) => {
                const next = value as 'ssh' | 'telnet';
                setProtocol(next);
                // The port follows the protocol: leaving 22 on a telnet device reaches the wrong
                // listener or nothing at all.
                setPort(next === 'telnet' ? '23' : '22');
              }}
            >
              <SelectTrigger className="h-8 text-[11px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ssh">SSH</SelectItem>
                <SelectItem value="telnet">Telnet</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-[10px] text-muted-foreground">
              {protocol === 'telnet' ? (
                <span className="text-warning">Telnet is unencrypted: the password crosses the network in clear text.</span>
              ) : (
                <>SSH is encrypted and pins the device&apos;s host key on first use.</>
              )}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <Label className="text-[11px]">Username</Label>
              <Input
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                className="h-8 text-[11px]"
                autoComplete="off"
                placeholder={protocol === 'telnet' ? 'optional for a password-only vty' : 'the account SSH logs in with'}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-[11px]">
                {protocol === 'telnet' ? 'Telnet port' : 'SSH port'}
              </Label>
              <Input value={port} onChange={(event) => setPort(event.target.value)} className="h-8 text-[11px]" inputMode="numeric" />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <Label className="text-[11px]">
                Password {connection?.hasPassword && <span className="text-success">(stored)</span>}
              </Label>
              <Input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className="h-8 text-[11px]"
                autoComplete="new-password"
                placeholder={connection?.hasPassword ? 'leave blank to keep' : protocol === 'telnet' ? 'line password' : 'required'}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-[11px]">
                Enable password {connection?.hasEnableSecret && <span className="text-success">(stored)</span>}
              </Label>
              <Input
                type="password"
                value={enableSecret}
                onChange={(event) => setEnableSecret(event.target.value)}
                className="h-8 text-[11px]"
                autoComplete="new-password"
                placeholder={connection?.hasEnableSecret ? 'leave blank to keep' : 'what enable asks for'}
              />
            </div>
          </div>
          <p className="text-[10px] text-muted-foreground">
            The enable password is sent after <span className="font-mono">en</span>; without it the session stays
            unprivileged and every command is refused. Passwords are encrypted at rest and are never returned by the API.
          </p>

          {error && (
            <p className="flex items-start gap-1.5 rounded border border-error/40 bg-error/10 px-2 py-1 text-[11px] text-error">
              <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 break-words">{error}</span>
            </p>
          )}

          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <Button size="sm" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" variant="outline" onClick={() => void save()} disabled={busy !== ''}>
              {busy === 'save' ? <IconLoader2 className="size-4 animate-spin" /> : <IconCheck className="size-4" />} Save
            </Button>
            {/*
              The point of the pop-up: one press, and the switch is read with exactly what is in
              these fields — no separate save step, and nothing written to the database.
            */}
            <Button size="sm" onClick={() => onRead(typed())}>
              <IconPlugConnected className="size-4" /> Read switch
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
