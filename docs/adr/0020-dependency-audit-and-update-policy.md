# 0020. How dependencies are audited and updated

- Status: accepted
- Date: 2026-12-02

## Context

Every dependency is an exact version with a lockfile and `npm ci`, chosen by convention at least two weeks after its release, so a hijacked new release has time to be found before it is installed here. The images are scanned by Trivy for critical and high issues with a fix. That left three gaps (threat model C1, F6): a vulnerability in a development dependency or in the lockfile was not seen; a pinned version stayed pinned until someone noticed; and every package's install script ran during installs and image builds.

The first real run of `npm audit` found eight advisories in the tree, one of them critical, in a package that is only a test tool's dependency. A rule that fails on every advisory would have failed on that and on seven moderate ones in the same tool, and been switched off the same day.

## Decision

**A policy in code, not a flag.** `scripts/audit-gate.mjs` runs `npm audit` twice, with and without development dependencies, and fails the build on a high or critical advisory in a production dependency, and on a critical one anywhere. Moderate advisories are shown by `npm audit` and do not fail it. The policy has tests (`scripts/audit-gate.test.mjs`, run by `npm run test:scripts`) and the build runs it as `npm run audit:gate`. An audit that could not run fails the build; it is not a clean one.

**Exceptions are dated and scoped.** `audit-exceptions.json` names an advisory by id with a reason, a scope (`development` or `production`) and the date it expires on, at most ninety days away. An exception for development does not cover the same advisory if it turns up in a production dependency. After the date the build fails again, and so does an exception that no longer matches any advisory, so the list shrinks instead of growing. A report that does not look like npm's own (no `metadata`) fails the build rather than reading as a clean one. The first entry is the critical `cross-spawn` advisory (Windows only, test tooling only, not in any image), whose fixed releases are days old; it expires on 2026-12-12, two weeks after the fix was published.

**Python gets the same check.** `pip-audit`, pinned to a version more than two weeks old, runs on the agents service's requirements, runtime and development.

**Updates are proposed by a bot, on the same rule.** `.github/dependabot.yml` covers npm, pip, the GitHub Actions (which are pinned by hash, with the release in a comment), the Dockerfiles and Terraform, weekly, with a 14-day cooldown so that no release is proposed before it is two weeks old. A security update for a known vulnerability is not held back by the cooldown. Minor and patch updates are grouped; a major version is its own pull request.

**No install scripts.** CI and the image builds run `npm ci --ignore-scripts`. Only four packages in the lockfile have one (`cpu-features`, `fsevents`, `protobufjs`, `ssh2`), all development-only and all optional for what runs here; the typecheck, the unit tests, the 297 integration tests and the production build pass without them.

## Alternative rejected

Making `npm audit` itself the gate (`--audit-level=high`, or `critical`) and ignoring what it does not model. It cannot tell a production dependency from a test tool's, cannot carry a reason or an end date for a known and accepted advisory, and its suggested fix for the test tool was a downgrade across several major versions. The alternative to a script was therefore either a gate that fails permanently or one set so loose that it would not have caught the critical advisory.

Applying the fixed `cross-spawn` now through an `overrides` entry was also rejected. It would break the two-week rule for a package whose three newest releases appeared within nine hours of each other, to fix a Windows-only issue in a test tool. The owner can overrule that and bring the date forward by taking the fix and deleting the exception.

## Consequences

A new high or critical advisory in a dependency that ships stops the build the day it is published, without anyone running anything. A new critical one in a test tool does the same, and the fix is either an update or an exception with a reason and a date.

Dependabot's configuration is read by GitHub, not by anything here, so it has not been run. Its first pull requests will show whether the cooldown and the grouping behave as written. Trivy still scans the images for production dependencies with a fix; the gate adds the lockfile as a whole and the ones without a fix yet.

`--ignore-scripts` means a future dependency that needs its install script (a native build, a downloaded binary) will fail the build visibly, and the fix is to allow that one package on purpose.

Not covered: the Terraform providers' own advisories, the base images beyond what Trivy finds, and the Supabase and Stripe services themselves.
