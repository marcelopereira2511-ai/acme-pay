-- Up Migration

-- Text2SQL (phase 9, ADR 0025). A question in words becomes a SELECT that a model
-- wrote, which the API checks (src/reports/sql-guard.ts) and then runs as a role that
-- can read nothing but three views. The views show one merchant's payments, refunds
-- and status history: the merchant the transaction names. They leave out what a
-- report does not need: provider ids, the checkout address, the merchant id, who
-- asked for a refund. They run with their owner's rights, so the role needs no
-- access to any table, and `security_barrier` keeps a query's own conditions from
-- running before the merchant filter.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'acme_reports') THEN
    CREATE ROLE acme_reports NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

-- The API switches to it for one query at a time (SET LOCAL ROLE).
GRANT acme_reports TO acme_app;

CREATE SCHEMA reports;

-- The owner reads refunds for the views, as it already reads payments and their
-- events for the outbox triggers (0008).
CREATE POLICY refunds_definer_select ON refunds FOR SELECT TO CURRENT_USER USING (true);

CREATE VIEW reports.payments WITH (security_barrier) AS
  SELECT id, status, amount_minor, currency, description, created_at, updated_at
  FROM public.payments
  WHERE merchant_id = public.app_current_merchant_id();

CREATE VIEW reports.refunds WITH (security_barrier) AS
  SELECT id, payment_id, status, amount_minor, currency, reason, created_at, updated_at
  FROM public.refunds
  WHERE merchant_id = public.app_current_merchant_id();

CREATE VIEW reports.payment_events WITH (security_barrier) AS
  SELECT payment_id, from_status, to_status, source, occurred_at
  FROM public.payment_events
  WHERE merchant_id = public.app_current_merchant_id();

GRANT USAGE ON SCHEMA reports TO acme_reports;
GRANT SELECT ON reports.payments, reports.refunds, reports.payment_events TO acme_reports;

-- Down Migration

DROP SCHEMA reports CASCADE;
DROP POLICY refunds_definer_select ON refunds;
REVOKE acme_reports FROM acme_app;
