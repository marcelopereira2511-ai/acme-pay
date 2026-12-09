import { describe, expect, test } from "vitest";
import { csvCell, toCsv } from "../src/exports/csv.ts";

describe("a CSV cell", () => {
  test.each([
    ["plain text", "Order 42", "Order 42"],
    ["a number", 1050, "1050"],
    ["a negative number stays a number", -300, "-300"],
    ["nothing", null, ""],
    ["undefined", undefined, ""],
    ["an empty string", "", ""],
  ])("%s", (_label, value, expected) => {
    expect(csvCell(value)).toBe(expected);
  });

  test.each([
    ["a comma", "a,b", '"a,b"'],
    ["a quote, which is doubled", 'say "hi"', '"say ""hi"""'],
    ["a line break", "a\nb", '"a\nb"'],
    ["a carriage return", "a\rb", '"a\rb"'],
  ])("quotes text with %s", (_label, value, expected) => {
    expect(csvCell(value)).toBe(expected);
  });

  describe("text a spreadsheet would run as a formula", () => {
    test.each([
      ["an equals sign", '=HYPERLINK("http://evil","x")'],
      ["a plus", "+1+1"],
      ["a minus", "-2+3"],
      ["an at sign", "@SUM(A1)"],
      ["a tab", "\t=1+1"],
      ["a carriage return", "\r=1+1"],
      ["spaces first", "   =1+1"],
      ["a full-width equals sign", `${String.fromCharCode(0xff1d)}1+1`],
      ["a full-width plus", `${String.fromCharCode(0xff0b)}1`],
      ["a full-width minus", `${String.fromCharCode(0xff0d)}1`],
      ["a full-width at sign", `${String.fromCharCode(0xff20)}SUM(A1)`],
    ])("%s is defused with a leading apostrophe", (_label, value) => {
      const cell = csvCell(value);

      // Inside quotes or not, the first character of the cell's text is the apostrophe.
      const text = cell.startsWith('"') ? cell.slice(1) : cell;
      expect(text.startsWith("'")).toBe(true);
    });

    test("a text that only contains such a character is left alone", () => {
      expect(csvCell("a=b")).toBe("a=b");
      expect(csvCell("5 - 3")).toBe("5 - 3");
      expect(csvCell("name@example")).toBe("name@example");
    });

    test("a number is never given an apostrophe", () => {
      expect(csvCell(-1)).toBe("-1");
    });

    test("an apostrophe and a comma together are quoted once", () => {
      expect(csvCell("=A1,B1")).toBe('"\'=A1,B1"');
    });
  });

  test("refuses a number that is not finite, which no ledger holds", () => {
    expect(() => csvCell(Number.NaN)).toThrow();
    expect(() => csvCell(Number.POSITIVE_INFINITY)).toThrow();
  });
});

describe("a CSV file", () => {
  test("starts with a byte order mark, so a spreadsheet reads it as UTF-8, and ends each row with CRLF", () => {
    const file = toCsv(["a", "b"], [[1, "x"]]);

    expect(file).toBe("\uFEFFa,b\r\n1,x\r\n");
  });

  test("is only the header when there are no rows", () => {
    expect(toCsv(["a"], [])).toBe("\uFEFFa\r\n");
  });

  test("applies the cell rules to the header too", () => {
    expect(toCsv(["=x"], [])).toBe("\uFEFF'=x\r\n");
  });

  test("refuses a row whose width is not the header's", () => {
    expect(() => toCsv(["a", "b"], [[1]])).toThrow();
  });
});
