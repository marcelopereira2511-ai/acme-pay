-- Up Migration

-- Data-subject rights (ADR 0017): a person can take a copy of what is held about
-- them and can have it erased. This migration gives the API role exactly the
-- rights an erasure needs, and puts the rules that must not depend on the
-- route's code into the database.
--
-- What an erasure does, and which rule here makes it safe:
--   memberships        deleted, but never the last owner of a merchant (trigger).
--   terms_acceptances, consents
--                      deleted, and each row leaves an unlinked copy first (trigger),
--                      kept three years from the erasure and then deleted by the
--                      retention job (ADR 0016).
--   erased_accounts    one row per erased account, so a token that is still valid
--                      cannot write the person back in; kept seven days.
--   audit_log, refunds kept for their own periods. Their user id no longer leads
--                      to a person once the login is deleted at the identity provider.

-- Unlinked proofs. Nothing here says whose proof it was. It is the evidence that
-- a text was accepted or a purpose consented to, kept without the person. The API
-- role has no privilege on this table at all: the rows are written by the
-- triggers below, which run as the table's owner, so no code that deletes a
-- proof can skip the copy and none can choose the date the three years run from.
CREATE TABLE unlinked_proofs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('terms_acceptance', 'consent')),
  -- The document accepted, or the purpose consented to.
  subject     text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 100),
  version     text NOT NULL CHECK (char_length(version) BETWEEN 1 AND 50),
  status      text CHECK (status IN ('granted', 'withdrawn')),
  -- When the person accepted or consented.
  recorded_at timestamptz NOT NULL,
  -- The day it was unlinked, not the moment: the retention period counts from
  -- here and three years need no finer date. An exact timestamp would be the
  -- same, to the microsecond, as the one on the audit entry an erasure writes, and
  -- would join a proof back to the person it was unlinked from.
  erased_at   timestamptz NOT NULL DEFAULT date_trunc('day', now()),
  CHECK ((kind = 'consent') = (status IS NOT NULL))
);

-- Enabled but not forced, on purpose: the triggers write as the owner, which
-- row-level security then does not apply to. Every other role is limited by the
-- policies below and by having no privilege where none is needed.
ALTER TABLE unlinked_proofs ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION keep_unlinked_terms_proof() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  INSERT INTO public.unlinked_proofs (kind, subject, version, recorded_at)
  VALUES ('terms_acceptance', OLD.document, OLD.version, OLD.accepted_at);
  RETURN OLD;
END
$$;

CREATE FUNCTION keep_unlinked_consent_proof() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  INSERT INTO public.unlinked_proofs (kind, subject, version, status, recorded_at)
  VALUES ('consent', OLD.purpose, OLD.policy_version, OLD.status, OLD.recorded_at);
  RETURN OLD;
END
$$;

CREATE TRIGGER terms_acceptances_keep_proof BEFORE DELETE ON terms_acceptances
  FOR EACH ROW EXECUTE FUNCTION keep_unlinked_terms_proof();
CREATE TRIGGER consents_keep_proof BEFORE DELETE ON consents
  FOR EACH ROW EXECUTE FUNCTION keep_unlinked_consent_proof();

-- A person may delete their own proofs and nobody else's. The tables stay
-- insert-only for everything else: a new version of a text is a new row.
CREATE POLICY terms_acceptances_delete ON terms_acceptances FOR DELETE TO acme_app
  USING (user_id = app_current_user_id());
CREATE POLICY consents_delete ON consents FOR DELETE TO acme_app
  USING (user_id = app_current_user_id());
GRANT DELETE ON terms_acceptances, consents TO acme_app;

-- A person may leave a merchant, which is only ever their own membership.
CREATE POLICY memberships_delete_own ON memberships FOR DELETE TO acme_app
  USING (user_id = app_current_user_id());
GRANT DELETE ON memberships TO acme_app;

