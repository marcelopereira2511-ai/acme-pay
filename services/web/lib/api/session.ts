import "server-only";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { getMe, type Me, type Membership, UnauthorizedError } from "./client";

const MERCHANT_COOKIE = "acme_merchant";

/**
 * The signed-in account, memoised for the request. Redirects to sign-in when
 * there is no valid session, so every authed page can call it freely.
 */
export const requireSession = cache(async (): Promise<Me> => {
  try {
    return await getMe();
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      redirect("/login");
    }
    throw error;
  }
});

export interface ActiveContext {
  readonly me: Me;
  readonly merchant: Membership;
  /** Every merchant the account belongs to, for the switcher. */
  readonly merchants: readonly Membership[];
}

/**
 * The account plus the merchant it is acting as: the one named by the
 * `acme_merchant` cookie when it is one of the account's, otherwise the first.
 * Redirects to sign-in, the no-merchant screen, or the terms gate as needed.
 */
export const requireActive = cache(async (): Promise<ActiveContext> => {
  const me = await requireSession();
  if (me.memberships.length === 0) {
    redirect("/no-merchant");
  }
  if (!me.terms.accepted) {
    redirect("/terms");
  }
  const store = await cookies();
  const chosen = store.get(MERCHANT_COOKIE)?.value;
  const merchant =
    me.memberships.find((membership) => membership.merchant_id === chosen) ?? me.memberships[0];
  if (merchant === undefined) {
    redirect("/no-merchant");
  }
  return { me, merchant, merchants: me.memberships };
});

export { MERCHANT_COOKIE };
