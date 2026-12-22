export interface JSendErrorInterface {
  code?: string | number;
  /** Optional details the JSend spec allows on an error (e.g. the draft a failed send was kept in). */
  data?: unknown;
  message: string;
  status: 'error';
}

export interface JSendFailInterface<E extends object = Record<string, unknown>> {
  data: E;
  status: 'fail';
}

export interface JSendSuccessInterface<T> {
  data: T;
  status: 'success';
}

export class JSendError extends Error {
  public override name = 'JSendServerError';

  constructor(
    public readonly messageText: string,
    public readonly code?: string | number,
    public readonly statusCode: number = 500,
  ) {
    super(messageText || 'Server error');
  }
}

export class JSendFail<E extends object = Record<string, unknown>> extends Error {
  public override name = 'JSendFailError';

  constructor(
    public readonly data: E,
    public readonly statusCode: number = 400,
  ) {
    super('Request failed');
  }
}

export type JSend<T = unknown, E extends object = Record<string, unknown>> =
  JSendSuccessInterface<T> | JSendFailInterface<E> | JSendErrorInterface;

export type JSendStatus = 'success' | 'fail' | 'error';

// Helpful status mapping (useful in backend)
export function httpStatusForJSend(obj: JSend): number {
  if (jsend.isSuccess(obj)) return 200;
  if (jsend.isFail(obj)) return 400; // choose per-case if needed
  return 500;
}

export const jsend = {
  success<T>(data: T): JSendSuccessInterface<T> {
    return { status: 'success', data };
  },
  fail<E extends object = Record<string, unknown>>(data: E): JSendFailInterface<E> {
    return { status: 'fail', data };
  },
  error(message: string, code?: string | number): JSendErrorInterface {
    return {
      status: 'error',
      message,
      ...(code !== undefined ? { code } : {}),
    };
  },

  isSuccess<T = unknown>(x: unknown): x is JSendSuccessInterface<T> {
    return (
      typeof x === 'object' &&
      x !== null &&
      'status' in x &&
      (x as Record<string, unknown>)['status'] === 'success' &&
      'data' in x
    );
  },
  isFail<E extends object = Record<string, unknown>>(x: unknown): x is JSendFailInterface<E> {
    return (
      typeof x === 'object' &&
      x !== null &&
      'status' in x &&
      (x as Record<string, unknown>)['status'] === 'fail' &&
      'data' in x
    );
  },
  isError(x: unknown): x is JSendErrorInterface {
    return (
      typeof x === 'object' &&
      x !== null &&
      'status' in x &&
      (x as Record<string, unknown>)['status'] === 'error' &&
      'message' in x
    );
  },

  unwrap<T>(res: JSend<T>): T {
    if (res.status === 'success') return res.data;
    if (res.status === 'fail') throw new JSendFail(res.data, 400);
    if (res.status === 'error') throw new JSendError(res.message, res.code, 500);
    throw new Error('Unknown JSend shape');
  },
};
