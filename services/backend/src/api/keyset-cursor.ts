import { z } from "zod";
import { HttpError } from "../shared/errors.ts";

// The years a record of this system can have a moment in: Postgres cannot store year 0000, and
// nobody asks about a year this system will not see.
export const FIRST_YEAR = 1970;
export const LAST_YEAR = 2199;
export const YEAR_DIGITS = 4;

const HTTP_BAD_REQUEST = 400;

// The creation time of the last row of a page to the microsecond, as Postgres prints it.
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;

/**
 * Whether the text is a moment that exists, in the years above. `Date.parse` is no check of
 * it (it rolls "Feb 30" over, and accepts year 0000, which Postgres refuses with an error
 * that would be a 500), so the date is built and read back.
 */
export function isRealMoment(value: string): boolean {
  const year = Number(value.slice(0, YEAR_DIGITS));
  if (year < FIRST_YEAR || year > LAST_YEAR) {
    return false;
  }
  const date = new Date(`${value.slice(0, 19)}Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19);
}

export interface KeysetCursor {
  /** The position a cursor names, or undefined for the first page; a bad cursor is a 400. */
  decode(cursor: string | undefined): [string, string] | undefined;
  encode(row: { cursor_time: string; id: string }): string;
}

/**
 * The cursor of a list ordered newest first by (time, id): opaque to clients, it carries a
 * position and never a result set. The id's own shape is the list's (a uuid, a bigint).
 */
export function createKeysetCursor(idSchema: z.ZodType<string>): KeysetCursor {
  const schema = z.tuple([z.string().regex(CURSOR_TIME).refine(isRealMoment), idSchema]);
  return {
    decode(cursor) {
      if (cursor === undefined) {
        return undefined;
      }
      try {
        const decoded: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
        return schema.parse(decoded);
      } catch {
        throw new HttpError(HTTP_BAD_REQUEST, "validation_error", "Invalid request: cursor");
      }
    },
    encode(row) {
      return Buffer.from(JSON.stringify([row.cursor_time, row.id])).toString("base64url");
    },
  };
}
