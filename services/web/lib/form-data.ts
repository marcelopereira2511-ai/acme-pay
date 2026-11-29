/** A text field of a submitted form, or undefined if it is missing or is a file. */
export function formField(data: FormData, name: string): string | undefined {
  const value = data.get(name);
  return typeof value === "string" ? value : undefined;
}
