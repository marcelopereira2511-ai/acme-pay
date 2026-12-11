import type { PaymentStatus } from "./api/types";

/**
 * The provider's checkout page is only useful while the payment waits for the
 * customer. Once it is paid, pending, failed or expired the link would lead to a
 * finished page, so the dashboard does not offer it.
 */
export function canOpenCheckout(status: PaymentStatus): boolean {
  return status === "open";
}
