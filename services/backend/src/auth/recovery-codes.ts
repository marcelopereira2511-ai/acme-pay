import { createHash, randomInt } from "node:crypto";

/** How many a person gets at once. Enough to lose a few; few enough to keep on one sheet. */
export const RECOVERY_CODE_COUNT = 10;

// Letters and digits that cannot be taken for each other when copied by hand: no I, O, 0 or 1.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const GROUPS = 4;
const GROUP_LENGTH = 4;
const CODE_LENGTH = GROUPS * GROUP_LENGTH;
const HASH_DOMAIN = "acme-pay:recovery-code:v1";

const NORMAL_SHAPE = new RegExp(`^[${ALPHABET}]{${CODE_LENGTH}}$`);
// What a person may put between or around the groups. A line break is not one of them.
const IGNORED = /[ \t-]/g;

function randomCode(): string {
  let code = "";
  for (let index = 0; index < CODE_LENGTH; index += 1) {
    // randomInt is unbiased: a plain modulo of random bytes would favour the first letters.
    code += ALPHABET[randomInt(ALPHABET.length)];
  }
  return code;
}

function display(normal: string): string {
  const groups: string[] = [];
  for (let start = 0; start < normal.length; start += GROUP_LENGTH) {
    groups.push(normal.slice(start, start + GROUP_LENGTH));
  }
  return groups.join("-");
}

/**
 * A new set, in the form shown to the person (XXXX-XXXX-XXXX-XXXX). Each code is 80 bits of
 * randomness, so a hash of it with no secret and no slow function still cannot be searched for:
 * the keys of the identity provider are not needed to keep what the database holds safe.
 */
export function generateRecoveryCodes(): string[] {
  const codes = new Set<string>();
  while (codes.size < RECOVERY_CODE_COUNT) {
    codes.add(display(randomCode()));
  }
  return [...codes];
}

/**
 * The code as it is compared: upper case, without the separators a person may type or leave out.
 * Anything that is not exactly a code of the alphabet gives `undefined`, and is never looked up.
 */
export function normalizeRecoveryCode(typed: string): string | undefined {
  const normal = typed.replace(IGNORED, "").toUpperCase();
  return NORMAL_SHAPE.test(normal) ? normal : undefined;
}

/**
 * What is kept of a code. The person's id is part of it, so the same code cannot be looked for
 * across accounts, and the lookup of a code is always one person's.
 */
export function hashRecoveryCode(userId: string, normalCode: string): string {
  return createHash("sha256").update(`${HASH_DOMAIN}:${userId}:${normalCode}`).digest("hex");
}
