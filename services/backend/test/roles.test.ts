import { describe, expect, test } from "vitest";
import { canChangeRole, hasPermission, ROLES, type Role } from "../src/auth/roles.ts";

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
