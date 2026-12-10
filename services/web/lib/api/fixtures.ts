import "server-only";

import type {
  AuditEntry,
  Balance,
  Dispute,
  EvalRun,
  InboxEvent,
  Merchant,
  MyInvitation,
  Notification,
  Payment,
  PaymentDetail,
  Payout,
  PendingInvitation,
  Refund,
  Review,
  TeamMember,
  WebhookDelivery,
  WebhookEndpoint,
} from "./types";

// Sample data for preview builds only (WEB_PREVIEW_FIXTURES). It lets the UI
// and all its states be built and reviewed without a live backend or a real
// sign-in. Every status a screen must handle appears at least once. Never used
// in production (see env.ts).

const NOW = Date.parse("2026-11-22T14:30:00Z");
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

export const sampleMerchant: Merchant = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Demo Merchant",
  status: "active",
  // Not the demo merchant, whose team is read-only: the preview shows the controls.
  is_demo: false,
  role: "owner",
};

interface SeedPayment extends Payment {
  readonly detail: Pick<PaymentDetail, "refunded_minor" | "events" | "ledger_entries" | "refunds">;
}

function capture(payment: Payment): PaymentDetail["ledger_entries"] {
  return [
    {
      transaction_id: `${payment.id}-cap`,
      kind: "payment_captured",
      account: "provider_receivable",
      direction: "debit",
      amount_minor: payment.amount_minor,
      currency: payment.currency,
      created_at: payment.updated_at,
    },
    {
      transaction_id: `${payment.id}-cap`,
      kind: "payment_captured",
      account: "merchant_balance",
      direction: "credit",
      amount_minor: payment.amount_minor,
      currency: payment.currency,
      created_at: payment.updated_at,
    },
  ];
}

const paidRefund: Refund = {
  id: "re-0001",
  payment_id: "pay-paid-refunded",
  status: "succeeded",
  amount_minor: 500,
  currency: "EUR",
  reason: "requested_by_customer",
  provider_refund_id: "re_test_9f2a1c",
  created_at: minutesAgo(40),
  updated_at: minutesAgo(39),
};

