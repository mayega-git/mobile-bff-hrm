export class BffHttpError extends Error {
  readonly status: number;
  readonly errorCode: string;
  readonly details?: Record<string, unknown>;

  constructor(params: {
    status: number;
    errorCode: string;
    message: string;
    details?: Record<string, unknown>;
  }) {
    super(params.message);
    this.name = 'BffHttpError';
    this.status = params.status;
    this.errorCode = params.errorCode;
    this.details = params.details;
  }
}

export function apiOk<T>(data: T) {
  return { ok: true as const, data };
}

export function apiFail(
  status: number,
  errorCode: string,
  message: string,
  details?: Record<string, unknown>,
) {
  return {
    ok: false as const,
    status,
    errorCode,
    message,
    ...(details ? { details } : {}),
  };
}
