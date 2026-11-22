import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { HttpError } from "../shared/errors.ts";

const MAX_KEY_LENGTH = 255;
const HTTP_BAD_REQUEST = 400;
const IDEMPOTENCY_HEADER = "idempotency-key";

const keySchema = z
  .string()
  .min(1)
  .max(MAX_KEY_LENGTH)
  .regex(/^[\x21-\x7e]+$/);

/** The client's Idempotency-Key. Required on every request that moves money. */
export function idempotencyKey(request: FastifyRequest): string {
  const parsed = keySchema.safeParse(request.headers[IDEMPOTENCY_HEADER]);
  if (!parsed.success) {
    throw new HttpError(
      HTTP_BAD_REQUEST,
      "idempotency_key_required",
      "Send an Idempotency-Key header of 1 to 255 visible ASCII characters",
    );
  }
  return parsed.data;
}