-- A merchant never ends up with no owner. This runs as its owner so that it
-- sees every membership whichever merchant the caller selected, and it locks the
-- merchant's owners in a fixed order: two owners leaving at the same moment queue
-- here, and the second finds the first already gone and is refused. The route
-- checks the same thing first only to tell the person which merchants.
--
-- It sees every row only if the table's owner is not held back by row-level
-- security. memberships is FORCEd, and the owner is a superuser on a laptop and in
-- the tests, which is not something to assume of a managed database (ADR 0010).
-- So the owner gets its own policies below: without them, under a plain owner,
-- the function would see no row, find no other owner, and refuse every owner who
-- tried to leave (it would fail closed, and its lock would lock nothing).
CREATE POLICY memberships_definer_select ON memberships FOR SELECT TO CURRENT_USER
  USING (true);
CREATE POLICY memberships_definer_lock ON memberships FOR UPDATE TO CURRENT_USER
  USING (true) WITH CHECK (true);
CREATE FUNCTION keep_an_owner() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  other_owners integer;
BEGIN
  IF OLD.role <> 'owner' THEN
    RETURN OLD;
  END IF;
  PERFORM 1 FROM public.memberships
  WHERE merchant_id = OLD.merchant_id AND role = 'owner'
  ORDER BY user_id
  FOR UPDATE;
  SELECT count(*) INTO other_owners FROM public.memberships
  WHERE merchant_id = OLD.merchant_id AND role = 'owner' AND user_id <> OLD.user_id;
  IF other_owners = 0 THEN
    RAISE EXCEPTION 'merchant % would be left with no owner', OLD.merchant_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END
$$;

CREATE TRIGGER memberships_keep_an_owner BEFORE DELETE ON memberships
  FOR EACH ROW EXECUTE FUNCTION keep_an_owner();

-- Erased accounts. A Supabase access token is a signed JWT and stays valid until
-- it expires, which can be a week by configuration, after the user is deleted.
-- Without this a deleted person could accept the terms again and write a row
-- linked to a dead id. The API role may add its own person's id and read it back,
-- nothing more, and it may not choose the date: the default is the day (not the
-- moment, for the reason given at unlinked_proofs.erased_at).
CREATE TABLE erased_accounts (
  user_id   uuid PRIMARY KEY,
  erased_at timestamptz NOT NULL DEFAULT date_trunc('day', now())
);

ALTER TABLE erased_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE erased_accounts FORCE ROW LEVEL SECURITY;

CREATE POLICY erased_accounts_select ON erased_accounts FOR SELECT TO acme_app
  USING (user_id = app_current_user_id());
CREATE POLICY erased_accounts_insert ON erased_accounts FOR INSERT TO acme_app
  WITH CHECK (user_id = app_current_user_id());
GRANT SELECT (user_id) ON erased_accounts TO acme_app;
GRANT INSERT (user_id) ON erased_accounts TO acme_app;

-- The export reads the person's own actions, the actions taken on them and the
-- refunds they asked for, in every merchant, which the merchant policies alone
-- would not allow. Policies are added together (OR), so these would also widen
-- what every merchant-scoped request can read: with merchant B selected, a person
-- who has acted in merchant A would see their rows of A. The condition
-- app_current_merchant_id() IS NULL keeps them to the export, which selects no
-- merchant; a request acting inside a merchant is exactly as it was. Any future
-- list of audit entries or refunds must still say WHERE merchant_id = ..., and
-- must not rely on these policies, which are not about a merchant.
CREATE POLICY audit_log_select_own_actions ON audit_log FOR SELECT TO acme_app
  USING (actor_user_id = app_current_user_id() AND app_current_merchant_id() IS NULL);
CREATE POLICY audit_log_select_about_me ON audit_log FOR SELECT TO acme_app
  USING (target = app_current_user_id()::text AND app_current_merchant_id() IS NULL);
CREATE POLICY refunds_select_own_requests ON refunds FOR SELECT TO acme_app
  USING (created_by = app_current_user_id() AND app_current_merchant_id() IS NULL);

CREATE INDEX audit_log_actor_idx ON audit_log (actor_user_id, occurred_at DESC);
CREATE INDEX audit_log_target_idx ON audit_log (target, occurred_at DESC) WHERE target IS NOT NULL;
CREATE INDEX refunds_created_by_idx ON refunds (created_by, created_at DESC);

