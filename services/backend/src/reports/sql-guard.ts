import { parse } from "libpg-query";

/**
 * Decides whether SQL a model wrote may run (phase 9, ADR 0025). It is parsed by
 * Postgres's own parser, and then everything in the tree must be on an allow-list:
 * one SELECT, the three report views or the query's own CTEs, a short list of
 * functions and types. Anything the list does not name is refused, so a construct
 * nobody thought of is refused too. This guard runs where the SQL runs, in the API;
 * the agents service only proposes.
 *
 * Behind it, the database runs the query read-only, for two seconds, as a role that
 * can read only those views (migration 0010). The views filter by the merchant the
 * transaction names, a setting a query could change with `set_config`, which is not
 * on the list below: that list is what keeps a query inside its merchant.
 */

export const MAX_SQL_CHARS = 4000;
export const REPORT_VIEWS = ["payments", "refunds", "payment_events"] as const;
// Each table a query reads multiplies its rows: four is enough for a report and keeps a
// cross join from being the cost of the query.
export const MAX_TABLES = 4;
const REPORT_SCHEMA = "reports";

// Every node type a permitted query may contain.
const ALLOWED_NODES = new Set([
  "SelectStmt",
  "ResTarget",
  "ColumnRef",
  "String",
  "A_Star",
  "A_Const",
  "Integer",
  "Float",
  "Boolean",
  "RangeVar",
  "Alias",
  "A_Expr",
  "BoolExpr",
  "NullTest",
  "BooleanTest",
  "FuncCall",
  "SortBy",
  "WithClause",
  "CommonTableExpr",
  "JoinExpr",
  "RangeSubselect",
  "SubLink",
  "CaseExpr",
  "CaseWhen",
  "CoalesceExpr",
  "MinMaxExpr",
  "TypeCast",
  "TypeName",
  "WindowDef",
  "SQLValueFunction",
  "List",
]);

const ALLOWED_FUNCTIONS = new Set([
  "count",
  "sum",
  "avg",
  "min",
  "max",
  "coalesce",
  "nullif",
  "round",
  "abs",
  "floor",
  "ceil",
  "greatest",
  "least",
  "date_trunc",
  "date_part",
  "extract",
  "lower",
  "upper",
  "length",
  "to_char",
  "now",
  "row_number",
  "rank",
  "dense_rank",
  "percentile_cont",
]);

const ALLOWED_TYPES = new Set([
  "int2",
  "int4",
  "int8",
  "integer",
  "bigint",
  "numeric",
  "float8",
  "text",
  "varchar",
  "bool",
  "boolean",
  "date",
  "timestamp",
  "timestamptz",
  "interval",
]);

// The SQL keywords for the time, which tell nothing about the deployment (unlike
// current_user or current_catalog).
const ALLOWED_VALUE_FUNCTIONS = new Set([
  "SVFOP_CURRENT_DATE",
  "SVFOP_CURRENT_TIME",
  "SVFOP_CURRENT_TIME_N",
  "SVFOP_CURRENT_TIMESTAMP",
  "SVFOP_CURRENT_TIMESTAMP_N",
  "SVFOP_LOCALTIME",
  "SVFOP_LOCALTIME_N",
  "SVFOP_LOCALTIMESTAMP",
  "SVFOP_LOCALTIMESTAMP_N",
]);

const ALLOWED_OPERATORS = new Set([
  "=",
  "<>",
  "!=",
  "<",
  ">",
  "<=",
  ">=",
  "+",
  "-",
  "*",
  "/",
  "%",
  "||",
  "~~",
  "~~*",
  "!~~",
  "!~~*",
  // BETWEEN is an A_Expr whose name is the keyword itself.
  "between",
  "not between",
  "between symmetric",
  "not between symmetric",
]);

export type GuardResult = { ok: true; sql: string } | { ok: false; reason: string };

type Node = Record<string, unknown>;

function isNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The words of a qualified name (`pg_catalog.count` is ["pg_catalog", "count"]). */
function names(list: unknown): string[] {
  if (!Array.isArray(list)) {
    return [];
  }
  return list.flatMap((item) =>
    isNode(item) && isNode(item.String) && typeof item.String.sval === "string"
      ? [item.String.sval.toLowerCase()]
      : [],
  );
}

/** A name is allowed alone or under pg_catalog, never under any other schema. */
function unqualified(words: string[]): string | undefined {
  if (words.length === 1) {
    return words[0];
  }
  if (words.length === 2 && words[0] === "pg_catalog") {
    return words[1];
  }
  return undefined;
}

class Refused extends Error {}

function checkOperators(list: unknown): void {
  for (const operator of names(list)) {
    if (!ALLOWED_OPERATORS.has(operator)) {
      throw new Refused(`the operator ${operator} is not allowed`);
    }
  }
}

