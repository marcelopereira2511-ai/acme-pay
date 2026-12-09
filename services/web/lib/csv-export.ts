import "server-only";

import { getCsvExport, UnauthorizedError } from "./api/client";
import { requireActive } from "./api/session";
import { canExport, type ExportKind } from "./export-rules";
import { filtersToApiQuery, parsePaymentFilters, type SearchParams } from "./payment-filters";

export type CsvOutcome =
  | { readonly kind: "file"; readonly filename: string; readonly body: string }
  /** More rows than one file holds: narrow the filters. */
  | { readonly kind: "too_large" }
  | { readonly kind: "forbidden" }
  | { readonly kind: "login" }
  | { readonly kind: "failed" };

const DAY_LENGTH = 10;
const HTTP_FORBIDDEN = 403;
const HTTP_UNPROCESSABLE = 422;

/** What the ledger takes of the list's filters: its dates, as the API reads them. */
function ledgerQuery(all: Record<string, string>): Record<string, string> {
  const query: Record<string, string> = {};
  for (const key of ["created_from", "created_before"]) {
    const value = all[key];
    if (value !== undefined) {
      query[key] = value;
    }
  }
  return query;
}

/**
 * A merchant's CSV file as the API made it, to be saved. The merchant is the session's, the filters
 * come from the address and are read as the list reads them (what is not valid is dropped, never
 * passed on), and the file's name carries the day and nothing about the merchant. A role that cannot
 * export is not sent to the API at all, which would refuse it.
 */
export async function downloadCsv(
  kind: ExportKind,
  params: SearchParams,
  now: Date = new Date(),
): Promise<CsvOutcome> {
  const { merchant } = await requireActive();
  if (!canExport(merchant.role)) {
    return { kind: "forbidden" };
  }
  const all = filtersToApiQuery(parsePaymentFilters(params));
  const query = kind === "ledger" ? ledgerQuery(all) : all;

  let result: Awaited<ReturnType<typeof getCsvExport>>;
  try {
    result = await getCsvExport(merchant.merchant_id, kind, query);
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return { kind: "login" };
    }
    throw error;
  }
  if (result.ok) {
    return {
      kind: "file",
      filename: `acme-pay-${kind}-${now.toISOString().slice(0, DAY_LENGTH)}.csv`,
      body: result.body,
    };
  }
  if (result.status === HTTP_UNPROCESSABLE && result.code === "export_too_large") {
    return { kind: "too_large" };
  }
  if (result.status === HTTP_FORBIDDEN) {
    return { kind: "forbidden" };
  }
  return { kind: "failed" };
}
