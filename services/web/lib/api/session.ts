import "server-only";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { authenticatorState } from "../second-factor";
import { AccountErasedError, getMe, type Me, type Membership, UnauthorizedError } from "./client";

const MERCHANT_COOKIE = "acme_merchant";
const ACCOUNT_PATH = "/account";
const AUTHENTICATOR_PATH = "/set-up-authenticator";

/**
 * The signed-in account, memoised for the request. Redirects to sign-in when
 * there is no valid session, so every authed page can call it freely. An account
 * that was erased but whose sign-in is still alive (the erasure stopped half way)
 * goes to the account page, the one place that can finish it; sending it to
 * sign-in would loop, since signing in works.
 */
export const requireSession = cache(async (): Promise<Me> => {
  try {
    return await getMe();
  } catch (error) {
    if (error instanceof AccountErasedError) {
      redirect(ACCOUNT_PATH);
    }
    if (error instanceof UnauthorizedError) {
      redirect("/login");
    }
    throw error;
  }
});

/** What the account page sees: a live account, or one whose deletion is still to finish. */
export type AccountState =
  | { readonly kind: "active"; readonly me: Me }
  | { readonly kind: "erased" };

/**
 * For the account page and its frame, which must open for anyone signed in:
 * with no merchant, with the terms not accepted, and after an erasure that
 * stopped half way (which every other page redirects here).
 */
export const accountState = cache(async (): Promise<AccountState> => {
  try {
    return { kind: "active", me: await getMe() };
  } catch (error) {
    if (error instanceof AccountErasedError) {
      return { kind: "erased" };
    }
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
 * Redirects to sign-in, the no-merchant screen, the terms gate, or the screen that
 * sets up the authenticator app, as needed.
 */
export const requireActive = cache(async (): Promise<ActiveContext> => {
  const me = await requireSession();
  if (me.memberships.length === 0) {
    redirect("/no-merchant");
  }
  if (!me.terms.accepted) {
    redirect("/terms");
  }
  if ((await authenticatorState()) !== "ready") {
    redirect(AUTHENTICATOR_PATH);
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
