import { z } from "zod";

const NOT_FOUND = 404;
// A legacy Supabase key is a JWT. The new `sb_secret_` keys are not, and belong
// in the apikey header alone: sent as a bearer token they are not a JWT to check.
const JWT_SHAPE = /^eyJ/;

/** The identity provider could not delete the user. Carries the status, never what it said. */
export class IdentityAdminError extends Error {
  override readonly name = "IdentityAdminError";
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

/** What the API may ask the identity provider to do on a person's behalf: delete them. */
export interface IdentityAdmin {
  deleteUser: (userId: string) => Promise<void>;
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
  };
}
