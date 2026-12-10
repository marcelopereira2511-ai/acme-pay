/**
 * The single error shape every service returns: a stable machine-readable
 * code, a human-readable message and the id that ties the response to the logs.
 */
export interface ErrorBody {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly trace_id: string;
  };
}

export function errorBody(code: string, message: string, traceId: string): ErrorBody {
  return { error: { code, message, trace_id: traceId } };
}

/**
 * An expected failure with a client-facing status and code. Anything else
 * that is thrown is treated as a bug and answered with a generic 500.
 */
export class HttpError extends Error {
  override readonly name = "HttpError";
  readonly statusCode: number;
  readonly code: string;
  /** Sent as `Retry-After` when set: for a refusal that stops being true after a known time. */
  readonly retryAfterSeconds: number | undefined;

  constructor(statusCode: number, code: string, message: string, retryAfterSeconds?: number) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function unauthenticated(): HttpError {
  // One message for every authentication failure, so the response does not
  // reveal whether the token was missing, expired or forged.
  return new HttpError(401, "unauthenticated", "Authentication required");
}

export function forbidden(code = "forbidden", message = "Not allowed"): HttpError {
  return new HttpError(403, code, message);
}

export function notFound(): HttpError {
  return new HttpError(404, "not_found", "Resource not found");
}
