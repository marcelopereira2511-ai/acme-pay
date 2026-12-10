import { describe, expect, it } from "vitest";
import {
  AUDIT_ACTIONS,
  actionLabel,
  canSeeAudit,
  describeDetail,
  parseAuditAction,
} from "../lib/audit";

describe("who sees the audit log", () => {
  it.each([
    ["owner", true],
    ["admin", true],
    ["developer", false],
    ["analyst", false],
    ["support", false],
  ] as const)("%s: %s", (role, expected) => {
    expect(canSeeAudit(role)).toBe(expected);
  });
});

describe("naming an action", () => {
  it("says in words what the known actions are", () => {
    expect(actionLabel("team.role_changed")).toBe("Role changed");
    expect(actionLabel("team.member_removed")).toBe("Member removed");
    expect(actionLabel("refund.requested")).toBe("Refund requested");
    expect(actionLabel("account.erased")).toBe("Account erased");
    expect(actionLabel("merchant.created")).toBe("Merchant created");
    expect(actionLabel("team.invitation_created")).toBe("Invitation sent");
    expect(actionLabel("team.invitation_revoked")).toBe("Invitation revoked");
    expect(actionLabel("team.member_added")).toBe("Member joined");
    expect(actionLabel("export.payments")).toBe("Payments exported");
    expect(actionLabel("export.ledger")).toBe("Ledger exported");
    expect(actionLabel("export.reconciliation")).toBe("Reconciliation exported");
    expect(actionLabel("webhook.retried")).toBe("Webhook sent back");
    expect(actionLabel("review.acknowledged")).toBe("Finding acknowledged");
    expect(actionLabel("payout.created")).toBe("Payout made");
    expect(actionLabel("webhook_endpoint.created")).toBe("Webhook endpoint added");
    expect(actionLabel("webhook_endpoint.updated")).toBe("Webhook endpoint changed");
    expect(actionLabel("webhook_endpoint.secret_rotated")).toBe("Webhook secret rotated");
    expect(actionLabel("webhook_endpoint.deleted")).toBe("Webhook endpoint removed");
    expect(actionLabel("webhook_endpoint.tested")).toBe("Webhook test sent");
    expect(actionLabel("webhook_delivery.resent")).toBe("Webhook delivery resent");
  });

  it("shows an action it does not know as it was written, never hides it", () => {
    expect(actionLabel("thing.happened")).toBe("thing.happened");
  });

  it("lists the known actions for the filter, each with its label", () => {
    expect(AUDIT_ACTIONS.map((entry) => entry.value)).toEqual([
      "team.role_changed",
      "team.member_removed",
      "refund.requested",
      "account.erased",
      "merchant.created",
      "team.invitation_created",
      "team.invitation_revoked",
      "team.member_added",
      "export.payments",
      "export.ledger",
      "export.reconciliation",
      "webhook.retried",
      "review.acknowledged",
      "payout.created",
      "webhook_endpoint.created",
      "webhook_endpoint.updated",
      "webhook_endpoint.secret_rotated",
      "webhook_endpoint.deleted",
      "webhook_endpoint.tested",
      "webhook_delivery.resent",
    ]);
  });
});

describe("describing what an entry of a webhook endpoint says", () => {
  it("an endpoint made or removed says its host", () => {
    expect(describeDetail("webhook_endpoint.created", { host: "hooks.example.com" })).toBe(
      "hooks.example.com",
    );
    expect(describeDetail("webhook_endpoint.deleted", { host: "hooks.example.com" })).toBe(
      "hooks.example.com",
    );
  });

  it("a change says what was changed, and the new host if the address was", () => {
    expect(
      describeDetail("webhook_endpoint.updated", {
        changed: ["enabled", "url"],
        host: "b.example.com",
      }),
    ).toBe("changed enabled, url, now b.example.com");
    expect(describeDetail("webhook_endpoint.updated", { changed: ["enabled"] })).toBe(
      "changed enabled",
    );
  });

  it("a rotation says the version and a resend the event's type", () => {
    expect(describeDetail("webhook_endpoint.secret_rotated", { secret_version: 3 })).toBe(
      "now version 3",
    );
    expect(describeDetail("webhook_delivery.resent", { event_type: "payment.paid" })).toBe(
      "payment.paid",
    );
  });

  it("an entry of an unexpected shape still shows its plain values", () => {
    expect(describeDetail("webhook_endpoint.updated", { changed: "enabled" })).toBe(
      "changed: enabled",
    );
  });
});

