import { describe, expect, test } from "vitest";
import {
  canChangeRole,
  canInviteRole,
  canRemoveMember,
  hasPermission,
  ROLES,
  type Role,
} from "../src/auth/roles.ts";

describe("permissions", () => {
  test.each(ROLES)("%s may read the merchant", (role) => {
    expect(hasPermission(role, "merchant:read")).toBe(true);
  });

  test.each([
    ["owner", true],
    ["admin", true],
    ["developer", false],
    ["analyst", false],
    ["support", false],
  ] as const)("%s managing the team is %s", (role, expected) => {
    expect(hasPermission(role, "team:manage")).toBe(expected);
    expect(hasPermission(role, "team:read")).toBe(expected);
  });
});

describe("reading the audit log", () => {
  test.each([
    ["owner", true],
    ["admin", true],
    ["developer", false],
    ["analyst", false],
    ["support", false],
  ] as const)("%s reading the audit log is %s", (role, expected) => {
    expect(hasPermission(role, "audit:read")).toBe(expected);
  });
});

describe("inviting", () => {
  test.each([
    ["owner", "owner", true],
    ["owner", "support", true],
    ["admin", "admin", true],
    ["admin", "support", true],
    ["admin", "owner", false],
    ["developer", "support", false],
    ["analyst", "analyst", false],
    ["support", "support", false],
  ] as const)("a %s inviting as %s is %s", (actorRole, role, expected) => {
    expect(canInviteRole(actorRole, role)).toBe(expected);
  });
});

describe("role changes", () => {
  const change = (actorRole: Role, currentRole: Role, newRole: Role, isSelf = false) =>
    canChangeRole({ actorRole, currentRole, newRole, isSelf });

  test("an admin may move a developer to analyst", () => {
    expect(change("admin", "developer", "analyst")).toBe(true);
  });

  test("an admin may not promote anyone to owner", () => {
    expect(change("admin", "developer", "owner")).toBe(false);
  });

  test("an admin may not demote an owner", () => {
    expect(change("admin", "owner", "admin")).toBe(false);
  });

  test("an owner may promote an admin to owner", () => {
    expect(change("owner", "admin", "owner")).toBe(true);
  });

  test("an owner may demote another owner", () => {
    expect(change("owner", "owner", "admin")).toBe(true);
  });

  test("nobody may change their own role, so the last owner cannot remove themselves", () => {
    expect(change("owner", "owner", "admin", true)).toBe(false);
    expect(change("admin", "admin", "developer", true)).toBe(false);
  });
});

describe("removing a member", () => {
  const remove = (actorRole: Role, targetRole: Role, isSelf = false) =>
    canRemoveMember({ actorRole, targetRole, isSelf });

  test("an admin may remove a developer, an analyst, a support member and another admin", () => {
    for (const target of ["developer", "analyst", "support", "admin"] as const) {
      expect(remove("admin", target)).toBe(true);
    }
  });

  test("an admin may not remove an owner", () => {
    expect(remove("admin", "owner")).toBe(false);
  });

  test("an owner may remove anyone else, another owner included", () => {
    for (const target of ROLES) {
      expect(remove("owner", target)).toBe(true);
    }
  });

  test("nobody removes themselves this way, so the last owner cannot be taken out by their own request", () => {
    for (const role of ROLES) {
      expect(remove(role, role, true)).toBe(false);
    }
  });
});