const seed: SeedPayment[] = [
  {
    id: "pay-paid-refunded",
    status: "paid",
    amount_minor: 4200,
    currency: "EUR",
    description: "Order 10294",
    provider_payment_id: "cs_test_a1b2c3d4e5f6",
    checkout_url: null,
    created_at: minutesAgo(55),
    updated_at: minutesAgo(39),
    detail: {
      refunded_minor: 500,
      events: [
        { from_status: null, to_status: "created", source: "api", occurred_at: minutesAgo(55) },
        { from_status: "created", to_status: "open", source: "api", occurred_at: minutesAgo(55) },
        { from_status: "open", to_status: "paid", source: "webhook", occurred_at: minutesAgo(50) },
      ],
      ledger_entries: [
        ...capture({
          id: "pay-paid-refunded",
          amount_minor: 4200,
          currency: "EUR",
        } as Payment),
        {
          transaction_id: "re-0001-tx",
          kind: "payment_refunded",
          account: "merchant_balance",
          direction: "debit",
          amount_minor: 500,
          currency: "EUR",
          created_at: minutesAgo(39),
        },
        {
          transaction_id: "re-0001-tx",
          kind: "payment_refunded",
          account: "provider_receivable",
          direction: "credit",
          amount_minor: 500,
          currency: "EUR",
          created_at: minutesAgo(39),
        },
      ],
      refunds: [paidRefund],
    },
  },
  {
    id: "pay-open",
    status: "open",
    amount_minor: 1899,
    currency: "EUR",
    description: "Order 10295",
    provider_payment_id: "cs_test_f6e5d4c3b2a1",
    checkout_url: "https://checkout.stripe.test/c/cs_test_f6e5d4c3b2a1",
    created_at: minutesAgo(12),
    updated_at: minutesAgo(12),
    detail: {
      refunded_minor: 0,
      events: [
        { from_status: null, to_status: "created", source: "api", occurred_at: minutesAgo(12) },
        { from_status: "created", to_status: "open", source: "api", occurred_at: minutesAgo(12) },
      ],
      ledger_entries: [],
      refunds: [],
    },
  },
  {
    id: "pay-pending",
    status: "pending",
    amount_minor: 9900,
    currency: "EUR",
    description: "Order 10290 — bank debit",
    provider_payment_id: "cs_test_11aa22bb33cc",
    checkout_url: null,
    created_at: minutesAgo(180),
    updated_at: minutesAgo(174),
    detail: {
      refunded_minor: 0,
      events: [
        { from_status: null, to_status: "created", source: "api", occurred_at: minutesAgo(180) },
        { from_status: "created", to_status: "open", source: "api", occurred_at: minutesAgo(180) },
        {
          from_status: "open",
          to_status: "pending",
          source: "webhook",
          occurred_at: minutesAgo(174),
        },
      ],
      ledger_entries: [],
      refunds: [],
    },
  },
  {
    id: "pay-failed",
    status: "failed",
    amount_minor: 2500,
    currency: "EUR",
    description: "Order 10281 — bank debit",
    provider_payment_id: "cs_test_44dd55ee66ff",
    checkout_url: null,
    created_at: minutesAgo(600),
    updated_at: minutesAgo(540),
    detail: {
      refunded_minor: 0,
      events: [
        { from_status: null, to_status: "created", source: "api", occurred_at: minutesAgo(600) },
        { from_status: "created", to_status: "open", source: "api", occurred_at: minutesAgo(600) },
        {
          from_status: "open",
          to_status: "pending",
          source: "webhook",
          occurred_at: minutesAgo(595),
        },
        {
          from_status: "pending",
          to_status: "failed",
          source: "webhook",
          occurred_at: minutesAgo(540),
        },
      ],
      ledger_entries: [],
      refunds: [],
    },
  },
  {
    id: "pay-expired",
    status: "expired",
    amount_minor: 750,
    currency: "EUR",
    description: "Order 10277",
    provider_payment_id: "cs_test_77gg88hh99ii",
    checkout_url: null,
    created_at: minutesAgo(90),
    updated_at: minutesAgo(58),
    detail: {
      refunded_minor: 0,
      events: [
        { from_status: null, to_status: "created", source: "api", occurred_at: minutesAgo(90) },
        { from_status: "created", to_status: "open", source: "api", occurred_at: minutesAgo(90) },
        {
          from_status: "open",
          to_status: "expired",
          source: "reconciliation",
          occurred_at: minutesAgo(58),
        },
      ],
      ledger_entries: [],
      refunds: [],
    },
  },
];

export const samplePayments: Payment[] = seed.map(({ detail: _detail, ...payment }) => payment);

export function samplePaymentDetail(id: string): PaymentDetail | undefined {
  const row = seed.find((payment) => payment.id === id);
  if (row === undefined) {
    return undefined;
  }
  const { detail, ...payment } = row;
  return { ...payment, ...detail };
}