describe("describing what an entry says", () => {
  it("a role change says from which role to which", () => {
    expect(describeDetail("team.role_changed", { from: "developer", to: "support" })).toBe(
      "developer → support",
    );
  });

  it("an invitation and a joining say the role", () => {
    expect(describeDetail("team.invitation_created", { role: "analyst" })).toBe("as analyst");
    expect(describeDetail("team.member_added", { role: "developer", invited_by: "x" })).toBe(
      "as developer",
    );
    expect(describeDetail("team.invitation_revoked", {})).toBe("");
  });

  it("a webhook sent back says which event and after how many attempts", () => {
    expect(describeDetail("webhook.retried", { event_id: "evt_123", attempts: 5 })).toBe(
      "evt_123, after 5 attempts",
    );
    expect(describeDetail("webhook.retried", { event_id: "evt_123" })).toBe("event_id: evt_123");
  });

  it("a payout says its amount in euros, and nothing it was not given", () => {
    expect(describeDetail("payout.created", { amount_minor: 60000 })).toMatch(/600\.00/);
    // What it was not given as a number is shown as plain text, not read as an amount.
    expect(describeDetail("payout.created", { amount_minor: "60000" })).toBe("amount_minor: 60000");
    expect(describeDetail("payout.created", {})).toBe("");
  });

  it("an acknowledged finding says how long the note is, never the note", () => {
    expect(describeDetail("review.acknowledged", { note_length: 36 })).toBe(
      "note of 36 characters",
    );
    expect(describeDetail("review.acknowledged", {})).toBe("");
  });

  it("a removal says which role the member had", () => {
    expect(describeDetail("team.member_removed", { role: "analyst" })).toBe("was analyst");
  });

  it("a refund says how much and why (the system takes euros only)", () => {
    expect(
      describeDetail("refund.requested", {
        payment_id: "p",
        amount_minor: 500,
        reason: "duplicate",
      }),
    ).toBe("€5.00, duplicate");
  });

  it("an erasure has nothing more to say", () => {
    expect(describeDetail("account.erased", {})).toBe("");
  });

  it("a known action with a detail of another shape falls back to its plain values", () => {
    expect(describeDetail("team.role_changed", { surprise: "yes" })).toBe("surprise: yes");
  });

  it("an unknown action lists plain values by key, and nothing nested", () => {
    expect(describeDetail("thing.happened", { b: 2, a: "x", nested: { deep: 1 }, list: [1] })).toBe(
      "a: x, b: 2",
    );
  });

  it("says nothing of a detail that is not a record of values", () => {
    expect(describeDetail("thing.happened", [1, 2])).toBe("");
    expect(describeDetail("thing.happened", null)).toBe("");
    expect(describeDetail("thing.happened", "text")).toBe("");
  });

  it("cuts a long detail short", () => {
    const text = describeDetail("thing.happened", { a: "x".repeat(500) });

    expect(text.length).toBeLessThanOrEqual(121);
    expect(text.endsWith("…")).toBe(true);
  });
});

describe("reading the action from the address", () => {
  it("keeps an action in the shape of one", () => {
    expect(parseAuditAction({ action: "team.role_changed" })).toBe("team.role_changed");
    expect(parseAuditAction({ action: "payment.refund_2.requested" })).toBe(
      "payment.refund_2.requested",
    );
  });

  it.each([
    ["nothing", undefined],
    ["empty", ""],
    ["not in the shape", "Bad Action"],
    ["too long", `${"a".repeat(120)}.x`],
    ["repeated", ["team.role_changed", "refund.requested"]],
  ])("drops %s", (_label, value) => {
    expect(parseAuditAction({ action: value })).toBeUndefined();
  });
});
