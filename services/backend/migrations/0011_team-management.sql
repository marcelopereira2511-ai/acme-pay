-- Up Migration

-- A merchant's owners and admins can remove a member (ADR 0030). Until now the API
-- role could delete only a person's own membership (0006, for an erasure). Removing
-- someone else's is the same table and a wider reach, so it gets a policy of its
-- own, and the rules about who may do it stay where they were: in the route (the
-- role, the second factor, nobody removes themselves, only an owner removes an
-- owner) and, for the one rule that must hold whatever the route does, in the
-- trigger `memberships_keep_an_owner` from 0006, which refuses to delete a
-- merchant's last owner.
--
-- Policies of one kind are added together, so this one is written to widen nothing
-- an erasure uses: it needs a selected merchant and reaches only that merchant's
-- rows, while an erasure runs with no merchant selected and relies on
-- memberships_delete_own. A merchant is selected only after the caller's own
-- membership in it has been read (withMerchantContext), as for a role change.
CREATE POLICY memberships_delete_in_merchant ON memberships FOR DELETE TO acme_app
  USING (merchant_id = app_current_merchant_id());

-- Down Migration

DROP POLICY memberships_delete_in_merchant ON memberships;
