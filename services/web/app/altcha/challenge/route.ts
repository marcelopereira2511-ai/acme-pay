import { createLoginChallenge } from "../../../lib/altcha";

// A new challenge on every call, and never a stored one.
export const dynamic = "force-dynamic";

const HTTP_UNAVAILABLE = 503;

/**
 * The challenge the sign-in page's widget solves. It needs no session: it is what
 * stands in front of one. Signed with a secret only this server holds, so the
 * browser cannot make a cheaper one (ADR 0021).
 */
export async function GET(): Promise<Response> {
  try {
    return Response.json(await createLoginChallenge(), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    // Not configured, or the secret is wrong: the operator sees the error's name, the
    // caller sees nothing about why.
    console.error("altcha challenge failed:", error instanceof Error ? error.name : "?");
    return Response.json({ error: "unavailable" }, { status: HTTP_UNAVAILABLE });
  }
}
