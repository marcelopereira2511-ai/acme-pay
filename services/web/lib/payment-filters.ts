import { PAYMENT_STATUSES, type PaymentStatus } from "./api/types";

/**
 * What the payments list is filtered by. It lives in the address (a person can bookmark
 * a filter, go back to it and share it), so everything here starts from the address
 * bar, which is untrusted: a value that is not what it should be is dropped, never
 * passed on.
 */
export interface PaymentFilters {
  /** Matches the start of an id, the start of the provider's id, or text anywhere in the description. */
  readonly q: string | undefined;
  readonly statuses: readonly PaymentStatus[];
  /** A day as YYYY-MM-DD, in UTC: the first and the last day to show, both included. */
  readonly from: string | undefined;
  readonly to: string | undefined;
}

/** What Next gives a page for its query: one value, or a list when a key is repeated. */
export type SearchParams = Readonly<Record<string, string | string[] | undefined>>;
type SearchValue = string | string[] | undefined;

/** The most the API takes in a search. */
export const MAX_SEARCH_LENGTH = 100;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 86_400_000;
// The years the API takes (its own range): year 0000 is a 500 there and the day after 9999-12-31
// is not a moment it can read.
const FIRST_YEAR = 1970;
const LAST_YEAR = 2199;
const YEAR_DIGITS = 4;
// A control character (a NUL above all) is no part of a search, and the API refuses it.
const LAST_CONTROL_CODE = 0x1f;
const DELETE_CODE = 0x7f;

function hasControlCharacter(text: string): boolean {
  return [...text].some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code <= LAST_CONTROL_CODE || code === DELETE_CODE;
  });
}

function first(value: SearchValue): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** A day that exists: "2026-02-30" does not, and a date library that rolls it over would hide that. */
function realDay(value: SearchValue): string | undefined {
  const day = first(value);
  if (day === undefined || !DAY.test(day)) {
    return undefined;
  }
  const year = Number(day.slice(0, YEAR_DIGITS));
  if (year < FIRST_YEAR || year > LAST_YEAR) {
    return undefined;
  }
  const at = Date.parse(`${day}T00:00:00.000Z`);
  return Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== day ? undefined : day;
}

export function parsePaymentFilters(params: SearchParams): PaymentFilters {
  const search = first(params.q)?.trim().slice(0, MAX_SEARCH_LENGTH);
  const asked = params.status === undefined ? [] : [params.status].flat();
  return {
    q: search === undefined || search === "" || hasControlCharacter(search) ? undefined : search,
    // In the order the screens list them, each once, and only ones that exist.
    statuses: PAYMENT_STATUSES.filter((status) => asked.includes(status)),
    from: realDay(params.from),
    to: realDay(params.to),
  };
}

export function hasFilters(filters: PaymentFilters): boolean {
  return (
    filters.q !== undefined ||
    filters.statuses.length > 0 ||
    filters.from !== undefined ||
    filters.to !== undefined
  );
}

/**
 * The filters as the API takes them. A range there is from a moment, included, to a
 * moment, excluded, so the last day shown ends where the next one starts.
 */
export function filtersToApiQuery(filters: PaymentFilters): Record<string, string> {
  const query: Record<string, string> = {};
  if (filters.q !== undefined) {
    query.q = filters.q;
  }
  if (filters.statuses.length > 0) {
    query.status = filters.statuses.join(",");
  }
  if (filters.from !== undefined) {
    query.created_from = `${filters.from}T00:00:00.000Z`;
  }
  if (filters.to !== undefined) {
    const nextDay = Date.parse(`${filters.to}T00:00:00.000Z`) + MS_PER_DAY;
    query.created_before = new Date(nextDay).toISOString();
  }
  return query;
}

/** The query of a link to this page: the filters, and the cursor of the page to show. */
export function filtersToSearch(filters: PaymentFilters, cursor: string | undefined): string {
  const params = new URLSearchParams();
  if (filters.q !== undefined) {
    params.set("q", filters.q);
  }
  for (const status of filters.statuses) {
    params.append("status", status);
  }
  if (filters.from !== undefined) {
    params.set("from", filters.from);
  }
  if (filters.to !== undefined) {
    params.set("to", filters.to);
  }
  if (cursor !== undefined) {
    params.set("cursor", cursor);
  }
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}
