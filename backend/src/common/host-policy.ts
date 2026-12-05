/**
 * Where the backend is allowed to listen.
 *
 * The default is loopback. Binding to a LAN address is a deliberate operator
 * decision, because it changes who can reach the API: it is enabled only by
 * setting `HYPERFAMILY_ALLOW_LAN=1` *and* naming a host, and it is refused for a
 * wildcard address so the listener is always on one known interface.
 *
 * What this does not do is add TLS. A LAN listener is plain HTTP, which is
 * acceptable only on a network the operator already trusts; the console still
 * requires a signed-in session for every route, mutations still require a
 * same-origin request, and the terminal websocket still verifies the session
 * cookie during the upgrade.
 */

export const LOOPBACK_HOSTS = ['127.0.0.1', '::1', 'localhost'] as const;

export type HostDecision = { host: string; lan: boolean };

export class HostPolicyError extends Error {}

const isLoopback = (host: string): boolean => (LOOPBACK_HOSTS as readonly string[]).includes(host);

const isWildcard = (host: string): boolean => ['', '0.0.0.0', '::', '[::]'].includes(host);

/**
 * Resolve the listener host, or throw with the reason it was refused.
 *
 * `env` is passed in rather than read here so the policy can be tested without
 * touching the process environment.
 */
export function resolveListenHost(env: Record<string, string | undefined>): HostDecision {
  const requested = (env.HYPERFAMILY_HOST ?? '127.0.0.1').trim();
  const allowLan = env.HYPERFAMILY_ALLOW_LAN === '1';

  if (isLoopback(requested)) return { host: requested, lan: false };
  if (!allowLan) {
    throw new HostPolicyError(
      `Binding to ${requested} requires HYPERFAMILY_ALLOW_LAN=1. The backend stays on loopback until an operator enables LAN access deliberately.`,
    );
  }
  if (isWildcard(requested)) {
    throw new HostPolicyError('A wildcard address is not accepted; name the interface address explicitly.');
  }
  return { host: requested, lan: true };
}
