export type CsvValue = string | number | null | undefined;

// What a spreadsheet takes for the start of a formula (OWASP's list). A cell that starts with one
// runs as code when somebody opens the file: =HYPERLINK, a data-leaking call, a command in an older
// reader. The first character that is not a space decides, since a reader skips the spaces.
const FORMULA_START = /^\s*[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\r\n]/;
const BYTE_ORDER_MARK = "\uFEFF";
const ROW_END = "\r\n";

/**
 * One cell, as RFC 4180 writes it, with text that could run as a formula defused by a leading
 * apostrophe (which the spreadsheet shows as nothing). A number is a number: a negative amount
 * stays "-300", and one that is not finite is a defect, not something to write.
 */
export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("a number that is not finite cannot be written to a CSV file");
    }
    return String(value);
  }
  const text = FORMULA_START.test(value) ? `'${value}` : value;
  return NEEDS_QUOTES.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * A whole file: a byte order mark (so a spreadsheet reads it as UTF-8 and not as the local code
 * page), the header, and each row ending in CRLF. A row of another width than the header's is a
 * defect that would shift every column after it, so it is refused.
 */
export function toCsv(
  header: readonly string[],
  rows: readonly (readonly CsvValue[])[],
): string {
  const lines = [header, ...rows].map((cells, index) => {
    if (cells.length !== header.length) {
      throw new Error(`row ${index} has ${cells.length} cells, the header has ${header.length}`);
    }
    return cells.map(csvCell).join(",");
  });
  return `${BYTE_ORDER_MARK}${lines.map((line) => line + ROW_END).join("")}`;
}
