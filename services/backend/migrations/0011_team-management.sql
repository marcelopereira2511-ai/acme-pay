-- Up Migration

-- A merchant's owners and admins can remove a member (ADR 0030). Until now the API
-- role could delete only a person's own membership (0006, for an erasure). Removing
-- someone else's is the same table and a wider reach, so it gets a policy of its own,
-- and the rules about who may do it are written here as well as in the route: the
-- route's checks can be bypassed by a bug, and this is the one that holds when they are.
--
--   * Only inside the merchant that is selected for the request.
--   * Never the caller's own row through this policy: leaving is memberships_delete_own,
--     and an erasure (which selects each merchant while it works, erase.ts) must not be
--     able to reach anyone else's row however its statement is written.
--   * Only an owner or an admin of that merchant may remove anyone, and only an owner
--     may remove an owner. The caller's own membership is read in the same statement.
--
-- The rule that a merchant never loses its last owner stays where it was: the trigger
-- memberships_keep_an_owner (0006) refuses the delete whatever this policy allows.
--
-- The subquery reads the table under the caller's own select policy, which shows the
-- caller their own row (memberships_select), so no definer function is needed. It
-- does not recurse: select policies do not read this table.
CREATE POLICY memberships_delete_in_merchant ON memberships FOR DELETE TO acme_app
  USING (
    merchant_id = app_current_merchant_id()
    AND user_id <> app_current_user_id()
    AND EXISTS (
      SELECT 1 FROM memberships AS actor
      WHERE actor.merchant_id = memberships.merchant_id
        AND actor.user_id = app_current_user_id()
        AND (actor.role = 'owner' OR (actor.role = 'admin' AND memberships.role <> 'owner'))
    )
  );

-- Down Migration

DROP POLICY memberships_delete_in_merchant ON memberships;
