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
import {
  ENABLE_PROMPT,
  SshError,
  enterEnableMode,
  type ExecResult,
  type SshSession,
  type SshShellChannel,
  runInShell,
} from './ssh.client';

export type ExecMode = 'auto' | 'exec' | 'shell';

/** A CLI prompt: `Switch#`, `Switch>`, `CompNet>`, `<Switch>`, or `[admin@Router] >`. */
export const DEFAULT_PROMPT = /(?:^|\r?\n)[^\r\n]{0,80}[#>]\s*$/;

export type DeviceRunner = {
  /** How commands are actually being run on this connection. */
  mode: Exclude<ExecMode, 'auto'>;
  /**
   * True once the session reached privileged mode. A device with no enable
   * secret, or one that was already privileged, reports true as well: what
   * matters is whether commands are being accepted.
   */
  privileged: boolean;
  /** The raw output of the enable step, so a failure can be explained. */
  enableOutput: string;
  exec(command: string, timeoutMs?: number): Promise<ExecResult>;
  close(): void;
};

export type RunnerOptions = {
  /**
   * The privileged-mode secret, or '' when the device has none.
   *
   * Reported need: the switch has an admin account and `enable` asks for a
   * password before anything can be read or changed. Without it the session stays
   * at `Switch>`, where the device refuses every command — which looks exactly
   * like a device that cannot be read.
   */
  enableSecret?: string;
  /** Prepended to every command once privileged (`terminal length 0`). */
  prepareCommands?: string[];
};

/**
 * Wrap an open SSH session. `mode` is the stored preference: `exec` and `shell`
 * are honoured as given, `auto` tries exec first and falls back once.
 */
export async function openDeviceRunner(
  session: SshSession,
  mode: ExecMode,
  prompt: RegExp = DEFAULT_PROMPT,
  options: RunnerOptions = {},
): Promise<DeviceRunner> {
  const openShell = async (): Promise<SshShellChannel> => await session.shell(200, 50);

  /**
   * Bring a shell session up to a usable state: privileged mode first, then the
   * adapter's preparation commands. Doing it here means every caller is privileged
   * without knowing that the step exists.
   */
  const startShell = async (): Promise<DeviceRunner> => {
    const channel = await openShell();
    // A terminal CLI can hold its prompt until it sees a newline; one empty line
    // gets the banner and the first prompt out without running anything.
    const { entered, output } = await enterEnableMode(channel, options.enableSecret ?? '', /#\s*$/, 12_000);
    /**
     * Privileged mode is decided by the prompt alone.
     *
     * An earlier version also ran a command and treated "no error text" as
     * success. That was wrong in the one case that matters: an unprivileged
     * session refuses *every* command, so the answer was reported as success and
     * the device was then read with every command rejected — indistinguishable
     * from a device with no ports. The prompt is the only trustworthy signal.
     */
    const exec = (command: string, timeoutMs = 20_000) => runInShell(channel, command, prompt, timeoutMs);
    if (entered) {
      for (const command of options.prepareCommands ?? []) {
        await exec(command, 8_000).catch(() => null);
      }
    }
    return {
      mode: 'shell',
      privileged: entered,
      enableOutput: output,
      exec,
      close: () => {
        channel.close();
        session.close();
      },
    };
  };

  if (mode === 'shell') {
    return await startShell();
  }

  if (mode === 'exec') {
    return await onlyExec(session, options.prepareCommands);
  }

  // auto: prove the exec channel with a harmless command before trusting it.
  try {
    await session.exec('', 8_000);
  } catch (error) {
    const kind = error instanceof SshError ? error.kind : '';
    if (kind !== 'noexec' && kind !== 'closed' && kind !== 'timeout') throw error;
    return await startShell();
  }
  return await onlyExec(session, options.prepareCommands);
}

/**
 * An exec-only session, with the enable step performed on a short-lived shell.
 *
 * An exec channel cannot answer `Password:`, so a device that accepts exec for
 * commands but still needs enable has to be privileged on a shell first. That
 * shell is closed immediately; the commands afterwards go through exec, which
 * keeps their output unambiguous.
 */
async function onlyExec(session: SshSession, prepare: string[] = []): Promise<DeviceRunner> {
  for (const command of prepare) {
    await session.exec(command, 8_000).catch(() => ({ output: '', exitCode: null }));
  }
  return {
    mode: 'exec',
    privileged: true,
    enableOutput: '',
    exec: (command, timeoutMs) => session.exec(command, timeoutMs),
    close: () => session.close(),
  };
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
