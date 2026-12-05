/**
 * One way to run a command on a switch, regardless of how that switch prefers to
 * be driven.
 *
 * Reported problem: the terminal connected fine, but reading the device returned
 * nothing and the adapter stayed `generic`. Both were the same cause — the probe
 * asked for the SSH **exec** channel, and some network firmware implements only an
 * interactive shell. The terminal never noticed because it uses a shell.
 *
 * So the session decides once, on the device:
 *   1. try a real exec channel;
 *   2. if the device rejects it, open a shell and drive that instead;
 *   3. remember which one worked, so the next read does not pay for the discovery.
 *
 * The stored mode is per device. A device that is re-flashed and gains exec support
 * can be switched back from Settings, and `auto` re-detects.
 */
import { SshError, type ExecResult, type SshSession, type SshShellChannel, runInShell } from './ssh.client';

export type ExecMode = 'auto' | 'exec' | 'shell';

/** A CLI prompt: `Switch#`, `Switch>`, `CompNet>`, `<Switch>`, or `[admin@Router] >`. */
export const DEFAULT_PROMPT = /(?:^|\r?\n)[^\r\n]{0,80}[#>]\s*$/;

export type DeviceRunner = {
  /** How commands are actually being run on this connection. */
  mode: Exclude<ExecMode, 'auto'>;
  exec(command: string, timeoutMs?: number): Promise<ExecResult>;
  close(): void;
};

/**
 * Wrap an open SSH session. `mode` is the stored preference: `exec` and `shell`
 * are honoured as given, `auto` tries exec first and falls back once.
 */
export async function openDeviceRunner(
  session: SshSession,
  mode: ExecMode,
  prompt: RegExp = DEFAULT_PROMPT,
): Promise<DeviceRunner> {
  const openShell = async (): Promise<SshShellChannel> => {
    const channel = await session.shell(200, 50);
    // A terminal CLI can hold its prompt until it sees a newline; one empty line
    // gets the banner and the first prompt out without running anything.
    channel.write('\r');
    return channel;
  };

  if (mode === 'shell') {
    const channel = await openShell();
    return {
      mode: 'shell',
      exec: (command, timeoutMs = 20_000) => runInShell(channel, command, prompt, timeoutMs),
      close: () => {
        channel.close();
        session.close();
      },
    };
  }

  if (mode === 'exec') {
    return { mode: 'exec', exec: (command, timeoutMs) => session.exec(command, timeoutMs), close: () => session.close() };
  }

  // auto: prove the exec channel with a harmless command before trusting it.
  try {
    await session.exec('', 8_000);
  } catch (error) {
    const kind = error instanceof SshError ? error.kind : '';
    if (kind !== 'noexec' && kind !== 'closed' && kind !== 'timeout') throw error;
    const channel = await openShell();
    return {
      mode: 'shell',
      exec: (command, timeoutMs = 20_000) => runInShell(channel, command, prompt, timeoutMs),
      close: () => {
        channel.close();
        session.close();
      },
    };
  }
  return { mode: 'exec', exec: (command, timeoutMs) => session.exec(command, timeoutMs), close: () => session.close() };
}

/**
 * Did the device actually reject this command, or did the fallback simply not
 * produce output? Kept separate from the vendor error patterns because a shell
 * echoes the command back and that echo must not be mistaken for an answer.
 */
export function stripCommandEcho(output: string, command: string): string {
  if (!command) return output;
  const lines = output.split(/\r?\n/);
  const index = lines.findIndex((line) => line.trim().endsWith(command.trim()));
  if (index === -1) return output;
  return lines.slice(index + 1).join('\n');
}
