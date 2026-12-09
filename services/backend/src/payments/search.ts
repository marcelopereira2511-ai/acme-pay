import { z } from "zod";
import { isRealMoment } from "../api/keyset-cursor.ts";
import { hasControlCharacter } from "../shared/text.ts";
import { PAYMENT_STATUSES } from "./state.ts";

const MAX_SEARCH_LENGTH = 100;

// "open,paid": each status at most once, and only ones that exist.
const statusFilterSchema = z
  .string()
  .transform((value) => value.split(","))
  .pipe(z.array(z.enum(PAYMENT_STATUSES)).min(1))
  .refine((statuses) => new Set(statuses).size === statuses.length, "a status is listed twice");

// A moment with its time zone, so the same request means the same thing anywhere, and one
// the database can store (see isRealMoment: Date.parse is no check of it).
const momentSchema = z.iso
  .datetime({ offset: true })
  .refine(isRealMoment, "a moment this system cannot have payments in");

/**
 * The filters of the payments list (ADR 0031), as the API takes them. The CSV export takes the
 * same ones (ADR 0038), from this one definition, so what a person filters is what they download.
 */
export const paymentSearchShape = {
  status: statusFilterSchema.optional(),
  q: z
    .string()
    .trim()
    .min(1)
    .max(MAX_SEARCH_LENGTH)
    // A NUL above all: Postgres refuses it in text, and it would be a 500.
    .refine((text) => !hasControlCharacter(text), "a control character")
    .optional(),
  // Inclusive, and exclusive: a range [from, before), so adjacent ranges never share a payment.
  created_from: momentSchema.optional(),
  created_before: momentSchema.optional(),
};

export const paymentSearchSchema = z.strictObject(paymentSearchShape);
export type PaymentSearch = z.infer<typeof paymentSearchSchema>;

/** The moments of a range alone, for what is filtered by date and nothing else. */
export const momentRangeSchema = z.strictObject({
  created_from: momentSchema.optional(),
  created_before: momentSchema.optional(),
});

/** Makes text safe to put inside a LIKE pattern: %, _ and \ stand for themselves. */
function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, "\\$&");
}

/**
 * The WHERE conditions of a search over `payments`, with their values, numbered from
 * `firstParam`. The columns are qualified, so the clause is right in a query that joins other tables.
 */
export function paymentSearchClause(
  search: PaymentSearch,
  firstParam: number,
): { readonly sql: string; readonly values: readonly unknown[] } {
  const [status, from, before, text] = [firstParam, firstParam + 1, firstParam + 2, firstParam + 3];
  return {
    sql: `($${status}::text[] IS NULL OR payments.status = ANY($${status}::text[]))
      AND ($${from}::timestamptz IS NULL OR payments.created_at >= $${from}::timestamptz)
      AND ($${before}::timestamptz IS NULL OR payments.created_at < $${before}::timestamptz)
      AND ($${text}::text IS NULL
           OR payments.id::text ILIKE $${text}::text || '%'
           OR payments.provider_payment_id ILIKE $${text}::text || '%'
           OR payments.description ILIKE '%' || $${text}::text || '%')`,
    values: [
      search.status ?? null,
      search.created_from ?? null,
      search.created_before ?? null,
      search.q === undefined ? null : escapeLike(search.q),
    ],
  };
}