function collectCteNames(node: unknown, into: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) {
      collectCteNames(item, into);
    }
    return;
  }
  if (!isNode(node)) {
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === "CommonTableExpr" && isNode(value) && typeof value.ctename === "string") {
      const name = value.ctename.toLowerCase();
      // Out of the CTE's scope an unqualified name falls through to pg_catalog, where
      // everything reachable without a schema starts with pg_: such names are refused.
      if (name.startsWith("pg_")) {
        throw new Refused("a CTE name may not start with pg_");
      }
      into.add(name);
    }
    collectCteNames(value, into);
  }
}

function check(node: unknown, ctes: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) {
      check(item, ctes);
    }
    return;
  }
  if (!isNode(node)) {
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    // Node types are capitalised; their fields are not.
    const isNodeType = /^[A-Z]/.test(key);
    if (isNodeType && !ALLOWED_NODES.has(key)) {
      throw new Refused(`${key} is not allowed`);
    }
    if (key === "intoClause" || key === "lockingClause") {
      throw new Refused("a query may only read");
    }
    if (key === "RangeVar" && isNode(value)) {
      checkTable(value, ctes);
    }
    if (key === "FuncCall" && isNode(value)) {
      const name = unqualified(names(value.funcname));
      if (name === undefined || !ALLOWED_FUNCTIONS.has(name)) {
        throw new Refused(`the function ${names(value.funcname).join(".")} is not allowed`);
      }
    }
    // A type sits in a cast's `typeName` field, not wrapped as a node.
    if ((key === "TypeName" || key === "typeName") && isNode(value)) {
      const name = unqualified(names(value.names));
      if (name === undefined || !ALLOWED_TYPES.has(name)) {
        throw new Refused(`the type ${names(value.names).join(".")} is not allowed`);
      }
    }
    // Operators are named in three places: an expression, `x op ANY (subquery)`, and
    // ORDER BY ... USING op. All three meet the same list.
    if (key === "A_Expr" && isNode(value)) {
      checkOperators(value.name);
    }
    if (key === "SubLink" && isNode(value)) {
      checkOperators(value.operName);
    }
    if (key === "SortBy" && isNode(value)) {
      checkOperators(value.useOp);
    }
    if (key === "SQLValueFunction" && isNode(value)) {
      if (typeof value.op !== "string" || !ALLOWED_VALUE_FUNCTIONS.has(value.op)) {
        throw new Refused("only the time may be asked of the database");
      }
    }
    // A recursive CTE can double a value on every step until the timeout: refused.
    if ((key === "WithClause" || key === "withClause") && isNode(value) && value.recursive) {
      throw new Refused("a recursive query is not allowed");
    }
    check(value, ctes);
  }
}

function countTables(node: unknown): number {
  if (Array.isArray(node)) {
    return node.reduce((sum: number, item) => sum + countTables(item), 0);
  }
  if (!isNode(node)) {
    return 0;
  }
  return Object.entries(node).reduce(
    (sum, [key, value]) => sum + (key === "RangeVar" ? 1 : 0) + countTables(value),
    0,
  );
}

function checkTable(table: Node, ctes: Set<string>): void {
  const schema = typeof table.schemaname === "string" ? table.schemaname.toLowerCase() : undefined;
  const name = typeof table.relname === "string" ? table.relname.toLowerCase() : "";
  if (table.catalogname !== undefined) {
    throw new Refused("a database name is not allowed");
  }
  const isView = (REPORT_VIEWS as readonly string[]).includes(name);
  if (schema === REPORT_SCHEMA && isView) {
    return;
  }
  if (schema === undefined && (isView || ctes.has(name))) {
    return;
  }
  throw new Refused(`${schema === undefined ? "" : `${schema}.`}${name} is not a report view`);
}

export async function guardSql(input: string): Promise<GuardResult> {
  const sql = input.trim().replace(/;\s*$/, "");
  if (sql === "" || sql.length > MAX_SQL_CHARS) {
    return { ok: false, reason: `a query is 1 to ${MAX_SQL_CHARS} characters` };
  }
  let tree: { stmts?: Array<{ stmt?: unknown }> };
  try {
    tree = (await parse(sql)) as typeof tree;
  } catch {
    return { ok: false, reason: "the query does not parse" };
  }
  const statements = tree.stmts ?? [];
  const only = statements[0]?.stmt;
  if (statements.length !== 1 || !isNode(only) || !isNode(only.SelectStmt)) {
    return { ok: false, reason: "only one SELECT is allowed" };
  }
  const ctes = new Set<string>();
  try {
    collectCteNames(only, ctes);
    check(only, ctes);
    if (countTables(only) > MAX_TABLES) {
      throw new Refused(`a query may read at most ${MAX_TABLES} tables`);
    }
  } catch (error) {
    if (error instanceof Refused) {
      return { ok: false, reason: error.message };
    }
    throw error;
  }
  return { ok: true, sql };
}
