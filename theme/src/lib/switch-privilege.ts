import type { SwitchProbeResult } from './api';

/**
 * Turns a probe result into one sentence that says what actually happened.
 *
 * The switch refusing every command because the session never reached privileged
 * mode looks exactly like "the device returned nothing", so it has to be spelled
 * out rather than reported as a generic read failure.
 */
export function describeProbe(result: SwitchProbeResult, hasEnableSecret: boolean): string {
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
    `${result.interfaces ?? 0} interfaces, ${result.vlans ?? 0} VLANs read in ${result.durationMs} ms.`
  );
}
