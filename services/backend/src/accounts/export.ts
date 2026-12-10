import type pg from "pg";

/** Most rows of each long list in an export. Past it the list is cut and says so. */
export const EXPORT_LIST_LIMIT = 5000;

export interface AccountExport {
  readonly user_id: string;
  readonly exported_at: string;
  readonly memberships: readonly unknown[];
  readonly terms_acceptances: readonly unknown[];
  readonly consents: readonly unknown[];
  /** When each recovery code was made and, if it was, spent. Never the codes or their hashes. */
  readonly recovery_codes: readonly unknown[];
  /** What the person did: their audit entries. */
  readonly actions: readonly unknown[];
  /** What was done to the person (a role changed, say), without saying by whom. */
  readonly actions_about_you: readonly unknown[];
  readonly refunds_requested: readonly unknown[];
  readonly payouts_requested: readonly unknown[];
  /** What the person was told of (a kind and what it was about), newest first. */
  readonly notifications: readonly unknown[];
  readonly truncated: {
    readonly actions: boolean;
    readonly actions_about_you: boolean;
    readonly refunds_requested: boolean;
    readonly payouts_requested: boolean;
    readonly notifications: boolean;
  };
  readonly notes: readonly string[];
}

const NOTES = [
  "Your e-mail address, password and authenticator are held by the sign-in provider (Supabase), not by this service, and are not in this file.",
  "Actions and refunds carry your account's id and nothing else about you. They belong to the merchant's records and are kept for the periods in the retention policy.",
  "When you changed another member's role, that member's id and the roles are part of your action, and so are in this file. What others did to you is listed without their ids.",
  "Recovery codes are listed by date only. The codes were shown to you once and what is kept is a one-way hash of each, which is not in this file.",
  "Payments, ledger entries and webhook events hold no personal data and are not included.",
];

/** Cuts a list read with one row more than the limit, and says whether it was cut. */
function bounded<Row>(rows: readonly Row[]): { rows: Row[]; cut: boolean } {
  return { rows: rows.slice(0, EXPORT_LIST_LIMIT), cut: rows.length > EXPORT_LIST_LIMIT };
}

/**
 * Everything this service holds about one person, read as that person: row-level
 * security limits each query to rows they acted in or that were done to them or
 * asked by them. What it does not do is keep another person's id out of the
 * record of an action of theirs: when this person changed a member's role, that
 * member's id is in the entry, and the notes say so. What was done to this person
 * is listed without who did it. The lists that can grow without bound are cut at EXPORT_LIST_LIMIT,
 * newest first, and the document says when one was.
 */
export async function collectExport(
  client: pg.PoolClient,
  userId: string,
  now: Date,
): Promise<AccountExport> {
  const memberships = await client.query(
    `SELECT memberships.merchant_id, merchants.name AS merchant_name,
            memberships.role, memberships.created_at AS since
     FROM memberships
     JOIN merchants ON merchants.id = memberships.merchant_id
     WHERE memberships.user_id = $1
     ORDER BY merchants.name, memberships.merchant_id`,
    [userId],
  );
  const acceptances = await client.query(
    `SELECT document, version, accepted_at FROM terms_acceptances
     WHERE user_id = $1 ORDER BY accepted_at, id`,
    [userId],
  );
  const consents = await client.query(
    `SELECT purpose, policy_version, status, recorded_at FROM consents
     WHERE user_id = $1 ORDER BY recorded_at, id`,
    [userId],
  );
  const recoveryCodes = await client.query(
    "SELECT created_at, used_at FROM recovery_codes WHERE user_id = $1 ORDER BY created_at, id",
    [userId],
  );
  const actions = await client.query(
    `SELECT merchant_id, action, target, detail, occurred_at FROM audit_log
     WHERE actor_user_id = $1 ORDER BY occurred_at DESC, id DESC LIMIT $2`,
    [userId, EXPORT_LIST_LIMIT + 1],
  );
  const aboutYou = await client.query(
    `SELECT merchant_id, action, detail, occurred_at FROM audit_log
     WHERE target = $1::text ORDER BY occurred_at DESC, id DESC LIMIT $2`,
    [userId, EXPORT_LIST_LIMIT + 1],
  );
  const refunds = await client.query(
    `SELECT id, payment_id, merchant_id, amount_minor, currency, status, created_at
     FROM refunds WHERE created_by = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
    [userId, EXPORT_LIST_LIMIT + 1],
  );
  const payouts = await client.query(
    `SELECT id, merchant_id, amount_minor, currency, created_at
     FROM payouts WHERE created_by = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
    [userId, EXPORT_LIST_LIMIT + 1],
  );
  const notifications = await client.query(
    `SELECT merchant_id, kind, ref, created_at, read_at FROM notifications
     WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
    [userId, EXPORT_LIST_LIMIT + 1],
  );
  const cutActions = bounded(actions.rows);
  const cutAboutYou = bounded(aboutYou.rows);
  const cutRefunds = bounded(refunds.rows);
  const cutPayouts = bounded(payouts.rows);
  const cutNotifications = bounded(notifications.rows);
  return {
    user_id: userId,
    exported_at: now.toISOString(),
    memberships: memberships.rows,
    terms_acceptances: acceptances.rows,
    consents: consents.rows,
    recovery_codes: recoveryCodes.rows,
    actions: cutActions.rows,
    actions_about_you: cutAboutYou.rows,
    refunds_requested: cutRefunds.rows,
    payouts_requested: cutPayouts.rows,
    notifications: cutNotifications.rows,
    truncated: {
      actions: cutActions.cut,
      actions_about_you: cutAboutYou.cut,
      refunds_requested: cutRefunds.cut,
      payouts_requested: cutPayouts.cut,
      notifications: cutNotifications.cut,
    },
    notes: NOTES,
  };
}
