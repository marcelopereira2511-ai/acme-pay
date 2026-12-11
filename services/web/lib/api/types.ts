import { z } from "zod";

// View models for the dashboards, validated at the fetch boundary. These
// mirror the backend's response shapes; the web app never imports server code.

export const PAYMENT_STATUSES = [
  "created",
  "open",
  "pending",
  "paid",
  "failed",
  "expired",
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const REFUND_REASONS = ["duplicate", "fraudulent", "requested_by_customer"] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];

export const REFUND_STATUSES = ["created", "pending", "succeeded", "failed"] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

export const paymentSchema = z.object({
  id: z.string(),
  status: z.enum(PAYMENT_STATUSES),
  amount_minor: z.number().int(),
  currency: z.string(),
  description: z.string(),
  provider_payment_id: z.string().nullable(),
  checkout_url: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Payment = z.infer<typeof paymentSchema>;

export const paymentEventSchema = z.object({
  from_status: z.enum(PAYMENT_STATUSES).nullable(),
  to_status: z.enum(PAYMENT_STATUSES),
  source: z.enum(["api", "provider", "webhook", "reconciliation"]),
  occurred_at: z.string(),
});
export type PaymentEvent = z.infer<typeof paymentEventSchema>;

export const ledgerEntrySchema = z.object({
  transaction_id: z.string(),
  // The kinds the database allows (migration 0020; test/ledger-kinds.test.ts keeps them equal).
  // A payment's own ledger holds the capture, refunds and, if disputed, the dispute's funds; a
  // payout belongs to the merchant and is listed here only so that the two lists cannot drift.
  kind: z.enum([
    "payment_captured",
    "payment_refunded",
    "payout_paid",
    "dispute_withdrawn",
    "dispute_reinstated",
  ]),
  account: z.enum(["provider_receivable", "merchant_balance"]),
  direction: z.enum(["debit", "credit"]),
  amount_minor: z.number().int(),
  currency: z.string(),
  created_at: z.string(),
});
export type LedgerEntry = z.infer<typeof ledgerEntrySchema>;

export const refundSchema = z.object({
  id: z.string(),
  payment_id: z.string(),
  status: z.enum(REFUND_STATUSES),
  amount_minor: z.number().int(),
  currency: z.string(),
  reason: z.enum(REFUND_REASONS).nullable(),
  provider_refund_id: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Refund = z.infer<typeof refundSchema>;

export const paymentDetailSchema = paymentSchema.extend({
  refunded_minor: z.number().int(),
  events: z.array(paymentEventSchema),
  ledger_entries: z.array(ledgerEntrySchema),
  refunds: z.array(refundSchema),
});
export type PaymentDetail = z.infer<typeof paymentDetailSchema>;

export interface Page<T> {
  readonly data: T[];
  readonly nextCursor: string | null;
}

/** The roles the API knows, most trusted first. */
export const ROLES = ["owner", "admin", "developer", "analyst", "support"] as const;

export const merchantSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.enum(["active", "suspended"]),
  is_demo: z.boolean(),
  role: z.enum(ROLES),
});
export type Merchant = z.infer<typeof merchantSchema>;

// The webhook inbox, as the dashboard shows it. last_error is deliberately
// absent: the backend maps a failed event to a fixed, safe message.
export const INBOX_STATUSES = ["received", "processed", "ignored", "failed"] as const;
export type InboxStatus = (typeof INBOX_STATUSES)[number];

export const inboxEventSchema = z.object({
  id: z.string(),
  provider_event_id: z.string(),
  event_type: z.string(),
  status: z.enum(INBOX_STATUSES),
  outcome: z.string().nullable(),
  attempts: z.number().int(),
  duplicate_count: z.number().int(),
  payment_id: z.string().nullable(),
  provider_created_at: z.string(),
  received_at: z.string(),
  processed_at: z.string().nullable(),
});
export type InboxEvent = z.infer<typeof inboxEventSchema>;

// A payment that failed here and that the provider says was paid, for a person to decide (ADR 0040).
export const reviewSchema = z.object({
  payment_id: z.string(),
  amount_minor: z.number().int(),
  currency: z.string(),
  found_at: z.string(),
  last_seen_at: z.string(),
  acknowledged_at: z.string().nullable(),
  note: z.string().nullable(),
});
export type Review = z.infer<typeof reviewSchema>;

// An address that receives a merchant's events, signed (ADR 0041). The secret is not here: it is
// shown when the endpoint is made or its secret rotated, and never read again.
export const webhookEndpointSchema = z.object({
  id: z.string(),
  url: z.string(),
  enabled: z.boolean(),
  secret_version: z.number().int(),
  created_at: z.string(),
});
export type WebhookEndpoint = z.infer<typeof webhookEndpointSchema>;

export const DELIVERY_STATUSES = ["pending", "delivered", "failed"] as const;

// One delivery of an event to an endpoint: what came of it, in words from a fixed vocabulary, and
// never what the receiver said.
export const webhookDeliverySchema = z.object({
  id: z.string(),
  event_type: z.string(),
  status: z.enum(DELIVERY_STATUSES),
  attempts: z.number().int(),
  last_status: z.number().int().nullable(),
  last_failure: z.string().nullable(),
  next_attempt_at: z.string(),
  created_at: z.string(),
  delivered_at: z.string().nullable(),
  resent_from: z.string().nullable(),
});
export type WebhookDelivery = z.infer<typeof webhookDeliverySchema>;

// What a person was told of (ADR 0042): a kind and the id of what it is about, never a sentence.
export const notificationSchema = z.object({
  id: z.string(),
  kind: z.string(),
  ref: z.string(),
  created_at: z.string(),
  read_at: z.string().nullable(),
});
export type Notification = z.infer<typeof notificationSchema>;

// What the support assistant answered (ADR 0024): text, whether it handed the question to a person,
// and which model and prompt wrote it. The text is shown as text and never as markup.
export const supportAnswerSchema = z.object({
  answer: z.string().min(1).max(4000),
  handed_off: z.boolean(),
  model: z.string().max(200),
  prompt_version: z.string().max(200),
});
export type SupportAnswer = z.infer<typeof supportAnswerSchema>;

// What a question to the data came to (ADR 0025): the query that was run and its rows, or why none
// was. A cell is any JSON value; the page shows it as text.
export const reportAnswerSchema = z.object({
  model: z.string().max(200),
  prompt_version: z.string().max(200),
  sql: z.string().max(10_000).nullable(),
  declined: z.boolean(),
  reason: z.string().max(500).nullable().optional(),
  columns: z.array(z.string().max(200)).max(50),
  rows: z.array(z.array(z.unknown()).max(50)).max(1000),
  truncated: z.boolean().optional(),
});
export type ReportAnswer = z.infer<typeof reportAnswerSchema>;

// Agent evaluations. The agents service is a later phase; the dashboard screen
// and this shape exist now, fed by seed data until the agents run.
export const evalRunSchema = z.object({
  id: z.string(),
  agent: z.enum(["support", "text2sql"]),
  model: z.string(),
  prompt_version: z.string(),
  test_set_version: z.string(),
  ran_at: z.string(),
  categories: z.array(
    z.object({
      name: z.string(),
      n: z.number().int(),
      passed: z.number().int(),
    }),
  ),
});
export type EvalRun = z.infer<typeof evalRunSchema>;

export type Role = Merchant["role"];

export const teamMemberSchema = z.object({
  user_id: z.string(),
  role: z.enum(ROLES),
  created_at: z.string(),
});
export type TeamMember = z.infer<typeof teamMemberSchema>;

// One entry of the merchant's audit log. The actor and the target are pseudonymous ids; the
// detail is whatever the action wrote (a record of plain values), shown by lib/audit.ts.
export const auditEntrySchema = z.object({
  id: z.string(),
  actor_user_id: z.string(),
  action: z.string(),
  target: z.string().nullable(),
  detail: z.unknown(),
  trace_id: z.string().nullable(),
  occurred_at: z.string(),
});
export type AuditEntry = z.infer<typeof auditEntrySchema>;

// An invitation the merchant's staff see (pending ones only), and one the invited person sees.
// Neither carries an address: the API keeps none.
export const pendingInvitationSchema = z.object({
  id: z.string(),
  role: z.enum(ROLES),
  invited_by: z.string(),
  created_at: z.string(),
  expires_at: z.string(),
});
export type PendingInvitation = z.infer<typeof pendingInvitationSchema>;

export const myInvitationSchema = z.object({
  id: z.string(),
  merchant_name: z.string(),
  role: z.enum(ROLES),
  created_at: z.string(),
  expires_at: z.string(),
});
export type MyInvitation = z.infer<typeof myInvitationSchema>;

// What the merchant is owed, read by the API from the ledger and split by where it came from
// (ADR 0044). Whole minor units; the one currency of the system.
export const balanceSchema = z.object({
  currency: z.string(),
  available_minor: z.number().int(),
  captured_minor: z.number().int(),
  refunded_minor: z.number().int(),
  disputed_minor: z.number().int(),
  paid_out_minor: z.number().int(),
});
export type Balance = z.infer<typeof balanceSchema>;

// A simulated payout out of that balance: nothing is paid anywhere (ADR 0044).
export const payoutSchema = z.object({
  id: z.string(),
  amount_minor: z.number().int(),
  currency: z.string(),
  created_at: z.string(),
});
export type Payout = z.infer<typeof payoutSchema>;

// The provider's own eight words for where a dispute stands. A word added later is shown as it is.
export const disputeSchema = z.object({
  id: z.string(),
  // Made into a link to the payment: only what is an id may be one.
  payment_id: z.uuid(),
  provider_dispute_id: z.string(),
  amount_minor: z.number().int(),
  currency: z.string(),
  reason: z.string(),
  status: z.string(),
  evidence_due_by: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Dispute = z.infer<typeof disputeSchema>;
