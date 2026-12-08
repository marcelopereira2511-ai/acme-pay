import { hasControlCharacter } from "./control-characters";

/** The most the API takes in a merchant's name. */
export const MAX_MERCHANT_NAME_LENGTH = 200;

export type MerchantName =
  | { readonly ok: true; readonly name: string }
  | { readonly ok: false; readonly message: string };

const NAME_PROBLEM = `Enter a name of 1 to ${MAX_MERCHANT_NAME_LENGTH} characters, with no line breaks.`;

/** The name a person typed, trimmed, or what to tell them is wrong with it. The API checks it again. */
export function parseMerchantName(raw: string | undefined): MerchantName {
  const name = raw?.trim() ?? "";
  if (name === "" || name.length > MAX_MERCHANT_NAME_LENGTH || hasControlCharacter(name)) {
    return { ok: false, message: NAME_PROBLEM };
  }
  return { ok: true, name };
}
