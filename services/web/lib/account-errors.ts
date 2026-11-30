export type ErasureFailure =
  /** The second factor is missing or too old: go and enter a code, then come back. */
  | { readonly kind: "step_up" }
  /** Something to tell the person, in words written here and never taken from the API. */
  | {
      readonly kind: "message";
      readonly message: string;
      /** Whether pressing the button again can help. Asking twice does no harm. */
      readonly retry: boolean;
    };

interface Known {
  readonly message: string;
  readonly retry: boolean;
}

const KNOWN: Readonly<Record<string, Known>> = {
  last_owner: {
    message:
      "You are the only owner of a merchant. Hand the ownership over to another member (see Team) before deleting your account.",
    retry: false,
  },
  identity_deletion_failed: {
    message:
      "Your data was removed, but your sign-in could not be deleted yet. Press the button again to finish.",
    retry: true,
  },
  erasure_unavailable: { message: "Account deletion is not available right now.", retry: false },
  rate_limited: { message: "Too many attempts. Wait a minute and try again.", retry: false },
  preview_unavailable: {
    message: "Account deletion is not available in the preview build.",
    retry: false,
  },
};

// Anything else, including an answer that never came. Erasing twice does no
// harm, so trying again is the safe move.
const UNKNOWN: Known = {
  message: "The request could not be completed. Try again: deleting twice does no harm.",
  retry: true,
};

/**
 * What to do about a refused or failed erasure. Only the status and the error's
 * code are read: the API's own message (which can name merchants) is never
 * shown, so nothing it says, and nothing a proxy in between invents, reaches the page.
 */
export function erasureFailure(status: number, code: string): ErasureFailure {
  if (status === 403 && code === "step_up_required") {
    return { kind: "step_up" };
  }
  // hasOwn: a code such as "constructor" must not find something on the prototype.
  const known = Object.hasOwn(KNOWN, code) ? KNOWN[code] : undefined;
  return { kind: "message", ...(known ?? UNKNOWN) };
}
