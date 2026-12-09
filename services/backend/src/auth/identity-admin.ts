import { z } from "zod";

const NOT_FOUND = 404;
const UNPROCESSABLE = 422;
// A user record is well under this; anything near it is not what was asked for.
const MAX_ANSWER_LENGTH = 65_536;
// A legacy Supabase key is a JWT. The new `sb_secret_` keys are not, and belong
// in the apikey header alone: sent as a bearer token they are not a JWT to check.
const JWT_SHAPE = /^eyJ/;

/** The identity provider could not delete the user. Carries the status, never what it said. */
export class IdentityAdminError extends Error {
  override readonly name: string = "IdentityAdminError";
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

/** The address already has an account at the identity provider, so it cannot be invited. */
export class AlreadyRegisteredError extends IdentityAdminError {
  override readonly name = "AlreadyRegisteredError";

  constructor() {
    super("the address already has an account", UNPROCESSABLE);
  }
}

/** What the API may ask the identity provider to do: delete a person, invite one, or clear their factors. */
export interface IdentityAdmin {
  deleteUser: (userId: string) => Promise<void>;
  /**
   * Makes an account for the address and has the provider send its own invitation, which lands
   * on `redirectTo`. Gives back the new account's id and never the address: the address is
   * not kept anywhere here.
   */
  inviteUser: (email: string, redirectTo: string) => Promise<{ userId: string }>;
  /**
   * Removes every second factor of the account, so the person can set one up again (ADR 0036).
   * Gives back how many it removed. A factor that is already gone counts as removed.
   */
  removeAuthenticators: (userId: string) => Promise<number>;
}

export interface IdentityAdminOptions {
  /** The issuer address, such as https://<ref>.supabase.co/auth/v1. The admin API lives under it. */
  readonly issuer: string;
  /** Secret key of the project. Sent only to the issuer's own address. */
  readonly secretKey: string;
  readonly timeoutMs: number;
  /** Tests pass their own. */
  readonly fetch?: typeof fetch;
}

const userIdSchema = z.uuid();

/**
 * Whether a 404 says the user is not there, and not that the address is wrong.
 * A wrong path or a proxy in front answers 404 too, and treating that as "already
 * deleted" would tell the person their account is gone while their login lives.
 * Supabase says `user_not_found`, with the message "User not found".
 */
function saysUserNotFound(text: string): boolean {
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body !== "object" || body === null) {
      return false;
    }
    const { error_code: code, msg } = body as { error_code?: unknown; msg?: unknown };
    return code === "user_not_found" || (typeof msg === "string" && /user not found/i.test(msg));
  } catch {
    return false;
  }
}

/**
 * Deletes a user at Supabase Auth (DELETE /admin/users/{id}). The key never
 * appears in an error or a log: a failure carries the status and a fixed
 * sentence, because the provider's own answer may echo what was sent. A user
 * that is already gone counts as deleted, so an erasure that stopped half way
 * can be asked again. Redirects are refused, so the key cannot be sent on to
 * another host, and the id is checked first so it cannot change the path.
 */
