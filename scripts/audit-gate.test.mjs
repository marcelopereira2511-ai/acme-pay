import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { advisoriesOf, checkExceptions, checkReport, evaluate } from "./audit-gate.mjs";

const TODAY = "2026-12-02";

/** An `npm audit --json` report with one advisory per entry. */
function report(...advisories) {
  const vulnerabilities = {};
  for (const [id, name, severity] of advisories) {
    vulnerabilities[name] = {
      name,
      severity,
      via: [
        {
          source: 1,
          name,
          title: `${name} problem`,
          url: `https://github.com/advisories/${id}`,
          severity,
        },
        "some-other-package",
      ],
    };
  }
  return { vulnerabilities };
}

const NONE = report();

function run({ all, production = NONE, exceptions = [] }) {
  return evaluate({ all, production, exceptions, today: TODAY });
}

describe("what blocks the build", () => {
  test("nothing, when there is nothing", () => {
    assert.deepEqual(run({ all: NONE }), { problems: [], excepted: [] });
  });

  test("a high advisory in a production dependency", () => {
    const found = report(["GHSA-aaaa-bbbb-cccc", "left-pad", "high"]);

    const result = run({ all: found, production: found });

    assert.equal(result.problems.length, 1);
    assert.match(result.problems[0], /GHSA-aaaa-bbbb-cccc.*production/);
  });

  test("a critical advisory in a production dependency", () => {
    const found = report(["GHSA-aaaa-bbbb-cccc", "left-pad", "critical"]);

    assert.equal(run({ all: found, production: found }).problems.length, 1);
  });

  test("a high advisory that is only in a development dependency does not", () => {
    const found = report(["GHSA-aaaa-bbbb-cccc", "a-test-tool", "high"]);

    assert.deepEqual(run({ all: found }).problems, []);
  });

  test("a critical advisory in a development dependency does", () => {
    const found = report(["GHSA-aaaa-bbbb-cccc", "a-test-tool", "critical"]);

    const result = run({ all: found });

    assert.equal(result.problems.length, 1);
    assert.match(result.problems[0], /development/);
  });

  test("a moderate advisory never does, in production or out of it", () => {
    const found = report(["GHSA-aaaa-bbbb-cccc", "left-pad", "moderate"]);

    assert.deepEqual(run({ all: found, production: found }).problems, []);
  });
});

describe("exceptions", () => {
  const found = report(["GHSA-aaaa-bbbb-cccc", "a-test-tool", "critical"]);
  const exception = {
    id: "GHSA-aaaa-bbbb-cccc",
    scope: "development",
    reason: "Windows only; fixed release is a few days old",
    expires: "2026-12-12",
  };

  test("an exception that has not expired lets the advisory through, and is reported", () => {
    const result = run({ all: found, exceptions: [exception] });

    assert.deepEqual(result.problems, []);
    assert.equal(result.excepted.length, 1);
    assert.match(result.excepted[0], /excepted until 2026-12-12/);
  });

  test("an exception stops working on its date", () => {
    const result = run({ all: found, exceptions: [{ ...exception, expires: "2026-12-01" }] });

    assert.equal(result.problems.length, 1);
    assert.match(result.problems[0], /expired on 2026-12-01/);
  });

  test("it still holds on the day it expires", () => {
    const result = run({ all: found, exceptions: [{ ...exception, expires: TODAY }] });

    assert.deepEqual(result.problems, []);
  });

  test("an exception for an advisory that is gone is itself a problem", () => {
    const result = run({ all: NONE, exceptions: [exception] });

    assert.equal(result.problems.length, 1);
    assert.match(result.problems[0], /stale exception/);
  });

  test("an exception for development does not cover the same advisory in production", () => {
    const both = report(["GHSA-aaaa-bbbb-cccc", "a-test-tool", "critical"]);

    const result = run({ all: both, production: both, exceptions: [exception] });

    assert.equal(result.problems.length, 1);
    assert.match(result.problems[0], /is for development but the advisory is in production/);
  });

  test("an exception for one advisory does not cover another", () => {
    const other = report(["GHSA-dddd-eeee-ffff", "a-test-tool", "critical"]);

    const result = run({ all: other, exceptions: [exception] });

    assert.equal(result.problems.length, 2);
  });
});

describe("an exceptions file that could hide something is refused", () => {
  const valid = {
    id: "GHSA-aaaa-bbbb-cccc",
    scope: "development",
    reason: "a reason",
    expires: "2026-12-12",
  };

  test("the valid shape passes", () => {
    assert.doesNotThrow(() => checkExceptions([valid], TODAY));
  });

  test("an exception may not run for longer than ninety days", () => {
    const tooLong = { ...valid, expires: "2027-03-03" };
    assert.throws(() => checkExceptions([tooLong], TODAY), /at most 90/);
    assert.doesNotThrow(() => checkExceptions([{ ...valid, expires: "2027-03-02" }], TODAY));
  });
  const refused = [
    ["no reason", { ...valid, reason: "  " }],
    ["no date", { ...valid, expires: undefined }],
    ["a date in another format", { ...valid, expires: "12/12/2026" }],
    ["a date that does not exist", { ...valid, expires: "2026-13-45" }],
    ["a day the month does not have", { ...valid, expires: "2026-02-31" }],
    ["no scope", { ...valid, scope: undefined }],
    ["a scope that is neither", { ...valid, scope: "everywhere" }],
    ["an id that is not an advisory id", { ...valid, id: "left-pad" }],
  ];
  for (const [name, exception] of refused) {
    test(name, () => {
      assert.throws(() => checkExceptions([exception]));
    });
  }

  test("something that is not a list", () => {
    assert.throws(() => checkExceptions({}));
  });
});

describe("an audit report that is not one", () => {
  test("is refused, so an empty answer is never taken for a clean audit", () => {
    for (const answer of [{}, [], null, "ok", { vulnerabilities: {} }]) {
      assert.throws(() => checkReport(answer), /not its report/);
    }
  });

  test("npm's own report with nothing in it is a clean one", () => {
    const clean = { auditReportVersion: 2, vulnerabilities: {}, metadata: {} };

    assert.equal(checkReport(clean), clean);
  });
});

describe("reading npm's report", () => {
  test("takes the advisory id from its address, once per advisory", () => {
    const found = advisoriesOf(report(["GHSA-aaaa-bbbb-cccc", "left-pad", "high"]));

    assert.deepEqual([...found.keys()], ["GHSA-aaaa-bbbb-cccc"]);
  });

  test("copes with a report that lists no vulnerabilities", () => {
    assert.equal(advisoriesOf({}).size, 0);
  });
});
