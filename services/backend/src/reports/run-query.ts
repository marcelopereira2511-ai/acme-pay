import type pg from "pg";

/** Rows a report answer shows; one more is fetched to know there were more. */
export const MAX_REPORT_ROWS = 200;
const STATEMENT_TIMEOUT = "2s";

/**
 * Rows as the database's driver gives them: whole numbers that can exceed what a
 * JavaScript number holds (bigint, as from count or sum) and exact decimals (numeric,
 * as from avg or round) come as strings; float8 as numbers; times as ISO strings.
 */
export interface ReportResult {
  readonly columns: string[];
  readonly rows: unknown[][];
  /** True when the query had more than MAX_REPORT_ROWS rows. */
  readonly truncated: boolean;
}

function plain(value: unknown): unknown {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value === null || ["string", "number", "boolean"].includes(typeof value)) {
    return value;
  }
  // Intervals and the like: their text form.
  return String(value);
}

/**
 * Runs SQL that the guard has passed, inside the caller's merchant transaction, as
 * the reports role: read-only, for two seconds at most, against the report views
 * only, and never more than MAX_REPORT_ROWS rows. The transaction already names the
 * merchant, which is what the views filter by.
 */
export async function runReportQuery(client: pg.PoolClient, sql: string): Promise<ReportResult> {
  await client.query("SET LOCAL transaction_read_only = on");
  await client.query(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`);
  await client.query("SET LOCAL ROLE acme_reports");
  await client.query("SET LOCAL search_path = reports");
  // A day is a UTC day, whatever the server's own setting (casts of timestamptz to date).
  await client.query("SET LOCAL TimeZone = 'UTC'");
  // On lines of its own, so a trailing comment in the query cannot reach the limit.
  const result = await client.query<unknown[]>({
    text: `SELECT * FROM (\n${sql}\n) AS answer LIMIT ${MAX_REPORT_ROWS + 1}`,
    rowMode: "array",
  });
  return {
    columns: result.fields.map((field) => field.name),
    rows: result.rows.slice(0, MAX_REPORT_ROWS).map((row) => row.map(plain)),
    truncated: result.rows.length > MAX_REPORT_ROWS,
  };
}