-- The API could write any column of an audit entry, occurred_at included, and
-- so back-date one to make it old enough for the five-year job to delete at once
-- (ADR 0016). The entries an erasure writes are evidence; narrow the grant to the
-- columns the API's code actually writes, so the date is always the moment.
REVOKE INSERT ON audit_log FROM acme_app;
GRANT INSERT (merchant_id, actor_user_id, action, target, detail, trace_id)
  ON audit_log TO acme_app;

-- Retention (ADR 0016's pattern, ADR 0017's periods): the worker may delete a
-- row only once it is past its period, counted from a date it cannot write, and
-- it sees nothing else of these tables.
CREATE POLICY unlinked_proofs_system_select ON unlinked_proofs FOR SELECT TO acme_system
  USING (erased_at < now() - interval '3 years');
CREATE POLICY unlinked_proofs_system_delete ON unlinked_proofs FOR DELETE TO acme_system
  USING (erased_at < now() - interval '3 years');
GRANT SELECT (id, erased_at) ON unlinked_proofs TO acme_system;
GRANT DELETE ON unlinked_proofs TO acme_system;

CREATE POLICY erased_accounts_system_select ON erased_accounts FOR SELECT TO acme_system
  USING (erased_at < now() - interval '7 days');
CREATE POLICY erased_accounts_system_delete ON erased_accounts FOR DELETE TO acme_system
  USING (erased_at < now() - interval '7 days');
GRANT SELECT (user_id, erased_at) ON erased_accounts TO acme_system;
GRANT DELETE ON erased_accounts TO acme_system;

CREATE INDEX unlinked_proofs_erased_at_idx ON unlinked_proofs (erased_at);
CREATE INDEX erased_accounts_erased_at_idx ON erased_accounts (erased_at);

-- Down Migration

DROP INDEX erased_accounts_erased_at_idx;
DROP INDEX unlinked_proofs_erased_at_idx;

REVOKE DELETE ON erased_accounts FROM acme_system;
REVOKE SELECT (user_id, erased_at) ON erased_accounts FROM acme_system;
DROP POLICY erased_accounts_system_delete ON erased_accounts;
DROP POLICY erased_accounts_system_select ON erased_accounts;
REVOKE DELETE ON unlinked_proofs FROM acme_system;
REVOKE SELECT (id, erased_at) ON unlinked_proofs FROM acme_system;
DROP POLICY unlinked_proofs_system_delete ON unlinked_proofs;
DROP POLICY unlinked_proofs_system_select ON unlinked_proofs;

REVOKE INSERT (merchant_id, actor_user_id, action, target, detail, trace_id)
  ON audit_log FROM acme_app;
GRANT INSERT ON audit_log TO acme_app;

DROP INDEX refunds_created_by_idx;
DROP INDEX audit_log_target_idx;
DROP INDEX audit_log_actor_idx;
DROP POLICY refunds_select_own_requests ON refunds;
DROP POLICY audit_log_select_about_me ON audit_log;
DROP POLICY audit_log_select_own_actions ON audit_log;

DROP TABLE erased_accounts;

DROP TRIGGER memberships_keep_an_owner ON memberships;
DROP POLICY memberships_definer_lock ON memberships;
DROP POLICY memberships_definer_select ON memberships;
DROP FUNCTION keep_an_owner();
REVOKE DELETE ON memberships FROM acme_app;
DROP POLICY memberships_delete_own ON memberships;

REVOKE DELETE ON terms_acceptances, consents FROM acme_app;
DROP POLICY consents_delete ON consents;
DROP POLICY terms_acceptances_delete ON terms_acceptances;
DROP TRIGGER consents_keep_proof ON consents;
DROP TRIGGER terms_acceptances_keep_proof ON terms_acceptances;
DROP FUNCTION keep_unlinked_consent_proof();
DROP FUNCTION keep_unlinked_terms_proof();

DROP TABLE unlinked_proofs;
