-- Up Migration

-- Inviting a person to a merchant (ADR 0034). An owner or an admin names an address and a role;
-- the identity provider makes the account and sends its own invitation (the API holds the
-- provider's admin key, and never keeps the address); this table holds what the API needs to
-- let that person in once they have signed in: the invited person's id at the provider, the
-- merchant, the role and who invited them. The address is not here, and not anywhere else.
--
-- Three states a person can resolve it to, each its own column and at most one of them:
-- accepted (by the invited person, through the function below), declined (by them) and
-- revoked (by the merchant's owners and admins). An invitation that is none of these and has
-- not run out is pending.
CREATE TABLE invitations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id     uuid NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  invited_user_id uuid NOT NULL,
  role            text NOT NULL CHECK (role IN ('owner', 'admin', 'developer', 'analyst', 'support')),
  invited_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '7 days',
  accepted_at     timestamptz,
  declined_at     timestamptz,
  revoked_at      timestamptz,
  CHECK (num_nonnulls(accepted_at, declined_at, revoked_at) <= 1)
);

-- One unresolved invitation for a person at a merchant. An unresolved one that has run out
-- still holds the place, so the route revokes it before it makes a new one.
CREATE UNIQUE INDEX invitations_one_unresolved ON invitations (merchant_id, invited_user_id)
  WHERE accepted_at IS NULL AND declined_at IS NULL AND revoked_at IS NULL;
CREATE INDEX invitations_user_idx ON invitations (invited_user_id)
  WHERE accepted_at IS NULL AND declined_at IS NULL AND revoked_at IS NULL;
CREATE INDEX invitations_merchant_idx ON invitations (merchant_id, created_at DESC);

ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE invitations FORCE ROW LEVEL SECURITY;

-- Policies are added together: a list of a merchant's invitations says WHERE merchant_id itself.
-- Staff see their merchant's invitations only if they are an owner or an admin of it (as `team:read`),
-- and a person sees the ones made for them.
CREATE POLICY invitations_select ON invitations FOR SELECT TO acme_app
  USING (
    invited_user_id = app_current_user_id()
    OR (
      merchant_id = app_current_merchant_id()
      AND EXISTS (
        SELECT 1 FROM memberships AS actor
        WHERE actor.merchant_id = invitations.merchant_id
          AND actor.user_id = app_current_user_id()
          AND actor.role IN ('owner', 'admin')
      )
    )
  );

-- Who may invite is written here as well as in the route, as for removing a member (0011): only
-- inside the selected merchant, only as oneself, only an owner or an admin of it, and only an
-- owner makes an owner. The route's checks can be bypassed by a bug; this is the one that holds.
CREATE POLICY invitations_insert ON invitations FOR INSERT TO acme_app
  WITH CHECK (
    merchant_id = app_current_merchant_id()
    AND invited_by = app_current_user_id()
    AND EXISTS (
      SELECT 1 FROM memberships AS actor
      WHERE actor.merchant_id = invitations.merchant_id
        AND actor.user_id = app_current_user_id()
        AND (actor.role = 'owner' OR (actor.role = 'admin' AND invitations.role <> 'owner'))
    )
  );

-- Revoking: an owner or an admin of the selected merchant (and only an owner for an invitation to
-- make an owner), a pending invitation of it, and nothing but the revocation. Declining: the invited person, their own pending invitation, and
-- nothing but the refusal. Accepting is not an update the API's role can make: it adds a
-- membership, so it goes through the function below.
CREATE POLICY invitations_revoke ON invitations FOR UPDATE TO acme_app
  USING (
    merchant_id = app_current_merchant_id()
    AND accepted_at IS NULL AND declined_at IS NULL AND revoked_at IS NULL
    AND EXISTS (
      SELECT 1 FROM memberships AS actor
      WHERE actor.merchant_id = invitations.merchant_id
        AND actor.user_id = app_current_user_id()
        AND (actor.role = 'owner' OR (actor.role = 'admin' AND invitations.role <> 'owner'))
    )
  )
  WITH CHECK (merchant_id = app_current_merchant_id() AND accepted_at IS NULL AND declined_at IS NULL);

CREATE POLICY invitations_decline ON invitations FOR UPDATE TO acme_app
  USING (
    invited_user_id = app_current_user_id()
    AND accepted_at IS NULL AND declined_at IS NULL AND revoked_at IS NULL
    AND expires_at > now()
  )
  WITH CHECK (
    invited_user_id = app_current_user_id() AND accepted_at IS NULL AND revoked_at IS NULL
  );

-- Only the columns each step needs: the role and the person of an invitation never change.
GRANT SELECT ON invitations TO acme_app;
GRANT INSERT (merchant_id, invited_user_id, role, invited_by) ON invitations TO acme_app;
GRANT UPDATE (revoked_at, declined_at) ON invitations TO acme_app;

-- An erased person's own invitations go with them (ADR 0017, erase.ts): only those made for them.
-- Nobody else's can be deleted, and no invitation can be deleted by the merchant that made it.
CREATE POLICY invitations_delete_own ON invitations FOR DELETE TO acme_app
  USING (invited_user_id = app_current_user_id());
GRANT DELETE ON invitations TO acme_app;

-- An invited person sees the merchant that invited them (the row, so whatever columns the role may
-- select; the route returns only the name), while the invitation is pending and the merchant is
-- active, and no other merchant they do not belong to.
CREATE POLICY merchants_select_invited ON merchants FOR SELECT TO acme_app
  USING (
    EXISTS (
      SELECT 1 FROM invitations
      WHERE invitations.merchant_id = merchants.id
        AND invitations.invited_user_id = app_current_user_id()
        AND invitations.accepted_at IS NULL
        AND invitations.declined_at IS NULL
        AND invitations.revoked_at IS NULL
        AND invitations.expires_at > now()
    )
    AND merchants.status = 'active'
  );

-- The function runs as the table's owner. Where the tables force row-level security, the owner is
-- held back by it unless it is a superuser, which a managed database's migrator is not (ADR 0010):
-- these policies are what lets the function read and close an invitation there. They apply to the
-- owner only.
CREATE POLICY invitations_definer_select ON invitations FOR SELECT TO CURRENT_USER
  USING (true);
-- The function also reads a merchant's status and every membership, and writes a membership and an
-- audit entry. Policies for the owner on those tables already exist (0006, 0012), bound to the role
-- that ran them; they are repeated here, under names of their own, so that this migration does not
-- depend on an older one having run as the same role: without one the function would fail closed
-- (every answer a 410) or, for the membership check, open. Policies are added together, so a
-- duplicate changes nothing.
CREATE POLICY merchants_definer_select_accept ON merchants FOR SELECT TO CURRENT_USER
  USING (true);
CREATE POLICY memberships_definer_select_accept ON memberships FOR SELECT TO CURRENT_USER
  USING (true);
CREATE POLICY memberships_definer_insert_accept ON memberships FOR INSERT TO CURRENT_USER
  WITH CHECK (true);
CREATE POLICY audit_log_definer_insert_accept ON audit_log FOR INSERT TO CURRENT_USER
  WITH CHECK (true);
CREATE POLICY invitations_definer_update ON invitations FOR UPDATE TO CURRENT_USER
  USING (true) WITH CHECK (true);

-- Accepting an invitation: the invited person becomes a member in the invited role. It takes who
-- the person is from the request's own settings, never from an argument; it refuses a request
-- acting inside a merchant, an invitation that is not theirs (AI404, the same answer as for one
-- that does not exist), one that is closed, has run out, whose merchant is suspended or whose inviter
-- is no longer allowed to invite that role (AI410),
-- and a person who is a member of that merchant already (AM409, the invitation then stays
-- pending). The invitation row is locked first, so two answers at the same moment queue and the
-- second finds it closed. The membership, the closing of the invitation and the audit entry are
-- one transaction.
CREATE FUNCTION accept_invitation(p_id uuid, p_trace_id text)
  RETURNS TABLE (out_merchant_id uuid, out_role text)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  v_user uuid := public.app_current_user_id();
  v_invitation public.invitations%ROWTYPE;
  v_active boolean;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'no person is set for this request' USING ERRCODE = '28000';
  END IF;
  IF public.app_current_merchant_id() IS NOT NULL THEN
    RAISE EXCEPTION 'a merchant is selected for this request' USING ERRCODE = '55000';
  END IF;
  SELECT * INTO v_invitation FROM public.invitations
  WHERE id = p_id AND invited_user_id = v_user
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invitation not found' USING ERRCODE = 'AI404';
  END IF;
  SELECT status = 'active' INTO v_active FROM public.merchants WHERE id = v_invitation.merchant_id;
  IF v_invitation.accepted_at IS NOT NULL OR v_invitation.declined_at IS NOT NULL
     OR v_invitation.revoked_at IS NOT NULL OR v_invitation.expires_at <= now()
     OR v_active IS NOT TRUE THEN
    RAISE EXCEPTION 'invitation closed' USING ERRCODE = 'AI410';
  END IF;
  -- The person who invited must still be allowed to: an owner, or an admin for any role but owner.
  -- Otherwise an invitation written before they were removed or demoted would outlive their right.
  IF NOT EXISTS (
    SELECT 1 FROM public.memberships AS inviter
    WHERE inviter.merchant_id = v_invitation.merchant_id
      AND inviter.user_id = v_invitation.invited_by
      AND (inviter.role = 'owner' OR (inviter.role = 'admin' AND v_invitation.role <> 'owner'))
  ) THEN
    RAISE EXCEPTION 'invitation closed' USING ERRCODE = 'AI410';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.memberships
    WHERE merchant_id = v_invitation.merchant_id AND user_id = v_user
  ) THEN
    RAISE EXCEPTION 'already_a_member' USING ERRCODE = 'AM409';
  END IF;
  INSERT INTO public.memberships (merchant_id, user_id, role)
  VALUES (v_invitation.merchant_id, v_user, v_invitation.role);
  UPDATE public.invitations SET accepted_at = now() WHERE id = p_id;
  INSERT INTO public.audit_log (merchant_id, actor_user_id, action, target, detail, trace_id)
  VALUES (
    v_invitation.merchant_id, v_user, 'team.member_added', v_user::text,
    jsonb_build_object('role', v_invitation.role, 'invited_by', v_invitation.invited_by),
    p_trace_id
  );
  RETURN QUERY SELECT v_invitation.merchant_id, v_invitation.role;
END
$$;

REVOKE ALL ON FUNCTION accept_invitation(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accept_invitation(uuid, text) TO acme_app;

-- Down Migration

DROP FUNCTION accept_invitation(uuid, text);
DROP POLICY audit_log_definer_insert_accept ON audit_log;
DROP POLICY memberships_definer_insert_accept ON memberships;
DROP POLICY memberships_definer_select_accept ON memberships;
DROP POLICY merchants_definer_select_accept ON merchants;
DROP POLICY invitations_definer_update ON invitations;
DROP POLICY invitations_definer_select ON invitations;
DROP POLICY merchants_select_invited ON merchants;
DROP TABLE invitations;
