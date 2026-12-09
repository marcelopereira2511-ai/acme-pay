import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { assertRecentSecondFactor } from "../../auth/step-up.ts";
import { HttpError, notFound } from "../../shared/errors.ts";
import { hasControlCharacter } from "../../shared/text.ts";
import { parseInput } from "../../shared/validation.ts";
import { withMerchantContext } from "../context.ts";
import type { ApiDependencies } from "../dependencies.ts";

const HTTP_CONFLICT = 409;
/** The queue is short by nature (a finding is rare); this bounds it without a cursor. */
const MAX_REVIEWS = 100;
const MAX_NOTE_LENGTH = 500;

const paramsSchema = z.strictObject({ paymentId: z.uuid() });

const acknowledgeSchema = z.strictObject({
  note: z
    .string()
    .trim()
    .min(1)
    .max(MAX_NOTE_LENGTH)
    // A NUL is a 500 at the database, and the others hide or spoof what the dashboard shows.
    .refine((text) => !hasControlCharacter(text), "a control character")
    // Printable characters that show nothing (U+2800, U+3164) pass the check above and the trim:
    // a note has to have something a person can read.
    .refine((text) => /[\p{L}\p{N}]/u.test(text), "no letter or digit"),
});

interface ReviewRow {
  payment_id: string;
  amount_minor: number;
  currency: string;
  found_at: Date;
  last_seen_at: Date;
  acknowledged_at: Date | null;
  note: string | null;
}

/**
 * The review queue (ADR 0040): payments that failed here and that the provider says were paid.
 * Reconciliation makes the findings; a person who owns or administers the merchant acknowledges
 * one with a note. Nothing here changes a payment: a failed payment is final (ADR 0018).
 */
export function registerReviewRoutes(app: FastifyInstance, deps: ApiDependencies): void {
  app.get("/reviews", async (request) =>
    withMerchantContext(deps.pool, request, "reviews:read", async (context) => {
      // Open findings first, then the newest. Only the payment's amount comes along: its
      // description and its customer's details are not for a list of findings.
      const result = await context.client.query<ReviewRow>(
        `SELECT payment_reviews.payment_id, payments.amount_minor, payments.currency,
                payment_reviews.found_at, payment_reviews.last_seen_at,
                payment_reviews.acknowledged_at, payment_reviews.note
         FROM payment_reviews
         JOIN payments ON payments.id = payment_reviews.payment_id
         ORDER BY (payment_reviews.acknowledged_at IS NOT NULL),
                  payment_reviews.found_at DESC, payment_reviews.payment_id DESC
         LIMIT $1`,
        [MAX_REVIEWS],
      );
      return {
        data: result.rows.map((row) => ({
          payment_id: row.payment_id,
          amount_minor: row.amount_minor,
          currency: row.currency,
          found_at: row.found_at.toISOString(),
          last_seen_at: row.last_seen_at.toISOString(),
          acknowledged_at: row.acknowledged_at?.toISOString() ?? null,
          note: row.note,
        })),
      };
    }),
  );

  app.post("/reviews/:paymentId/acknowledge", async (request) => {
    const { paymentId } = parseInput(paramsSchema, request.params);
    const { note } = parseInput(acknowledgeSchema, request.body);
    return withMerchantContext(deps.pool, request, "reviews:acknowledge", async (context) => {
      // An acknowledgement is final and stops the alert about money for that payment, so it asks for
      // a recent second factor as a refund does (ADR 0006).
      assertRecentSecondFactor(context.identity, deps.now(), deps.stepUpMaxAgeSeconds);
      // One statement decides: only an open finding of this merchant matches, and of two people
      // asking at once the second waits for the first's row lock and then finds it acknowledged.
      // The time is stamped by the database (migration 0017), and nothing else can be written.
      const done = await context.client.query(
        `UPDATE payment_reviews SET note = $2
         WHERE payment_id = $1 AND acknowledged_at IS NULL
         RETURNING payment_id`,
        [paymentId, note],
      );
      if (done.rowCount !== 1) {
        // Invisible (another merchant's, or none) is not found; visible but done is a conflict.
        const visible = await context.client.query(
          "SELECT 1 FROM payment_reviews WHERE payment_id = $1",
          [paymentId],
        );
        throw visible.rowCount === 1
          ? new HttpError(HTTP_CONFLICT, "already_acknowledged", "This finding is acknowledged")
          : notFound();
      }
      // Written in the same transaction: there is no acknowledgement without its audit record.
      // The note's length, never its text: it is free text and the audit log is kept five years.
      await context.client.query(
        `INSERT INTO audit_log (merchant_id, actor_user_id, action, target, detail, trace_id)
         VALUES ($1, $2, 'review.acknowledged', $3, $4, $5)`,
        [
          context.merchantId,
          context.identity.userId,
          paymentId,
          JSON.stringify({ note_length: Array.from(note).length }),
          context.traceId,
        ],
      );
      return { data: { payment_id: paymentId } };
    });
  });
}
