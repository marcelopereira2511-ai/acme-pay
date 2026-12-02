/** What may be written to the log about a failure: a fixed set of fields, never the error object. */
export interface LoggedError {
  readonly name: string;
  readonly code?: string | undefined;
  readonly constraint?: string | undefined;
  readonly table?: string | undefined;
  readonly message?: string | undefined;
  readonly stack?: string | undefined;
}

// A Postgres error code (SQLSTATE) is five characters of digits and capitals, with
// at least one digit: Node's own EPERM, EBUSY and EPIPE are not one.
const SQLSTATE = /^(?=.*[0-9])[0-9A-Z]{5}$/;
// What RAISE EXCEPTION throws: our own triggers, whose messages carry ids and
// amounts (never card data or free text) and say which rule was broken.
const RAISE_EXCEPTION = "P0001";

function textField(error: Error, field: string): string | undefined {
  const value = (error as unknown as Record<string, unknown>)[field];
  return typeof value === "string" ? value : undefined;
}

/**
 * Picks an allow-list of fields from an error. Logging the whole object is
 * unsafe: a Postgres error carries `detail` (the offending key and value, or the
 * failing row, which includes a payment's free-text description) and `where`,
 * and a Redis error carries the failed command.
 *
 * For a database error the message is also held back, with the stack that
 * repeats it: Postgres quotes a rejected input in cast errors (`invalid input
 * syntax for type uuid: "<value>"`). Only the message of our own triggers
 * (P0001) is kept. Any other error keeps its message and stack so a bug can be
 * found; those are not guaranteed value-free either (threat model L1).
 */
export function describeError(error: unknown): LoggedError {
  if (!(error instanceof Error)) {
    return { name: "NonError", message: "unknown error" };
  }
  const code = textField(error, "code");
  const base = {
    name: error.name,
    code,
    constraint: textField(error, "constraint"),
    table: textField(error, "table"),
  };
  if (code !== undefined && SQLSTATE.test(code)) {
    return code === RAISE_EXCEPTION ? { ...base, message: error.message } : base;
  }
  return { ...base, message: error.message, stack: error.stack };
}