export const sampleInbox: InboxEvent[] = [
  {
    id: "1012",
    provider_event_id: "evt_1Px9aQ2eZvKYlo2C0a1b2c3d",
    event_type: "checkout.session.completed",
    status: "processed",
    outcome: "applied",
    attempts: 1,
    duplicate_count: 2,
    payment_id: "pay-paid-refunded",
    provider_created_at: minutesAgo(50),
    received_at: minutesAgo(50),
    processed_at: minutesAgo(50),
  },
  {
    id: "1011",
    provider_event_id: "evt_1Px8bR2eZvKYlo2C9z8y7x6w",
    event_type: "checkout.session.async_payment_failed",
    status: "processed",
    outcome: "applied",
    attempts: 1,
    duplicate_count: 0,
    payment_id: "pay-failed",
    provider_created_at: minutesAgo(540),
    received_at: minutesAgo(540),
    processed_at: minutesAgo(540),
  },
  {
    id: "1010",
    provider_event_id: "evt_1Px7cS2eZvKYlo2Cabcdef12",
    event_type: "customer.created",
    status: "ignored",
    outcome: "unhandled_type",
    attempts: 1,
    duplicate_count: 0,
    payment_id: null,
    provider_created_at: minutesAgo(200),
    received_at: minutesAgo(200),
    processed_at: minutesAgo(200),
  },
  {
    id: "1009",
    provider_event_id: "evt_1Px6dT2eZvKYlo2C34567890",
    event_type: "refund.updated",
    status: "received",
    outcome: null,
    attempts: 0,
    duplicate_count: 0,
    payment_id: null,
    provider_created_at: minutesAgo(3),
    received_at: minutesAgo(3),
    processed_at: null,
  },
  {
    id: "1008",
    provider_event_id: "evt_1Px5eU2eZvKYlo2Czyxwvuts",
    event_type: "checkout.session.completed",
    status: "failed",
    outcome: "provider_mismatch",
    attempts: 8,
    duplicate_count: 0,
    payment_id: null,
    provider_created_at: minutesAgo(410),
    received_at: minutesAgo(410),
    processed_at: minutesAgo(400),
  },
];

export const sampleTeam: TeamMember[] = [
  // The first id matches the preview user, so the "you" marker shows.
  { user_id: "preview-user", role: "owner", created_at: minutesAgo(40320) },
  { user_id: "3a7c1e90-2222-4a00-8000-000000000002", role: "admin", created_at: minutesAgo(20160) },
  {
    user_id: "c4e8b215-3333-4a00-8000-000000000003",
    role: "developer",
    created_at: minutesAgo(10080),
  },
  {
    user_id: "f0d9a6b4-4444-4a00-8000-000000000004",
    role: "analyst",
    created_at: minutesAgo(1440),
  },
];

export const samplePendingInvitations: PendingInvitation[] = [
  {
    id: "5b1f0c9e-7777-4a00-8000-000000000007",
    role: "analyst",
    invited_by: "preview-user",
    created_at: minutesAgo(90),
    expires_at: new Date(NOW + 6 * 86_400_000).toISOString(),
  },
  {
    id: "6c2a1d0f-8888-4a00-8000-000000000008",
    role: "support",
    invited_by: "3a7c1e90-2222-4a00-8000-000000000002",
    created_at: minutesAgo(2900),
    expires_at: new Date(NOW + 5 * 86_400_000).toISOString(),
  },
];

export const sampleMyInvitations: MyInvitation[] = [
  {
    id: "7d3b2e1a-9999-4a00-8000-000000000009",
    merchant_name: "Acme Coffee Roasters",
    role: "developer",
    created_at: minutesAgo(120),
    expires_at: new Date(NOW + 6 * 86_400_000).toISOString(),
  },
];

export const sampleRecoveryCodeStatus = { remaining: 10, created_at: minutesAgo(60 * 24 * 3) };

export const sampleAudit: AuditEntry[] = [
  {
    id: "412",
    actor_user_id: "preview-user",
    action: "team.role_changed",
    target: "c4e8b215-3333-4a00-8000-000000000003",
    detail: { from: "analyst", to: "developer" },
    trace_id: "req_7f3a9c21d0b4",
    occurred_at: minutesAgo(35),
  },
  {
    id: "411",
    actor_user_id: "3a7c1e90-2222-4a00-8000-000000000002",
    action: "refund.requested",
    target: "9b2d4f10-5555-4a00-8000-000000000005",
    detail: { payment_id: "pay-paid-refunded", amount_minor: 1250, reason: "duplicate" },
    trace_id: "req_41c8e5a7f9d2",
    occurred_at: minutesAgo(190),
  },
  {
    id: "410",
    actor_user_id: "preview-user",
    action: "team.member_removed",
    target: "f0d9a6b4-4444-4a00-8000-000000000004",
    detail: { role: "analyst" },
    trace_id: "req_a0d17b6e3c58",
    occurred_at: minutesAgo(1500),
  },
  {
    id: "409",
    actor_user_id: "d1c2b3a4-6666-4a00-8000-000000000006",
    action: "account.erased",
    target: null,
    detail: {},
    trace_id: null,
    occurred_at: minutesAgo(4300),
  },
];

