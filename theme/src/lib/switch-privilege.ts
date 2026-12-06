import type { SwitchProbeResult } from './api';

/**
 * Turns a probe result into one sentence that says what actually happened.
 *
 * Reported bug this exists for: a read that failed said nothing. The switch had
 * every capability green, the terminal worked, and the page simply showed no
 * ports — the operator could not tell a refused session from an empty switch from
 * a silent transport.
 *
 * The backend now reports the reason it measured (`problem`), so the wording is
 * taken from there rather than guessed at in the browser. The local cases below
 * only cover results from a service that predates that field.
 */
export function describeProbe(result: SwitchProbeResult, hasEnableSecret: boolean): string {
  if (result.problem) {
    return (
      `${result.adapterLabel} was detected, but the ports were not read. ${result.problem}` +
      (result.durationMs ? ` (took ${result.durationMs} ms)` : '')
    );
  }
  if (result.privileged === false) {
    const tail = (result.enableOutput || '').trim().split('\n').pop()?.trim() || '';
    const hint = /bad secrets/i.test(tail)
      ? 'the switch says the enable secret is wrong'
      : hasEnableSecret
        ? 'the stored enable secret was not accepted'
        : 'no enable secret is stored for this switch';
    return (
      `${result.adapterLabel} was detected, but the session never reached privileged mode ` +
      `(${hint})${tail ? ` — switch said: "${tail}"` : ''}. ` +
      'Set the enable secret in the connection settings, then read again.'
    );
  }
  return (
    `${result.adapterLabel}${result.model ? ` · ${result.model}` : ''}: ` +
    `${result.interfaces ?? 0} interfaces, ${result.vlans ?? 0} VLANs read in ${result.durationMs} ms` +
    (result.mode ? ` over ${result.mode === 'shell' ? 'an interactive shell' : 'the exec channel'}` : '') +
    '.'
  );
}
