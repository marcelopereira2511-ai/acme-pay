import "server-only";

import { verifyLoginProof } from "./altcha";

const PROOF_FAILED = "The security check did not pass. Wait for it to finish, then try again.";

/**
 * Checks the solved proof-of-work challenge that came with a form (ADR 0021), before
 * the action asks the identity provider anything. Returns what to tell the person
 * when it does not pass, or undefined when it does. When the check itself is not set
 * up the operator needs to know, and the person only needs to know it is not their
 * doing: the log gets the kind of failure, never its message.
 */
export async function proofProblem(raw: unknown, unavailable: string): Promise<string | undefined> {
  let proven: boolean;
  try {
    proven = await verifyLoginProof(raw);
  } catch (error) {
    console.error("proof of work is unavailable:", error instanceof Error ? error.name : "?");
    return unavailable;
  }
  return proven ? undefined : PROOF_FAILED;
}
