import "server-only";

import { getExport, UnauthorizedError } from "./api/client";

export type DownloadOutcome =
  | { readonly kind: "file"; readonly filename: string; readonly body: string }
  /** The second factor is missing or too old: enter a code, then come back. */
  | { readonly kind: "step_up" }
  | { readonly kind: "login" }
  | { readonly kind: "error"; readonly message: string };

const JSON_INDENT = 2;
const DAY_LENGTH = 10;

/**
 * The person's data as a file to save: what the API sent, as it sent it, in a
 * form that is readable when opened in an editor. The file name carries the day
 * and nothing about the person.
 */
export async function downloadMyData(now: Date = new Date()): Promise<DownloadOutcome> {
  let result: Awaited<ReturnType<typeof getExport>>;
  try {
    result = await getExport();
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return { kind: "login" };
    }
    throw error;
  }
  if (result.ok) {
    return {
      kind: "file",
      filename: `acme-pay-my-data-${now.toISOString().slice(0, DAY_LENGTH)}.json`,
      body: `${JSON.stringify(result.data, null, JSON_INDENT)}\n`,
    };
  }
  if (result.status === 403 && result.code === "step_up_required") {
    return { kind: "step_up" };
  }
  return { kind: "error", message: "Your data could not be exported right now. Try again." };
}
