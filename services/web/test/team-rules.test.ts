import { describe, expect, it } from "vitest";
import { ROLES, type Role } from "../lib/api/types";
import {
  assignableRoles,
  canManageMember,
  canManageTeam,
  SHORT_ID_LENGTH,
  shortId,
} from "../lib/team-rules";

const member = (actorRole: Role, memberRole: Role, isSelf = false, isDemo = false) =>
  canManageMember({ actorRole, memberRole, isSelf, isDemo });

describe("canManageTeam", () => {
  it.each([
    ["owner", true],
    ["admin", true],
    ["developer", false],
    ["analyst", false],
    ["support", false],
  ] as const)("%s is offered controls: %s", (role, expected) => {
    expect(canManageTeam(role, false)).toBe(expected);
  });

  it("nobody is offered any on the demo merchant", () => {
    for (const role of ROLES) {
      expect(canManageTeam(role, true)).toBe(false);
    }
  });
});

describe("canManageMember", () => {
  it("an owner is offered controls over every other member, another owner included", () => {
    for (const target of ROLES) {
      expect(member("owner", target)).toBe(true);
    }
  });

  it("an admin is offered them over every member but an owner, another admin included", () => {
    for (const target of ROLES) {
      expect(member("admin", target)).toBe(target !== "owner");
    }
  });

  it("nobody is offered any over themselves", () => {
    for (const role of ROLES) {
      expect(member(role, role, true)).toBe(false);
    }
  });

  it("nobody is offered any over the demo merchant's members", () => {
    expect(member("owner", "developer", false, true)).toBe(false);
  });

  it("the other roles are offered none", () => {
    for (const actor of ["developer", "analyst", "support"] as const) {
      expect(member(actor, "analyst")).toBe(false);
    }
  });
});

describe("assignableRoles", () => {
  it("an owner may give any role, an admin any but owner", () => {
    expect(assignableRoles("owner", ROLES)).toEqual(ROLES);
    expect(assignableRoles("admin", ROLES)).toEqual(["admin", "developer", "analyst", "support"]);
  });
});

describe("shortId", () => {
  it("is the first characters of the id", () => {
    expect(shortId("3a7c1e90-2222-4a00-8000-000000000002")).toBe("3a7c1e90");
    expect(shortId("3a7c1e90-2222-4a00-8000-000000000002")).toHaveLength(SHORT_ID_LENGTH);
  });
});
