/**
 * Turns the TRUST_PROXY setting into a value Fastify's `trustProxy` option still honours.
 *
 * Fastify 5.12.1 stopped supporting a hop count (GHSA-3m5p-2c4r-xxw2): given a number it trusts no
 * proxy at all, without an error. With TRUST_PROXY=1 that would make `req.ip` the address of the
 * Azure ingress for every request, so every per-address rate limit would become one shared limit,
 * and `req.hostname` would stop following X-Forwarded-Host. This function keeps the hop count
 * working as it did before: trust the `n` addresses nearest the server and take `req.ip` from the
 * entry before them.
 *
 * A hop count does not check who the immediate peer is. It is only safe while the server can be
 * reached solely through a proxy that appends to X-Forwarded-For; a caller who reaches the server
 * directly can forge the address. Setting TRUST_PROXY to the proxy's address range removes that
 * condition, and such a value is passed to Fastify unchanged.
 */
export function toFastifyTrustProxy(
  setting: boolean | number | string,
): boolean | string | ((address: string, hop: number) => boolean) {
  if (typeof setting !== 'number') return setting;
  return (_address, hop) => hop < setting;
}
