// The dependency audit CI runs (threat model F6, ADR 0020). `npm audit` alone
// either fails on every moderate advisory in a test tool or is ignored, so the
// policy is spelled out here:
//
//   - a high or critical advisory in a production dependency fails the build;
//   - a critical advisory in any dependency, development ones included, fails it;
//   - an advisory may be excepted by id in audit-exceptions.json, with a reason and a
//     date it expires on; an expired exception fails, and so does one that no
//     longer matches anything, so the list cannot grow stale.
//
// Run: node scripts/audit-gate.mjs

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PRODUCTION_BLOCKS = ["high", "critical"];
const ANY_BLOCKS = ["critical"];
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
// An exception is a decision for now, not a way to stop looking.
const LONGEST_EXCEPTION_DAYS = 90;
const SCOPES = ["development", "production"];
const ADVISORY_ID = /GHSA-[0-9a-z-]+$/i;

/** The advisories in an `npm audit --json` report, by id. */
export function advisoriesOf(report) {
  const found = new Map();
  for (const vulnerability of Object.values(report.vulnerabilities ?? {})) {
    for (const via of vulnerability.via ?? []) {
      // A string names another package whose advisory is listed on its own entry.
      if (typeof via === "string") {
        continue;
      }
      const id = ADVISORY_ID.exec(via.url ?? "")?.[0] ?? String(via.source);
      found.set(id, { id, name: via.name, severity: via.severity, title: via.title });
    }
  }
  return found;
}

/** True for a real calendar day written YYYY-MM-DD: "2026-02-31" is not one. */
function isCalendarDay(text) {
  if (typeof text !== "string" || !DATE_PATTERN.test(text)) {
    return false;
  }
  const parsed = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text;
}

/**
 * Throws on an exceptions file that could hide a problem: no reason, no scope, a bad
 * date, or a date further away than ninety days from `today`.
 */
export function checkExceptions(exceptions, today) {
  if (!Array.isArray(exceptions)) {
    throw new Error("audit-exceptions.json must be a list");
  }
  for (const exception of exceptions) {
    const where = `exception ${JSON.stringify(exception.id)}`;
    if (typeof exception.id !== "string" || !ADVISORY_ID.test(exception.id)) {
      throw new Error(`${where}: the id must be a GHSA id`);
    }
    if (typeof exception.reason !== "string" || exception.reason.trim() === "") {
      throw new Error(`${where}: it needs a reason`);
    }
    if (!SCOPES.includes(exception.scope)) {
      throw new Error(`${where}: "scope" must be "development" or "production"`);
    }
    if (!isCalendarDay(exception.expires)) {
      throw new Error(`${where}: "expires" must be a date written YYYY-MM-DD`);
    }
    if (today !== undefined) {
      const days = (Date.parse(exception.expires) - Date.parse(today)) / MS_PER_DAY;
      if (days > LONGEST_EXCEPTION_DAYS) {
        throw new Error(`${where}: it may last at most ${LONGEST_EXCEPTION_DAYS} days`);
      }
    }
  }
}

/** Throws unless a parsed `npm audit --json` looks like npm's report: `{}` is not a clean one. */
export function checkReport(report) {
  if (report === null || typeof report !== "object" || report.metadata === undefined) {
    throw new Error("npm audit answered with something that is not its report");
  }
  return report;
}

/**
 * Decides what the audit means. `all` is the report for every dependency,
 * `production` the one without development dependencies. `today` is YYYY-MM-DD.
 */
export function evaluate({ all, production, exceptions, today }) {
  checkExceptions(exceptions, today);
  const inProduction = new Set(advisoriesOf(production).keys());
  const advisories = advisoriesOf(all);
  const problems = [];
  const excepted = [];

  for (const advisory of advisories.values()) {
    const blocking = inProduction.has(advisory.id) ? PRODUCTION_BLOCKS : ANY_BLOCKS;
    if (!blocking.includes(advisory.severity)) {
      continue;
    }
    const exception = exceptions.find((candidate) => candidate.id === advisory.id);
    const where = inProduction.has(advisory.id) ? "production" : "development";
    if (exception !== undefined && exception.scope !== where) {
      problems.push(
        `exception is for ${exception.scope} but the advisory is in ${where}: ${advisory.id}`,
      );
      continue;
    }
    const label = `${advisory.id} (${advisory.severity}, ${advisory.name}, ${where}): ${advisory.title}`;
    if (exception === undefined) {
      problems.push(`not excepted: ${label}`);
    } else if (exception.expires < today) {
      problems.push(`exception expired on ${exception.expires}: ${label}`);
    } else {
      excepted.push(`${label}; excepted until ${exception.expires}: ${exception.reason}`);
    }
  }

  for (const exception of exceptions) {
    if (!advisories.has(exception.id)) {
      problems.push(`stale exception, remove it: ${exception.id} matches no advisory`);
    }
  }
  return { problems, excepted };
}

function runAudit(extraArguments) {
  // npm exits non-zero when it finds anything, so the report is read from stdout either way.
  // Run through `npm run`, npm names its own script, which node can start directly.
  // Without it (run by hand) a Windows npm is a .cmd file and needs a shell.
  const npmScript = process.env.npm_execpath;
  const [command, leading, shell] =
    npmScript === undefined
      ? ["npm", [], process.platform === "win32"]
      : [process.execPath, [npmScript], false];
  try {
    return execFileSync(command, [...leading, "audit", "--json", ...extraArguments], {
      encoding: "utf8",
      shell,
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    if (typeof error.stdout === "string" && error.stdout.trim() !== "") {
      return error.stdout;
    }
    throw error;
  }
}

function readReport(extraArguments) {
  const report = JSON.parse(runAudit(extraArguments));
  if (report.error !== undefined) {
    throw new Error(`npm audit could not run: ${report.error.summary ?? report.error.code}`);
  }
  return checkReport(report);
}

function main() {
  const exceptionsFile = fileURLToPath(new URL("../audit-exceptions.json", import.meta.url));
  const exceptions = JSON.parse(readFileSync(exceptionsFile, "utf8"));
  const result = evaluate({
    all: readReport([]),
    production: readReport(["--omit=dev"]),
    exceptions,
    today: new Date().toISOString().slice(0, 10),
  });
  for (const line of result.excepted) {
    console.log(`excepted: ${line}`);
  }
  for (const line of result.problems) {
    console.error(`FAIL ${line}`);
  }
  if (result.problems.length > 0) {
    process.exit(1);
  }
  console.log("dependency audit: nothing blocks the build");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    // Failing closed: an audit that could not run is not a clean one.
    console.error(`FAIL the dependency audit did not complete: ${error.message}`);
    process.exit(1);
  }
}