export function createIdentityAdmin(options: IdentityAdminOptions): IdentityAdmin {
  const base = options.issuer.replace(/\/+$/, "");
  const send = options.fetch ?? fetch;
  const credentials = JWT_SHAPE.test(options.secretKey)
    ? { apikey: options.secretKey, authorization: `Bearer ${options.secretKey}` }
    : { apikey: options.secretKey };
  return {
    deleteUser: async (userId) => {
      if (!userIdSchema.safeParse(userId).success) {
        throw new IdentityAdminError("not a user id");
      }
      let status: number;
      let text = "";
      try {
        const response = await send(`${base}/admin/users/${userId}`, {
          method: "DELETE",
          headers: { ...credentials, "content-type": "application/json" },
          // A real deletion: a soft one would keep the e-mail address.
          body: JSON.stringify({ should_soft_delete: false }),
          redirect: "error",
          signal: AbortSignal.timeout(options.timeoutMs),
        });
        status = response.status;
        // Read only to tell a missing user from a wrong address; the timeout
        // covers the body too.
        text = status === NOT_FOUND ? await response.text() : "";
        await response.body?.cancel().catch(() => undefined);
      } catch {
        throw new IdentityAdminError("the identity provider could not be reached");
      }
      if (status >= 200 && status < 300) {
        return;
      }
      if (status === NOT_FOUND && saysUserNotFound(text)) {
        return;
      }
      throw new IdentityAdminError(
        `the identity provider refused the deletion (${status})`,
        status,
      );
    },
    inviteUser: async (email, redirectTo) => {
      let status: number;
      let text = "";
      try {
        const response = await send(
          `${base}/invite?${new URLSearchParams({ redirect_to: redirectTo })}`,
          {
            method: "POST",
            headers: { ...credentials, "content-type": "application/json" },
            body: JSON.stringify({ email }),
            redirect: "error",
            signal: AbortSignal.timeout(options.timeoutMs),
          },
        );
        status = response.status;
        text = await response.text();
        if (text.length > MAX_ANSWER_LENGTH) {
          throw new Error("too long");
        }
      } catch {
        throw new IdentityAdminError("the identity provider could not be reached");
      }
      if (status === UNPROCESSABLE && saysAlreadyRegistered(text)) {
        throw new AlreadyRegisteredError();
      }
      if (status < 200 || status >= 300) {
        throw new IdentityAdminError(
          `the identity provider refused the invitation (${status})`,
          status,
        );
      }
      const userId = invitedUserId(text);
      if (userId === undefined) {
        throw new IdentityAdminError("the identity provider's answer was not a user", status);
      }
      return { userId };
    },
    removeAuthenticators: async (userId) => {
      if (!userIdSchema.safeParse(userId).success) {
        throw new IdentityAdminError("not a user id");
      }
      const factorsPath = `${base}/admin/users/${userId}/factors`;
      const listFactors = async (): Promise<string[]> => {
        const listed = await adminCall(send, factorsPath, "GET", credentials, options.timeoutMs);
        if (listed.status < 200 || listed.status >= 300) {
          throw new IdentityAdminError(
            `the identity provider refused to list the factors (${listed.status})`,
            listed.status,
          );
        }
        return factorIds(listed.text);
      };

      const ids = await listFactors();
      for (const id of ids) {
        const removed = await adminCall(
          send,
          `${factorsPath}/${id}`,
          "DELETE",
          credentials,
          options.timeoutMs,
        );
        // A 404 is "already gone" only when the provider says it is the factor that is missing:
        // a wrong path or a proxy answers 404 too, and calling that a success would tell the
        // person their authenticator is gone while it is not (as for a deleted user above).
        const gone = removed.status === NOT_FOUND && saysFactorNotFound(removed.text);
        if (!gone && (removed.status < 200 || removed.status >= 300)) {
          throw new IdentityAdminError(
            `the identity provider refused to remove a factor (${removed.status})`,
            removed.status,
          );
        }
      }
      // The calls were never made against the real provider, so what they did is read back:
      // success is an account with no factor left, not a run of answers that look like success.
      if (ids.length > 0 && (await listFactors()).length > 0) {
        throw new IdentityAdminError("a factor was still there after it was removed");
      }
      return ids.length;
    },
  };
}

/** The provider says the factor is missing with `mfa_factor_not_found`, or in words. */
function saysFactorNotFound(text: string): boolean {
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body !== "object" || body === null) {
      return false;
    }
    const { error_code: code, msg } = body as { error_code?: unknown; msg?: unknown };
    return (
      code === "mfa_factor_not_found" || (typeof msg === "string" && /factor.*not found/i.test(msg))
    );
  } catch {
    return false;
  }
}

type Credentials = Record<string, string>;

/**
 * One call to the admin API, with its answer read whole but bounded. Redirects are refused (the
 * key must not be sent on to another host) and every failure to get an answer is the same fixed
 * sentence: what the provider said, or what went wrong on the way, may echo what was sent.
 */
async function adminCall(
  send: typeof fetch,
  url: string,
  method: "GET" | "DELETE",
  credentials: Credentials,
  timeoutMs: number,
): Promise<{ status: number; text: string }> {
  try {
    const response = await send(url, {
      method,
      headers: { ...credentials, "content-type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    if (text.length > MAX_ANSWER_LENGTH) {
      throw new Error("too long");
    }
    return { status: response.status, text };
  } catch {
    throw new IdentityAdminError("the identity provider could not be reached");
  }
}

/** The ids of the factors in the provider's list, each checked to be a uuid before it is a path. */
function factorIds(text: string): string[] {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new IdentityAdminError("the identity provider's answer was not a list");
  }
  if (!Array.isArray(body)) {
    throw new IdentityAdminError("the identity provider's answer was not a list");
  }
  return body.map((factor: unknown) => {
    const id =
      typeof factor === "object" && factor !== null ? Reflect.get(factor, "id") : undefined;
    const parsed = userIdSchema.safeParse(id);
    if (!parsed.success) {
      throw new IdentityAdminError("the identity provider's answer had a factor with no id");
    }
    return parsed.data;
  });
}

/** The provider says so with `email_exists`, or in words (older versions): never by status alone. */
function saysAlreadyRegistered(text: string): boolean {
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body !== "object" || body === null) {
      return false;
    }
    const { error_code: code, msg } = body as { error_code?: unknown; msg?: unknown };
    return (
      code === "email_exists" ||
      (typeof msg === "string" && /already (been )?registered/i.test(msg))
    );
  } catch {
    return false;
  }
}

function invitedUserId(text: string): string | undefined {
  try {
    const body: unknown = JSON.parse(text);
    const id = typeof body === "object" && body !== null ? Reflect.get(body, "id") : undefined;
    const parsed = userIdSchema.safeParse(id);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
