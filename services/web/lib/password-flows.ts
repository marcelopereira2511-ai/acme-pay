/**
 * The two ways a person ends up setting a new password, and where each one sends them
 * when something is missing and when it works. Kept apart from the server actions (a
 * "use server" file may export nothing but functions) so the two pages and the actions
 * read the same table.
 */
export interface PasswordFlow {
  /** The page it was asked from: a code is entered, and the person comes back here. */
  readonly page: string;
  /** Where a person with no valid session goes. */
  readonly noSession: string;
  /** Where it ends, given whether every other session of the person could be ended. */
  readonly done: (otherSessionsEnded: boolean) => string;
  /**
   * Whether an account with no authenticator app is also asked for a code (and so sent to
   * set one up). Not for the e-mailed link, whose proof is the mailbox; yes for the
   * account page, which a session that only has a password could otherwise use to change
   * it without anything but the cookie.
   */
  readonly codeWithoutAuthenticator: boolean;
}

/** Arriving through the link in the e-mail. */
export const RESET_FLOW: PasswordFlow = {
  page: "/reset-password",
  noSession: "/forgot-password?link=invalid",
  done: () => "/payments",
  codeWithoutAuthenticator: false,
};

/**
 * Arriving through the link in an invitation e-mail: the account was made for the address a
 * moment ago and has no password yet. As for the recovery link, the proof is the mailbox and
 * there is no authenticator to ask a code of. It ends on the page of the person's invitations.
 */
export const INVITE_FLOW: PasswordFlow = {
  page: "/welcome",
  noSession: "/forgot-password?link=invalid",
  done: () => "/invitations",
  codeWithoutAuthenticator: false,
};

/** Changing the password of the signed-in person, from the account page. */
export const CHANGE_FLOW: PasswordFlow = {
  page: "/account/password",
  noSession: "/login",
  done: (otherSessionsEnded) =>
    otherSessionsEnded ? "/account?password=changed" : "/account?password=changed_sessions_open",
  codeWithoutAuthenticator: true,
};
