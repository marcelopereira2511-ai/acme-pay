import type { z } from "zod";
import { HttpError } from "./errors.ts";

const HTTP_BAD_REQUEST = 400;

/**
 * Validates untrusted input against a schema. The error lists the fields that
 * failed, never the values that were sent.
 */
export function parseInput<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
): z.infer<Schema> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const fields = [
      ...new Set(result.error.issues.map((issue) => issue.path.join(".") || "(root)")),
    ];
    throw new HttpError(
      HTTP_BAD_REQUEST,
      "validation_error",
      `Invalid request: ${fields.join(", ")}`,
    );
  }
  return result.data;
}
