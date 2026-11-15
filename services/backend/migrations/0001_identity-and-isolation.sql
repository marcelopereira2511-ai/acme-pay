-- Up Migration

-- The role the services connect as. It never bypasses row-level security and
-- owns nothing. Its password is set outside the migrations (see src/db/migrate.ts).
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'acme_app') THEN
    CREATE ROLE acme_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

-- The API sets these two settings with SET LOCAL at the start of every
-- transaction. Outside a transaction they read as empty, which maps to NULL
-- here, and a NULL never matches a row.
CREATE FUNCTION app_current_user_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE FUNCTION app_current_merchant_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.merchant_id', true), '')::uuid $$;

CREATE TABLE merchants (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  is_demo    boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- user_id is the subject of the identity provider's token. The role lives
-- here and is never read from the token.
CREATE TABLE memberships (
  merchant_id uuid NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  user_id     uuid NOT NULL,
  role        text NOT NULL CHECK (role IN ('owner', 'admin', 'developer', 'analyst', 'support')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, user_id)
);

CREATE INDEX memberships_user_id_idx ON memberships (user_id);

-- Insert-only: a new version of a document is a new row.
CREATE TABLE terms_acceptances (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     uuid NOT NULL,
  document    text NOT NULL CHECK (document IN ('terms_of_service', 'privacy_policy')),
  version     text NOT NULL CHECK (char_length(version) BETWEEN 1 AND 50),
  accepted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, document, version)
);

-- Insert-only: withdrawing consent is a new row with status 'withdrawn'.
CREATE TABLE consents (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        uuid NOT NULL,
  purpose        text NOT NULL CHECK (purpose IN ('agent_conversation_retention')),
  policy_version text NOT NULL CHECK (char_length(policy_version) BETWEEN 1 AND 50),
  status         text NOT NULL CHECK (status IN ('granted', 'withdrawn')),
  recorded_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX consents_user_purpose_idx ON consents (user_id, purpose, recorded_at DESC);

-- Insert-only. actor_user_id is a pseudonymous id: the link to a person lives
-- in the identity provider and is cut when the account is deleted.
CREATE TABLE audit_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  merchant_id   uuid NOT NULL REFERENCES merchants (id),
  actor_user_id uuid NOT NULL,
  action        text NOT NULL CHECK (char_length(action) BETWEEN 1 AND 100),
  target        text,
  detail        jsonb NOT NULL DEFAULT '{}',
  trace_id      text,
  occurred_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX audit_log_merchant_idx ON audit_log (merchant_id, occurred_at DESC);

-- Row-level security. FORCE applies the policies to the table owner as well.
ALTER TABLE merchants ENABLE ROW LEVEL SECURITY;
ALTER TABLE merchants FORCE ROW LEVEL SECURITY;
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE terms_acceptances ENABLE ROW LEVEL SECURITY;
ALTER TABLE terms_acceptances FORCE ROW LEVEL SECURITY;
ALTER TABLE consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE consents FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;

-- A user sees their own memberships (to pick a merchant) and, once a merchant
-- is selected, the memberships of that merchant.
CREATE POLICY memberships_select ON memberships FOR SELECT TO acme_app
  USING (user_id = app_current_user_id() OR merchant_id = app_current_merchant_id());

CREATE POLICY memberships_update ON memberships FOR UPDATE TO acme_app
  USING (merchant_id = app_current_merchant_id())
  WITH CHECK (merchant_id = app_current_merchant_id());

-- A merchant is visible when selected or when the user belongs to it. The
-- subquery is itself filtered by memberships_select.
CREATE POLICY merchants_select ON merchants FOR SELECT TO acme_app
  USING (
    id = app_current_merchant_id()
    OR EXISTS (
      SELECT 1 FROM memberships
      WHERE memberships.merchant_id = merchants.id
        AND memberships.user_id = app_current_user_id()
    )
  );

CREATE POLICY terms_acceptances_select ON terms_acceptances FOR SELECT TO acme_app
  USING (user_id = app_current_user_id());

CREATE POLICY terms_acceptances_insert ON terms_acceptances FOR INSERT TO acme_app
  WITH CHECK (user_id = app_current_user_id());

CREATE POLICY consents_select ON consents FOR SELECT TO acme_app
  USING (user_id = app_current_user_id());

CREATE POLICY consents_insert ON consents FOR INSERT TO acme_app
  WITH CHECK (user_id = app_current_user_id());

CREATE POLICY audit_log_select ON audit_log FOR SELECT TO acme_app
  USING (merchant_id = app_current_merchant_id());

CREATE POLICY audit_log_insert ON audit_log FOR INSERT TO acme_app
  WITH CHECK (
    merchant_id = app_current_merchant_id()
    AND actor_user_id = app_current_user_id()
  );

-- Privileges: the minimum each table needs. No DELETE anywhere, and no UPDATE
-- on the insert-only tables.
GRANT USAGE ON SCHEMA public TO acme_app;
GRANT SELECT ON merchants TO acme_app;
GRANT SELECT, UPDATE (role) ON memberships TO acme_app;
GRANT SELECT, INSERT ON terms_acceptances, consents, audit_log TO acme_app;

-- Down Migration

DROP TABLE audit_log;
DROP TABLE consents;
DROP TABLE terms_acceptances;
DROP TABLE memberships;
DROP TABLE merchants;
DROP FUNCTION app_current_merchant_id();
DROP FUNCTION app_current_user_id();
