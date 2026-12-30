/**
 * Which limit on paid lookups is used up: one workspace's own for the day or the month, or the one for
 * all workspaces for the day.
 */
export type GeocodeLimitScope = 'workspace' | 'workspace_month' | 'all_workspaces';

const LIMIT_MESSAGE: Record<GeocodeLimitScope, string> = {
  workspace: 'The daily limit on address lookups for this workspace is used up',
  workspace_month: 'The address lookups included for this month are used up',
  all_workspaces: 'The daily limit on address lookups for all workspaces together is used up',
};

/** A limit is used up, so no request was made. `nextDay` is the start of the day or month when lookups go on. */
export class GeocodeLimitReachedError extends Error {
  constructor(
    public readonly scope: GeocodeLimitScope,
    public readonly nextDay: Date,
  ) {
    super(LIMIT_MESSAGE[scope]);
    this.name = 'GeocodeLimitReachedError';
  }
}

/** Requests to Google are stopped until `until`, because it refused them or kept failing. */
export class GeocodePausedError extends Error {
  constructor(public readonly until: Date) {
    super(`Address lookups are stopped until ${until.toISOString()}`);
    this.name = 'GeocodePausedError';
  }
}

/** Google gave no answer this time: rate limit, server error, timeout or network failure. */
export class GeocodeTemporaryError extends Error {
  constructor(detail: string) {
    super(`Google Geocoding gave no answer: ${detail}`);
    this.name = 'GeocodeTemporaryError';
  }
}