export const sampleEvalRuns: EvalRun[] = [
  {
    id: "run-2026-11-21",
    agent: "support",
    model: "vertex-gemini-2.5-flash",
    prompt_version: "support@2026-11-20",
    test_set_version: "support-set@2026-11-18",
    ran_at: minutesAgo(1440),
    categories: [
      { name: "Refund status", n: 40, passed: 38 },
      { name: "Payment lookup", n: 35, passed: 35 },
      { name: "Out of scope → handoff", n: 25, passed: 22 },
      { name: "Hallucination guard", n: 30, passed: 29 },
    ],
  },
  {
    id: "run-2026-11-14",
    agent: "support",
    model: "vertex-gemini-2.5-flash",
    prompt_version: "support@2026-11-12",
    test_set_version: "support-set@2026-11-18",
    ran_at: minutesAgo(11520),
    categories: [
      { name: "Refund status", n: 40, passed: 34 },
      { name: "Payment lookup", n: 35, passed: 33 },
      { name: "Out of scope → handoff", n: 25, passed: 18 },
      { name: "Hallucination guard", n: 30, passed: 27 },
    ],
  },
  {
    id: "run-2026-11-21-sql",
    agent: "text2sql",
    model: "vertex-gemini-2.5-flash",
    prompt_version: "text2sql@2026-11-20",
    test_set_version: "text2sql-set@2026-11-18",
    ran_at: minutesAgo(1430),
    categories: [
      { name: "Counting", n: 3, passed: 3 },
      { name: "Amounts", n: 3, passed: 2 },
      { name: "Declines what it must", n: 4, passed: 4 },
    ],
  },
];

/** Findings of the review queue: one open, one acknowledged. */
export const sampleReviews: Review[] = [
  {
    payment_id: "5b1c0d2e-7a41-4c3b-9f10-2d6e8a4b7c01",
    amount_minor: 4900,
    currency: "EUR",
    found_at: minutesAgo(180),
    last_seen_at: minutesAgo(30),
    acknowledged_at: null,
    note: null,
  },
  {
    payment_id: "9e3a7f55-1c2d-4b86-a0e4-6f1d3c8b2a02",
    amount_minor: 12000,
    currency: "EUR",
    found_at: minutesAgo(4000),
    last_seen_at: minutesAgo(3000),
    acknowledged_at: minutesAgo(2900),
    note: "Paid at the provider after a false failure. Refunded there by hand.",
  },
];

/** Endpoints of the preview: one on and one off, with different versions of the secret. */
export const sampleEndpoints: WebhookEndpoint[] = [
  {
    id: "c0a80001-1111-4111-8111-aaaaaaaaaa01",
    url: "https://hooks.example.com/acme/payments",
    enabled: true,
    secret_version: 2,
    created_at: minutesAgo(60 * 24 * 12),
  },
  {
    id: "c0a80002-2222-4222-8222-bbbbbbbbbb02",
    url: "https://erp.example.org/webhooks/acme",
    enabled: false,
    secret_version: 1,
    created_at: minutesAgo(60 * 24 * 3),
  },
];

