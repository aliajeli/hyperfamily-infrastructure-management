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
  ensureCiscoPrivilege15,
  type ExecResult,
  type SshSession,
  type SshShellChannel,
  runInShell,
} from './ssh.client';

export type ExecMode = 'auto' | 'exec' | 'shell';

/**
 * Remove a secret from collected device output.
 *
 * A telnet device with echo on repeats every line the client typed, and that text
 * reaches `enableOutput` — which is shown to the operator and stored with a failed
 * change. The secret is masked instead of being carried anywhere.
 */
export function redactSecret(output: string, secret: string): string {
  if (!secret) return output;
  return output.split(secret).join('********');
}

/** A CLI prompt: `Switch#`, `Switch>`, `CompNet>`, `<Switch>`, or `[admin@Router] >`. */
export const DEFAULT_PROMPT = /(?:^|\r?\n)[^\r\n]{0,80}[#>]\s*$/;

/**
 * The prompt a device is showing, read off its own screen.
 *
 * A session the console opened starts on a fresh line, so waiting for "a prompt" is enough. A
 * session the operator has been typing into does not: the screen already holds their echo, the
 * answers and the prompt that closed them, so a generic match can bind to the *previous* prompt
 * and read the tail of their session as this command's answer. Reading the exact line
 * (`Switch#`, `core-sw-1>`) removes that guess.
 *
 * Falls back to the general shape when the screen does not end in a prompt — a device that has
 * not printed one yet, or a screen that ended mid-line.
 */
export function promptFromScreen(text: string): RegExp {
  const line = [...text.matchAll(/(?:^|[\r\n])([^\r\n]{0,64}?[>#])[ \t]*$/g)].pop()?.[1] ?? '';
  if (!line.trim()) return DEFAULT_PROMPT;
  return new RegExp(`(?:^|[\\r\\n])${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[ \\t]*$`);
}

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
  /**
   * Whether this session can be trusted to report what the device said.
   *
   * A forced `exec` session cannot: an exec channel either answers a command or
   * fails, and there is no way to reach privileged mode through it. It is still
   * usable — a device that needs no enable step and supports exec is the common
   * case — but a read that collects nothing from it is not evidence of anything,
   * and the caller has to say so instead of storing an empty "success".
   */
  verification: 'prompt' | 'exec';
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
  /** Optional vendor-specific commands run once after entering privileged mode. */
  prepareCommands?: string[];
  /** Verify and, if possible, raise a Cisco SSH shell to numeric privilege level 15. */
  requireCiscoPrivilege15?: boolean;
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
    /** A shell is one prompt-driven stream: only one command may own its output at a time. */
    let commandTail: Promise<void> = Promise.resolve();
    let shellDesynchronized = false;
    const exec = (command: string, timeoutMs = 20_000): Promise<ExecResult> => {
      const result = commandTail.then(async () => {
        if (shellDesynchronized) return { output: '', exitCode: null, failed: 'timeout' as const };
        const response = await runInShell(channel, command, prompt, timeoutMs);
        if (response.failed === 'timeout') {
          // A prompt-driven shell has no framing after a timeout. Retire the transport
          // instead of letting late output be mistaken for the next command's response.
          shellDesynchronized = true;
          channel.close();
          session.close();
        }
        return response;
      });
      commandTail = result.then(() => undefined, () => undefined);
      return result;
    };
    /**
     * Telnet has already done the `enable` step.
     *
     * On telnet the login handshake is the only reader of the stream, so the secret is
     * given there and the prompt it lands on is the device's own answer. Asking again
     * here would either be a no-op or, worse, spend a second attempt on a secret the
     * device has already refused. The session says so through `privilege`; SSH has no
     * such field and keeps the old path exactly.
     */
    const telnetPrivilege = (session as unknown as {
      privilege?: { connected: boolean; enableAttempted: boolean; output: string };
    }).privilege;
    if (telnetPrivilege?.enableAttempted || telnetPrivilege?.connected) {
      
      if (telnetPrivilege.connected) {
        for (const command of options.prepareCommands ?? []) {
          await exec(command, 8_000).catch(() => null);
        }
      }
      return {
        mode: 'shell',
        privileged: telnetPrivilege.connected,
        enableOutput: redactSecret(telnetPrivilege.output, options.enableSecret ?? ''),
        verification: 'prompt',
        exec,
        close: () => {
          channel.close();
          session.close();
        },
      };
    }
    // A terminal CLI can hold its prompt until it sees a newline; one empty line
    // gets the banner and the first prompt out without running anything.
    const { entered, output } = await enterEnableMode(channel, options.enableSecret ?? '', /#\s*$/, 12_000);
    let privileged = entered;
    let enableOutput = output;
    if (entered && options.requireCiscoPrivilege15) {
      const verified = await ensureCiscoPrivilege15(
        channel,
        options.enableSecret ?? '',
        prompt,
        12_000,
      );
      privileged = verified.entered;
      enableOutput += verified.output;
    }
    /**
     * Prompt-only privilege is sufficient for generic shells, but Cisco can show `#` at level 8.
     * Callers that require IOS configuration privileges ask for the numeric level check above.
     */
    
    if (privileged) {
      for (const command of options.prepareCommands ?? []) {
        await exec(command, 8_000).catch(() => null);
      }
    }
    return {
      mode: 'shell',
      privileged,
      enableOutput: redactSecret(enableOutput, options.enableSecret ?? ''),
      verification: 'prompt',
      exec,
      close: () => {
        channel.close();
        session.close();
      },
    };
  };

  /**
   * Telnet has no exec channel, so the mode must not be reasoned about there.
   *
   * Reported: with a telnet connection, the settings offered "SSH exec channel" as the
   * command transport — a choice that cannot exist on telnet. Worse, a stored `exec`
   * from an earlier SSH setup made a telnet session still try `session.exec('')` on a
   * channel that is really an interactive shell, and the run either timed out (8 s per
   * read before anything had been asked) or was refused. The session knows its own
   * transport, so the runner asks it rather than trusting the preference: telnet is
   * always driven over its shell, and the value says so.
   */
  const transport = (session as unknown as { transport?: string }).transport;
  if (mode === 'shell' || transport === 'telnet') {
    return await startShell();
  }

  if (mode === 'exec') {
    return await onlyExec(session, options);
  }

  // auto: prove the exec channel with a harmless command before trusting it.
  try {
    await session.exec('', 8_000);
  } catch (error) {
    const kind = error instanceof SshError ? error.kind : '';
    if (kind !== 'noexec' && kind !== 'closed' && kind !== 'timeout') throw error;
    return await startShell();
  }
  return await onlyExec(session, options);
}

/**
 * An exec-only session.
 *
 * Reported: this was the last thing standing between a working switch and a
 * useless one. `privileged` was hardcoded to `true`, nothing was ever read back,
 * and the enable secret was ignored — so with the mode forced to `exec` (or
 * measured as `exec` on a device that happened to answer an empty channel) every
 * command returned nothing at all and the application reported it as success.
 *
 * Commands still cannot be answered through exec, so privilege is settled the
 * only way it can be: a short-lived shell. That shell answers `Password:`,
 * confirms the `#` prompt, and is closed; the commands themselves go through
 * exec. When the shell cannot be opened at all, nothing is claimed — the session
 * says the privilege state is unknown rather than privileged.
 */
async function onlyExec(session: SshSession, options: RunnerOptions): Promise<DeviceRunner> {
  let privileged = false;
  let enableOutput = '';
  try {
    const channel = await session.shell(200, 50);
    const entered = await enterEnableMode(channel, options.enableSecret ?? '', /#\s*$/, 12_000);
    privileged = entered.entered;
    enableOutput = redactSecret(entered.output, options.enableSecret ?? '');
    channel.close();
  } catch (error) {
    // No shell at all: the device is exec-only and cannot be asked for privilege.
    enableOutput = error instanceof Error ? error.message : '';
  }
  for (const command of options.prepareCommands ?? []) {
    await session.exec(command, 8_000).catch(() => ({ output: '', exitCode: null }));
  }
  return {
    mode: 'exec',
    privileged,
    enableOutput,
    /**
     * Exec never prints a prompt, so nothing here is proven by the device's own
     * words. The caller treats an empty answer from such a session as a failure
     * rather than as "the device has nothing to report".
     */
    verification: 'exec',
    exec: async (command, timeoutMs) => {
      const result = await session.exec(command, timeoutMs);
      if (result.output.trim()) return result;
      /**
       * An empty answer is not an answer. On a switch that refuses every command
       * (or an exec channel that opens and closes without running anything) the
       * caller would otherwise treat silence as "the device has no ports", which
       * is exactly the wrong conclusion. The prompt regex is not usable here, so
       * the message names the transport instead.
       */
      return {
        ...result,
        output:
          'The device opened the SSH exec channel but returned nothing for this command. ' +
          'Either it does not run commands on exec, or the session is not privileged. ' +
          'Set the transport to "Detect automatically" so the app can drive a shell instead.',
      };
    },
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