export class ApiError extends Error {
  constructor(
    message: string,
    public readonly originalError?: any,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * A bulk action sent as several calls failed partway: the first `completed` ids, in the order they
 * were given, are already done on the server. Carries the failing call's own message.
 */
export class PartialBulkError extends ApiError {
  constructor(
    cause: unknown,
    public readonly completed: number,
  ) {
    super(cause instanceof Error ? cause.message : '', cause instanceof ApiError ? cause.originalError : cause);
    this.name = 'PartialBulkError';
  }
}
