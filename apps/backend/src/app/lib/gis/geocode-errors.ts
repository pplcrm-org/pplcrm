/** Which daily limit on paid lookups is used up: one workspace's own, or the one for all workspaces. */
export type GeocodeLimitScope = 'workspace' | 'all_workspaces';

/** A daily limit is used up, so no request was made. `nextDay` is when the next day's lookups start. */
export class GeocodeLimitReachedError extends Error {
  constructor(
    public readonly scope: GeocodeLimitScope,
    public readonly nextDay: Date,
  ) {
    super(
      scope === 'workspace'
        ? 'The daily limit on address lookups for this workspace is used up'
        : 'The daily limit on address lookups for all workspaces together is used up',
    );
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
