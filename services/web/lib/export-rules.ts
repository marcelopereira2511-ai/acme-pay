import type { Role } from "./api/types";
import { filtersToSearch, type PaymentFilters } from "./payment-filters";

/** The three files the API makes (ADR 0038). */
export const EXPORT_KINDS = ["payments", "reconciliation", "ledger"] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

// Who may export. The API decides (permission "exports:read"); this only keeps the links from being
// offered to people it would refuse.
const EXPORT_ROLES: readonly Role[] = ["owner", "admin", "analyst"];

export function canExport(role: Role): boolean {
  return EXPORT_ROLES.includes(role);
}

/**
 * The query of the link to a file. The payments and the reconciliation take what the list is
 * filtered by (so the file is what the person sees); the ledger has no search and no statuses of its
 * own, only a range of dates.
 */
export function exportSearch(kind: ExportKind, filters: PaymentFilters): string {
  if (kind !== "ledger") {
    return filtersToSearch(filters, undefined);
  }
  return filtersToSearch(
    { q: undefined, statuses: [], from: filters.from, to: filters.to },
    undefined,
  );
}

const NOTICES: Readonly<Record<string, string>> = {
  too_large:
    "That export has too many rows for one file. Narrow the filters or the dates and try again.",
  failed: "The export could not be made right now. Try again in a moment.",
  forbidden: "Your role cannot export. Ask an owner, an admin or an analyst.",
};

/**
 * What to say about an export that has just ended here. Only the exact values the route sets show
 * anything; whatever else is in the address is ignored.
 */
export function exportNotice(value: string | undefined): string | undefined {
  return typeof value === "string" && Object.hasOwn(NOTICES, value) ? NOTICES[value] : undefined;
}
