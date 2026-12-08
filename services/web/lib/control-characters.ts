// Control characters (a NUL, a line break, DEL, the C1 controls), format characters (zero-width
// ones, the right-to-left override) and the line and paragraph separators: none is part of a
// name or a search, and some hide or spoof what a person reads. Matched by Unicode category.
// The API's rule is the same (backend/src/shared/text.ts): keep them equal.
const NOT_PRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

export function hasControlCharacter(text: string): boolean {
  return NOT_PRINTABLE.test(text);
}
