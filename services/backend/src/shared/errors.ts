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
