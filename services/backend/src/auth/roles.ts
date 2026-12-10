export const ROLES = ["owner", "admin", "developer", "analyst", "support"] as const;

export type Role = (typeof ROLES)[number];

export type Permission =
  | "merchant:read"
  | "team:read"
  | "team:manage"
  | "payments:read"
  | "payments:write"
  | "refunds:write"
  | "webhooks:read"
  | "webhooks:retry"
  | "audit:read"
  | "exports:read"
  | "reviews:read"
  | "reviews:acknowledge"
  | "webhook_endpoints:manage"
  | "notifications:read"
  | "balance:read"
  | "payouts:read"
  | "payouts:create"
  | "disputes:read";

const PERMISSIONS: Readonly<Record<Permission, readonly Role[]>> = {
  // Sending money back is a narrower right than taking a payment.
  "refunds:write": ["owner", "admin"],
  "merchant:read": ROLES,
  "team:read": ["owner", "admin"],
  "team:manage": ["owner", "admin"],
  "payments:read": ROLES,
  "payments:write": ["owner", "admin", "developer"],
  // Reading the inbox is a diagnostic view, open to every role.
  "webhooks:read": ROLES,
  // Sending a failed event back makes the worker act on it again, and that can book a payment
  // (as far as the provider confirms it): as narrow as refunds, not as wide as reading.
  "webhooks:retry": ["owner", "admin"],
  // Who did what to whom is for the people who run the merchant.
  "audit:read": ["owner", "admin"],
  // A file of the merchant's money, in bulk: for the people who keep its books, not for every role.
  "exports:read": ["owner", "admin", "analyst"],
  // A payment that failed here and was paid at the provider is a question about money: those who keep
  // the books may read it, and those who answer for the merchant decide it.
  "reviews:read": ["owner", "admin", "analyst"],
  "reviews:acknowledge": ["owner", "admin"],
  // Where a merchant's payment events are sent, and with what secret, is as consequential as who may
  // refund: it is the owners and admins' to read, change and test.
  "webhook_endpoints:manage": ["owner", "admin"],
  // What a person is told of is told to them, whatever their role: who is told is decided when it is made.
  "notifications:read": ROLES,
  // What the merchant is owed, and what has been paid out of it: for those who keep the books.
  "balance:read": ["owner", "admin", "analyst"],
  "payouts:read": ["owner", "admin", "analyst"],
  // Paying out is sending money away, as narrow as refunding.
  "payouts:create": ["owner", "admin"],
  // A customer's dispute is a customer matter as well as a money one: support sees it too.
  "disputes:read": ["owner", "admin", "analyst", "support"],
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return PERMISSIONS[permission].includes(role);
}

export interface RoleChange {
  readonly actorRole: Role;
  readonly isSelf: boolean;
  readonly currentRole: Role;
  readonly newRole: Role;
}

/**
 * Who may give which role to whom, beyond holding `team:manage`:
 * nobody changes their own role, and only an owner may touch an owner or
 * create one. Together these guarantee a merchant never loses its last owner,
 * provided the roles passed in were read under a row lock (see routes/team.ts):
 * two owners demoting each other concurrently would otherwise both pass.
 */
export function canChangeRole(change: RoleChange): boolean {
  if (change.isSelf) {
    return false;
  }
  const involvesOwner = change.currentRole === "owner" || change.newRole === "owner";
  return involvesOwner ? change.actorRole === "owner" : true;
}

/**
 * Who may invite as which role, beyond holding `team:manage`: only an owner makes an owner,
 * as with a change of role. The database says the same in the invitation's insert policy.
 */
export function canInviteRole(actorRole: Role, role: Role): boolean {
  return hasPermission(actorRole, "team:manage") && (role !== "owner" || actorRole === "owner");
}

export interface MemberRemoval {
  readonly actorRole: Role;
  readonly isSelf: boolean;
  readonly targetRole: Role;
}

/**
 * Who may remove whom, beyond holding `team:manage`: nobody removes themselves
 * (so a request of one's own can never take the last owner out), and only an
 * owner removes an owner. The database holds the last line, a trigger that
 * refuses to delete a merchant's last owner whatever the code above decides.
 */
export function canRemoveMember(removal: MemberRemoval): boolean {
  if (removal.isSelf) {
    return false;
  }
  return removal.targetRole === "owner" ? removal.actorRole === "owner" : true;
}
