import type { Role } from "./api/types";

/** How much of a member's id the page shows: the first characters, as for a payment. */
export const SHORT_ID_LENGTH = 8;

export function shortId(userId: string): string {
  return userId.slice(0, SHORT_ID_LENGTH);
}

/** Whether the person is offered the team page: the roles that hold `team:read` in the API. */
export function canReadTeam(role: Role): boolean {
  return role === "owner" || role === "admin";
}

/**
 * Whether the person looking at the team page is offered any way to change it: only the
 * owners and admins of a merchant that is not the demo, whose team is read-only. The API
 * and the database make the same decisions again; this only keeps the page from offering
 * what they would refuse.
 */
export function canManageTeam(actorRole: Role, isDemo: boolean): boolean {
  return !isDemo && (actorRole === "owner" || actorRole === "admin");
}

export interface MemberToManage {
  readonly actorRole: Role;
  readonly memberRole: Role;
  readonly isSelf: boolean;
  readonly isDemo: boolean;
}

/** Whether the page offers to change or remove this member: never oneself, and only an owner touches an owner. */
export function canManageMember({
  actorRole,
  memberRole,
  isSelf,
  isDemo,
}: MemberToManage): boolean {
  if (isSelf || !canManageTeam(actorRole, isDemo)) {
    return false;
  }
  return memberRole !== "owner" || actorRole === "owner";
}

/** The roles the person looking can give: only an owner can make an owner. */
export function assignableRoles(actorRole: Role, all: readonly Role[]): readonly Role[] {
  return actorRole === "owner" ? all : all.filter((role) => role !== "owner");
}
