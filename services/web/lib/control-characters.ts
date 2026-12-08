const LAST_CONTROL_CODE = 0x1f;
const DELETE_CODE = 0x7f;

/** Whether the text holds a control character (a NUL, a line break, a tab, DEL): none is part of a name or a search. */
export function hasControlCharacter(text: string): boolean {
  return [...text].some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code <= LAST_CONTROL_CODE || code === DELETE_CODE;
  });
}
