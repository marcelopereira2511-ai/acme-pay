import type { Membership } from "./api/client";
import type { PaymentDetail } from "./api/types";

// Who may refund. The API is what decides (permission "refunds:write"); this
// only keeps the button from being offered to people it would refuse.
const REFUND_ROLES: readonly Membership["role"][] = ["owner", "admin"];

export function canRefund(role: Membership["role"]): boolean {
  return REFUND_ROLES.includes(role);
}

/**
 * How much of a payment can still be refunded, in minor units. A refund that
 * failed gives its amount back; one that is created, pending or succeeded holds
 * it, which is how the API counts it too. Only a paid payment can be refunded.
 */
export function refundableMinor(
  payment: Pick<PaymentDetail, "status" | "amount_minor" | "refunds">,
): number {
  if (payment.status !== "paid") {
    return 0;
  }
  const held = payment.refunds
    .filter((refund) => refund.status !== "failed")
    .reduce((total, refund) => total + refund.amount_minor, 0);
  return Math.max(0, payment.amount_minor - held);
}
