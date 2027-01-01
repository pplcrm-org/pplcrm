import { env } from '../../env';
import { logger } from '../logger';

/*
 * Cloudflare for SaaS custom hostnames: what makes `www.example.org`, a domain of a customer, open the
 * pplforms Worker with a certificate of its own. The customer points a CNAME at the workspace's
 * pplforms address (lib/custom-domain.ts); Cloudflare sees it, proves the domain over HTTP and issues
 * the certificate. Nothing is asked of the customer but that one record.
 *
 * Without CLOUDFLARE_API_TOKEN and CLOUDFLARE_ZONE_ID (development, tests) nothing is sent and a
 * hostname is reported as pending: `isCloudflareConfigured`.
 */

const API = 'https://api.cloudflare.com/client/v4';
const TIMEOUT_MS = 15_000;

/** Cloudflare's error code for a hostname that already exists in the zone. */
const DUPLICATE_HOSTNAME_CODE = 1406;

export interface CustomHostname {
  id: string;
  hostname: string;
  /** True once both the hostname and its certificate are active: visitors are served. */
  active: boolean;
  /** What Cloudflare says is still wrong, in its words. Null when it says nothing. */
  problem: string | null;
}

/** Cloudflare refused the hostname because the zone already has it. */
export class DuplicateHostnameError extends Error {
  constructor(hostname: string) {
    super(`Cloudflare already has the custom hostname ${hostname}`);
    this.name = 'DuplicateHostnameError';
  }
}

export function isCloudflareConfigured(): boolean {
  return Boolean(env.cloudflareApiToken && env.cloudflareZoneId);
}

interface CloudflareAnswer {
  success?: unknown;
  errors?: unknown;
  result?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/** The first thing Cloudflare reports as wrong with the hostname or its certificate. */
function problemOf(result: Record<string, unknown>): string | null {
  const ssl = isRecord(result['ssl']) ? result['ssl'] : {};
  const sslErrors = Array.isArray(ssl['validation_errors']) ? ssl['validation_errors'] : [];
  const messages = [
    ...stringsOf(result['verification_errors']),
    ...sslErrors.flatMap((error) =>
      isRecord(error) && typeof error['message'] === 'string' ? [error['message']] : [],
    ),
  ];
  return messages[0] ?? null;
}

function toCustomHostname(result: unknown): CustomHostname {
  if (!isRecord(result) || typeof result['id'] !== 'string' || typeof result['hostname'] !== 'string') {
    throw new Error('Cloudflare answered without a custom hostname');
  }
  const ssl = isRecord(result['ssl']) ? result['ssl'] : {};
  return {
    id: result['id'],
    hostname: result['hostname'],
    active: result['status'] === 'active' && ssl['status'] === 'active',
    problem: problemOf(result),
  };
}

function errorCodes(answer: CloudflareAnswer): number[] {
  if (!Array.isArray(answer.errors)) return [];
  return answer.errors.flatMap((error) =>
    isRecord(error) && typeof error['code'] === 'number' ? [error['code']] : [],
  );
}

async function call(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<CloudflareAnswer & { status: number }> {
  const res = await fetch(`${API}/zones/${env.cloudflareZoneId}/custom_hostnames${path}`, {
    method,
    headers: { authorization: `Bearer ${env.cloudflareApiToken}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const parsed: unknown = await res.json().catch(() => null);
  return { ...(isRecord(parsed) ? parsed : {}), status: res.status };
}

function failure(action: string, answer: CloudflareAnswer & { status: number }): Error {
  return new Error(
    `Cloudflare could not ${action} (HTTP ${answer.status}, codes ${errorCodes(answer).join(', ') || 'none'})`,
  );
}

/** Ask Cloudflare to serve `hostname` and to issue its certificate once the DNS record is there. */
export async function createCustomHostname(hostname: string): Promise<CustomHostname> {
  const answer = await call('POST', '', { hostname, ssl: { method: 'http', type: 'dv' } });
  if (answer.success === true) return toCustomHostname(answer.result);
  if (errorCodes(answer).includes(DUPLICATE_HOSTNAME_CODE)) throw new DuplicateHostnameError(hostname);
  throw failure('add the custom hostname', answer);
}

/** The state of a custom hostname, or null when Cloudflare no longer has it. */
export async function getCustomHostname(id: string): Promise<CustomHostname | null> {
  const answer = await call('GET', `/${encodeURIComponent(id)}`);
  if (answer.status === 404) return null;
  if (answer.success !== true) throw failure('read the custom hostname', answer);
  return toCustomHostname(answer.result);
}

/** The custom hostname of the zone with this name, or null. */
export async function findCustomHostname(hostname: string): Promise<CustomHostname | null> {
  const answer = await call('GET', `?hostname=${encodeURIComponent(hostname)}`);
  if (answer.success !== true) throw failure('look the custom hostname up', answer);
  const first = Array.isArray(answer.result) ? answer.result[0] : undefined;
  return first === undefined ? null : toCustomHostname(first);
}

/** Stop serving a custom hostname. One that is already gone counts as removed. */
export async function deleteCustomHostname(id: string): Promise<void> {
  const answer = await call('DELETE', `/${encodeURIComponent(id)}`);
  if (answer.success === true || answer.status === 404) return;
  throw failure('remove the custom hostname', answer);
}

/** As `deleteCustomHostname`, for a caller that has already done what matters: a failure is logged. */
export async function deleteCustomHostnameQuietly(id: string | null, context: string): Promise<void> {
  if (!id || !isCloudflareConfigured()) return;
  try {
    await deleteCustomHostname(id);
  } catch (err) {
    logger.error({ err }, `[${context}] Could not remove custom hostname ${id} at Cloudflare. Remove it by hand.`);
  }
}