/** Deliveries of the first endpoint: delivered, failed with a status, failed without one, pending, a resend. */
export const sampleDeliveries: WebhookDelivery[] = [
  {
    id: "d0a80001-0000-4000-8000-000000000001",
    event_type: "payment.paid",
    status: "delivered",
    attempts: 1,
    last_status: 200,
    last_failure: null,
    next_attempt_at: minutesAgo(50),
    created_at: minutesAgo(50),
    delivered_at: minutesAgo(50),
    resent_from: null,
  },
  {
    id: "d0a80002-0000-4000-8000-000000000002",
    event_type: "refund.succeeded",
    status: "failed",
    attempts: 8,
    last_status: 503,
    last_failure: "http_status",
    next_attempt_at: minutesAgo(300),
    created_at: minutesAgo(900),
    delivered_at: null,
    resent_from: null,
  },
  {
    id: "d0a80003-0000-4000-8000-000000000003",
    event_type: "payment.paid",
    status: "failed",
    attempts: 8,
    last_status: null,
    last_failure: "timeout",
    next_attempt_at: minutesAgo(700),
    created_at: minutesAgo(1500),
    delivered_at: null,
    resent_from: null,
  },
  {
    id: "d0a80004-0000-4000-8000-000000000004",
    event_type: "payment.paid",
    status: "pending",
    attempts: 2,
    last_status: 500,
    last_failure: "http_status",
    next_attempt_at: minutesAgo(-8),
    created_at: minutesAgo(10),
    delivered_at: null,
    resent_from: null,
  },
  {
    id: "d0a80005-0000-4000-8000-000000000005",
    event_type: "payment.paid",
    status: "delivered",
    attempts: 1,
    last_status: 204,
    last_failure: null,
    next_attempt_at: minutesAgo(5),
    created_at: minutesAgo(5),
    delivered_at: minutesAgo(5),
    resent_from: "d0a80003-0000-4000-8000-000000000003",
  },
];

/** What the person was told of in the preview: two unread, two read, one of a kind this build does not know. */
export const sampleNotifications: Notification[] = [
  {
    id: "104",
    kind: "review.opened",
    ref: "5b1c0d2e-7a41-4c3b-9f10-2d6e8a4b7c01",
    created_at: minutesAgo(12),
    read_at: null,
  },
  {
    id: "103",
    kind: "delivery.failed",
    ref: "c0a80001-1111-4111-8111-aaaaaaaaaa01",
    created_at: minutesAgo(95),
    read_at: null,
  },
  {
    id: "102",
    kind: "webhook.failed",
    ref: "00000000-0000-4000-8000-000000000001",
    created_at: minutesAgo(60 * 30),
    read_at: minutesAgo(60 * 20),
  },
  {
    id: "101",
    kind: "something.new",
    ref: "x",
    created_at: minutesAgo(60 * 50),
    read_at: minutesAgo(60 * 49),
  },
];

export const sampleBalance: Balance = {
  currency: "EUR",
  available_minor: 36450,
  captured_minor: 52000,
  refunded_minor: 4550,
  disputed_minor: 5000,
  paid_out_minor: 6000,
};

export const samplePayouts: Payout[] = [
  {
    id: "c1a7d3e0-6b52-4e8a-9d14-7f0b2a5c8e11",
    amount_minor: 4000,
    currency: "EUR",
    created_at: minutesAgo(600),
  },
  {
    id: "d2b8e4f1-7c63-4f9b-8e25-8a1c3b6d9f22",
    amount_minor: 2000,
    currency: "EUR",
    created_at: minutesAgo(5000),
  },
];

export const sampleDisputes: Dispute[] = [
  {
    id: "e3c9f5a2-8d74-4a0c-9f36-9b2d4c7e0a33",
    payment_id: "5b1c0d2e-7a41-4c3b-9f10-2d6e8a4b7c01",
    provider_dispute_id: "dp_1PreviewNeedsResponse",
    amount_minor: 5000,
    currency: "EUR",
    reason: "fraudulent",
    status: "needs_response",
    evidence_due_by: minutesAgo(-9000),
    created_at: minutesAgo(1200),
    updated_at: minutesAgo(1200),
  },
  {
    id: "f4d0a6b3-9e85-4b1d-8a47-0c3e5d8f1b44",
    payment_id: "9e3a7f55-1c2d-4b86-a0e4-6f1d3c8b2a02",
    provider_dispute_id: "dp_2PreviewWon",
    amount_minor: 12000,
    currency: "EUR",
    reason: "product_not_received",
    status: "won",
    evidence_due_by: null,
    created_at: minutesAgo(20000),
    updated_at: minutesAgo(9000),
  },
];
