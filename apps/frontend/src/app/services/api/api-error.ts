export class ApiError extends Error {
  constructor(
    message: string,
    public readonly originalError?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * A request that got no answer from the server. Its message is already the one to show, chosen by
 * whether the request was a read or a write, so every place that reports this failure says the same.
 */
export class NoReplyError extends ApiError {
  constructor(message: string, originalError: unknown) {
    super(message, originalError);
    this.name = 'NoReplyError';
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
