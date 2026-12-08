-- Up Migration

-- A person who belongs to no merchant can create their own and becomes its owner (ADR 0033).
-- Until now a merchant was made by hand, in SQL. The API's role has no INSERT on merchants or
-- memberships, and still has none: making a merchant, its first (owner) membership and the
-- audit entry that says who did it are one step that only this function can take. It runs as
-- its owner, so that it can write what the caller may not, and it decides everything it needs
-- from the settings the API makes at the start of the transaction, never from its arguments:
--
--   * the person is the one the request is for (app.user_id), and there must be one;
--   * no merchant is selected for the request: this is a person acting on their own account,
--     not someone acting inside a merchant;
--   * the person belongs to no merchant (the code AM409 is this function's own, so that
--     no unique constraint, now or later, can be mistaken for it). It is checked under a lock of that person's own, so
--     two requests at the same moment make one merchant, not two: the second waits, then
--     finds the membership the first wrote and is refused.
--
-- A merchant made here is never a demo (the column's default) and starts active. Its name is
-- only checked by the table's own constraint (1 to 200 characters); the route says it first.
--
-- The owner is held back by row-level security where the table forces it, unless it is a
-- superuser, which a managed database's migrator is not (ADR 0010). These policies are what
-- lets the function write there; they apply to the owner only (TO CURRENT_USER), and the API's
-- role gets nothing from them.
CREATE POLICY merchants_definer_insert ON merchants FOR INSERT TO CURRENT_USER
  WITH CHECK (true);
CREATE POLICY memberships_definer_insert ON memberships FOR INSERT TO CURRENT_USER
  WITH CHECK (true);
-- The check that a person has no membership reads every membership as the owner. 0006 gave the
-- owner a policy for that, bound to the role that ran it; this is the same policy again, so
-- that this function does not depend on an older migration having run as the same role: were
-- it missing, the check would see nothing and fail open, and a second merchant would be made.
-- Policies are added together, so a duplicate changes nothing.
CREATE POLICY memberships_definer_select_first ON memberships FOR SELECT TO CURRENT_USER
  USING (true);
CREATE POLICY audit_log_definer_insert ON audit_log FOR INSERT TO CURRENT_USER
  WITH CHECK (true);

CREATE FUNCTION create_first_merchant(p_name text, p_trace_id text) RETURNS uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  v_user     uuid := public.app_current_user_id();
  v_merchant uuid := gen_random_uuid();
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'no person is set for this request' USING ERRCODE = '28000';
  END IF;
  IF public.app_current_merchant_id() IS NOT NULL THEN
    RAISE EXCEPTION 'a merchant is selected for this request' USING ERRCODE = '55000';
  END IF;
  -- The check below must see what the request that held the lock before this one committed,
  -- which only READ COMMITTED does: a snapshot taken earlier would miss it.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'this function needs a read committed transaction' USING ERRCODE = '55000';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('first-merchant:' || v_user::text, 0));
  IF EXISTS (SELECT 1 FROM public.memberships WHERE user_id = v_user) THEN
    RAISE EXCEPTION 'already_a_member' USING ERRCODE = 'AM409';
  END IF;
  INSERT INTO public.merchants (id, name) VALUES (v_merchant, btrim(p_name));
  INSERT INTO public.memberships (merchant_id, user_id, role) VALUES (v_merchant, v_user, 'owner');
  INSERT INTO public.audit_log (merchant_id, actor_user_id, action, target, trace_id)
  VALUES (v_merchant, v_user, 'merchant.created', v_merchant::text, p_trace_id);
  RETURN v_merchant;
END
$$;

REVOKE ALL ON FUNCTION create_first_merchant(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_first_merchant(text, text) TO acme_app;

-- Down Migration

DROP FUNCTION create_first_merchant(text, text);
DROP POLICY audit_log_definer_insert ON audit_log;
DROP POLICY memberships_definer_select_first ON memberships;
DROP POLICY memberships_definer_insert ON memberships;
DROP POLICY merchants_definer_insert ON merchants;
