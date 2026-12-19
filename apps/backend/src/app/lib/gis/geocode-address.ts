import { env } from '../../../env';
import { GeocodePausedError, GeocodeTemporaryError } from './geocode-errors';
import { takeGeocodeRequest } from './geocode-limits';
import { clearGeocodeProblem, geocodeProviderStatus, recordGeocodeProblem } from './geocode-provider-state';

/** Deadline for the Google Maps geocode HTTP call — a hung connection must not stall a worker slot. */
const GEOCODE_TIMEOUT_MS = 10_000;

export interface GeocodeResult {
  lat: number;
  lng: number;
  formatted_address: string;
  type: string;
}

/** True when there is no real Google key or we are running tests — use deterministic dev coords. */
export function isMockOrTestGeocode(): boolean {
  const apiKey = env.googleMapsApiKey;
  return !apiKey || apiKey.includes('mock') || process.env['NODE_ENV'] === 'test';
}

/**
 * Geocode a single free-text address string to coordinates. Returns null when Google has no such
 * address (ZERO_RESULTS). In mock/test mode it returns deterministic Chicago-area coordinates derived
 * from the address hash and never touches the network.
 *
 * This is the only function that sends geocoding requests to Google, so the daily limits
 * (geocode-limits.ts) and the stop after repeated errors (geocode-provider-state.ts) are applied here
 * and hold for every caller. `tenantId` is the workspace the request is counted against.
 *
 * Throws, see geocode-errors.ts: GeocodeLimitReachedError, GeocodePausedError, GeocodeTemporaryError.
 */
export async function geocodeAddress(addressStr: string, tenantId: string): Promise<GeocodeResult | null> {
  if (isMockOrTestGeocode()) {
    let hash = 0;
    for (let i = 0; i < addressStr.length; i++) {
      hash = addressStr.charCodeAt(i) + ((hash << 5) - hash);
    }
    const val = Math.abs(hash % 1000) / 1000; // 0..1
    // Lat bounds 41.85–41.93, lng bounds -87.69–-87.61 (Chicago-ish), matching the household mock.
    return {
      lat: 41.85 + val * 0.08,
      lng: -87.69 + val * 0.08,
      formatted_address: addressStr,
      type: 'rooftop',
    };
  }

  const provider = await geocodeProviderStatus();
  if (provider.pausedUntil) throw new GeocodePausedError(provider.pausedUntil);

  // Throttle real API calls to protect rate limits.
  await new Promise((resolve) => setTimeout(resolve, 200));

  await takeGeocodeRequest(tenantId);
  const answer = await askGoogle(addressStr);

  if (answer.kind === 'refused') {
    // The key or the account is wrong, not the address, so the household must not be marked failed.
    const until = await recordGeocodeProblem('refused', answer.detail);
    throw new GeocodePausedError(until ?? new Date());
  }
  if (answer.kind === 'failing') {
    await recordGeocodeProblem('failing', answer.detail);
    throw new GeocodeTemporaryError(answer.detail);
  }
  if (provider.hasProblem) await clearGeocodeProblem();
  return answer.result;
}

type GoogleAnswer =
  /** Google answered. `result` is null when it has no such address. */
  | { kind: 'answered'; result: GeocodeResult | null }
  /** Google rejects our key or account. Any other address would get the same reply. */
  | { kind: 'refused'; detail: string }
  /** No usable answer this time. */
  | { kind: 'failing'; detail: string };

const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_CLIENT_ERROR_MIN = 400;
const HTTP_SERVER_ERROR_MIN = 500;

/** REQUEST_DENIED: wrong or blocked key. OVER_DAILY_LIMIT: billing is off or the key's own cap is used up. */
const REFUSED_STATUSES = new Set(['REQUEST_DENIED', 'OVER_DAILY_LIMIT']);
/** INVALID_REQUEST: Google cannot read this address. Sending it again gets the same answer. */
const NO_SUCH_ADDRESS_STATUSES = new Set(['ZERO_RESULTS', 'INVALID_REQUEST']);

/** One request to Google. Never throws, and no detail holds the address or the key. */
async function askGoogle(addressStr: string): Promise<GoogleAnswer> {
  const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(addressStr)}&key=${env.googleMapsApiKey}`;
  let httpStatus: number;
  let body: unknown;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(GEOCODE_TIMEOUT_MS) });
    httpStatus = response.status;
    // An error page is not JSON; the HTTP status decides then.
    body = await response.json().catch(() => null);
  } catch (err) {
    return { kind: 'failing', detail: err instanceof Error ? err.name : 'network error' };
  }

  const status = googleStatusOf(body);
  if (status && REFUSED_STATUSES.has(status)) return { kind: 'refused', detail: status };
  if (status && NO_SUCH_ADDRESS_STATUSES.has(status)) return { kind: 'answered', result: null };
  if (httpStatus === HTTP_TOO_MANY_REQUESTS || httpStatus >= HTTP_SERVER_ERROR_MIN) {
    return { kind: 'failing', detail: `HTTP ${httpStatus}` };
  }
  if (httpStatus >= HTTP_CLIENT_ERROR_MIN) return { kind: 'refused', detail: `HTTP ${httpStatus}` };
  if (status !== 'OK') return { kind: 'failing', detail: status ?? 'unreadable reply' };

  if (!isGoogleGeocodeResponse(body)) return { kind: 'failing', detail: 'unexpected reply' };
  const first = body.results[0];
  if (!first) return { kind: 'answered', result: null };
  return {
    kind: 'answered',
    result: {
      lat: first.geometry.location.lat,
      lng: first.geometry.location.lng,
      formatted_address: first.formatted_address,
      type: first.geometry.location_type,
    },
  };
}

/** The `status` field of a reply, e.g. 'OK', or null when there is none. */
function googleStatusOf(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || !('status' in body)) return null;
  return typeof body.status === 'string' ? body.status : null;
}

interface GoogleGeocodeResponse {
  status: string;
  results: Array<{
    formatted_address: string;
    geometry: { location: { lat: number; lng: number }; location_type: string };
  }>;
}

function isGoogleGeocodeResponse(value: unknown): value is GoogleGeocodeResponse {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v['status'] === 'string' && Array.isArray(v['results']);
}
