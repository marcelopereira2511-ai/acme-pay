import type { Role } from "./api/types";
import { formatMoney } from "./format";
import type { SearchParams } from "./payment-filters";

/**
 * Whether the person gets the audit log in the navigation. The API and the database make
 * the same decision again (permission `audit:read`); this only keeps the page from offering
 * a screen they would be refused.
 */
export function canSeeAudit(role: Role): boolean {
  return role === "owner" || role === "admin";
}

/** The actions the API writes, in the order the filter lists them. */
export const AUDIT_ACTIONS: readonly { readonly value: string; readonly label: string }[] = [
  { value: "team.role_changed", label: "Role changed" },
  { value: "team.member_removed", label: "Member removed" },
  { value: "refund.requested", label: "Refund requested" },
  { value: "account.erased", label: "Account erased" },
  { value: "merchant.created", label: "Merchant created" },
  { value: "team.invitation_created", label: "Invitation sent" },
  { value: "team.invitation_revoked", label: "Invitation revoked" },
  { value: "team.member_added", label: "Member joined" },
  { value: "export.payments", label: "Payments exported" },
  { value: "export.ledger", label: "Ledger exported" },
  { value: "export.reconciliation", label: "Reconciliation exported" },
  { value: "webhook.retried", label: "Webhook sent back" },
  { value: "review.acknowledged", label: "Finding acknowledged" },
  { value: "payout.created", label: "Payout made" },
  { value: "webhook_endpoint.created", label: "Webhook endpoint added" },
  { value: "webhook_endpoint.updated", label: "Webhook endpoint changed" },
  { value: "webhook_endpoint.secret_rotated", label: "Webhook secret rotated" },
  { value: "webhook_endpoint.deleted", label: "Webhook endpoint removed" },
  { value: "webhook_endpoint.tested", label: "Webhook test sent" },
  { value: "webhook_delivery.resent", label: "Webhook delivery resent" },
];

/** An action in words; one this page does not know is shown as it was written, never hidden. */
export function actionLabel(action: string): string {
  return AUDIT_ACTIONS.find((known) => known.value === action)?.label ?? action;
}

const MAX_DETAIL_LENGTH = 120;

type Detail = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Detail {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function words(value: unknown): string | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === "string") && value.length > 0
    ? value.join(", ")
    : undefined;
}

function plainValues(detail: Detail): string {
  const parts = Object.keys(detail)
    .sort()
    .flatMap((key) => {
      const value = detail[key];
      return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
        ? [`${key}: ${value}`]
        : [];
    });
  return parts.join(", ");
}

function knownDetail(action: string, detail: Detail): string | undefined {
  if (action === "team.role_changed") {
    const from = text(detail.from);
    const to = text(detail.to);
    return from !== undefined && to !== undefined ? `${from} → ${to}` : undefined;
  }
  if (action === "team.invitation_created" || action === "team.member_added") {
    const role = text(detail.role);
    return role !== undefined ? `as ${role}` : undefined;
  }
  if (action === "team.member_removed") {
    const role = text(detail.role);
    return role !== undefined ? `was ${role}` : undefined;
  }
  if (action === "review.acknowledged") {
    const length = detail.note_length;
    return typeof length === "number" ? `note of ${length} characters` : undefined;
  }
  if (action === "payout.created") {
    const amount = detail.amount_minor;
    return typeof amount === "number" && Number.isSafeInteger(amount)
      ? `of ${formatMoney(amount, "EUR")}`
      : undefined;
  }
  if (action === "webhook.retried") {
    const eventId = text(detail.event_id);
    const attempts = detail.attempts;
    return eventId !== undefined && typeof attempts === "number"
      ? `${eventId}, after ${attempts} attempts`
      : undefined;
  }
  if (action === "webhook_endpoint.created" || action === "webhook_endpoint.deleted") {
    return text(detail.host);
  }
  if (action === "webhook_endpoint.updated") {
    const changed = words(detail.changed);
    const host = text(detail.host);
    if (changed === undefined) {
      return undefined;
    }
    return host === undefined ? `changed ${changed}` : `changed ${changed}, now ${host}`;
  }
  if (action === "webhook_endpoint.secret_rotated") {
    const version = detail.secret_version;
    return typeof version === "number" ? `now version ${version}` : undefined;
  }
  if (action === "webhook_delivery.resent") {
    return text(detail.event_type);
  }
  if (action === "refund.requested") {
    const amount = detail.amount_minor;
    const reason = text(detail.reason);
    if (typeof amount !== "number" || reason === undefined) {
      return undefined;
    }
    // The system takes euros only (ADR 0009), and the entry does not carry the currency.
    return `${formatMoney(amount, "EUR")}, ${reason}`;
  }
  return undefined;
}

/**
 * What an entry says beyond who, what and when. Written for the shapes the API writes; any
 * other shape is shown as its plain values (never nested ones) so nothing is hidden, and cut
 * short so one entry cannot take the page over. React escapes the text.
 */
export function describeDetail(action: string, raw: unknown): string {
  // The column holds any JSON; only a record of values has anything to say.
  const detail: Detail = isRecord(raw) ? raw : {};
  const described = knownDetail(action, detail) ?? plainValues(detail);
  return described.length > MAX_DETAIL_LENGTH
    ? `${described.slice(0, MAX_DETAIL_LENGTH)}…`
    : described;
}

const MAX_ACTION_LENGTH = 100;
// The same pattern as the API's (backend/src/api/routes/audit.ts): keep them equal.
const ACTION_SHAPE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

/** The action filter from the address, which is untrusted: one value in the shape of an action, or none. */
export function parseAuditAction(params: SearchParams): string | undefined {
  const value = params.action;
  if (typeof value !== "string" || value.length > MAX_ACTION_LENGTH || !ACTION_SHAPE.test(value)) {
    return undefined;
  }
  return value;
}
