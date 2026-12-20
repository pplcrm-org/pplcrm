// Rate limiting in-memory storage to prevent verification spam/abuse
export const verificationRequestTimestamps = new Map<string, number>(); // key: `${tenant_id}:${email}`, value: timestamp
export const tenantVerificationTimestamps = new Map<string, number[]>(); // key: tenant_id, value: array of timestamps
export const domainVerificationTimestamps = new Map<string, number>(); // key: `${tenant_id}:${domain}`, value: timestamp
export const tenantDomainVerificationTimestamps = new Map<string, number[]>(); // key: tenant_id, value: array of timestamps

// The per-address/per-domain maps are keyed by caller-supplied values, so without eviction they
// grow for the life of the process. Sweep entries older than the 1-minute throttle window. (The
// two per-tenant maps are bounded by tenant count and are left alone.)
const THROTTLE_WINDOW_MS = 60 * 1000;
const THROTTLE_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
let lastThrottleSweep = Date.now();

export function sweepVerificationThrottles(now: number): void {
  if (now - lastThrottleSweep < THROTTLE_SWEEP_INTERVAL_MS) return;
  lastThrottleSweep = now;
  for (const map of [verificationRequestTimestamps, domainVerificationTimestamps]) {
    for (const [key, ts] of map) {
      if (now - ts >= THROTTLE_WINDOW_MS) map.delete(key);
    }
  }
}
