-- Up Migration

-- Outbound webhooks (ADR 0041): a merchant registers up to five addresses and receives each event
-- of its own merchant, signed, with a history, a test send and a resend.
--
-- Who does what, as narrowly as the database can say it:
--
--   * The API role makes, changes and removes its merchant's endpoints, and reads its merchant's
--     deliveries. It cannot insert a delivery or change one: a delivery is made by the trigger
--     below (an event), or by one of two functions (a test send and a resend) that write the row
--     for the caller and check it is the caller's merchant's.
--   * The worker role reads every endpoint's address and every delivery, and records the outcome
--     of an attempt in five columns, on a delivery that is still pending. It sends, nobody else
--     does: every request to a merchant's address is made by the worker, through one function
--     (deliveries/sender.ts). The two times of a delivery that it could abuse, when it is next
--     tried and when it was delivered, are the database's own (the trigger below).
--   * A delivery is written in the transaction that wrote the outbox event, by a trigger on the
--     outbox, for the merchant's endpoints that are enabled at that moment: an event is never
--     lost between the two, and an endpoint registered later hears nothing of earlier events.
--   * The signing secret of an endpoint is not stored (it is derived from a key the services hold
--     and the endpoint's id and `secret_version`); rotating it is raising the version.

CREATE TABLE webhook_endpoints (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id    uuid NOT NULL REFERENCES merchants (id),
  -- The address as the API accepted it. The API checks it (deliveries/endpoint-url.ts); this is only
  -- the backstop that a row is never something else.
  url            text NOT NULL CHECK (char_length(url) BETWEEN 9 AND 2048 AND url ~ '^https?://[^[:space:]]+$'),
  secret_version integer NOT NULL DEFAULT 1 CHECK (secret_version >= 1),
  enabled        boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id)
);

CREATE INDEX webhook_endpoints_merchant_idx ON webhook_endpoints (merchant_id, created_at, id);

CREATE TABLE webhook_deliveries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id     uuid NOT NULL REFERENCES merchants (id),
  endpoint_id     uuid NOT NULL,
  -- The outbox event it carries; empty for a test send. One delivery per event and endpoint.
  outbox_event_id bigint,
  -- A resend points at the delivery it repeats (no foreign key: the original ages out first).
  resent_from     uuid,
  event_type      text NOT NULL CHECK (char_length(event_type) BETWEEN 1 AND 100),
  -- The exact body that is signed and sent. Ids, statuses and amounts, never a customer's details.
  body            text NOT NULL CHECK (char_length(body) BETWEEN 2 AND 8192),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts        integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  -- What the last attempt came to: the receiver's status, and one word from a fixed vocabulary for
  -- a failure. Nothing the receiver said is kept.
  last_status     integer CHECK (last_status BETWEEN 100 AND 599),
  last_failure    text CHECK (last_failure IN
                    ('unreachable', 'timeout', 'http_status', 'redirect', 'refused_address', 'disabled', 'internal')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  delivered_at    timestamptz,
  FOREIGN KEY (endpoint_id, merchant_id) REFERENCES webhook_endpoints (id, merchant_id) ON DELETE CASCADE,
  UNIQUE (endpoint_id, outbox_event_id)
);

CREATE INDEX webhook_deliveries_due_idx ON webhook_deliveries (next_attempt_at, id) WHERE status = 'pending';
CREATE INDEX webhook_deliveries_endpoint_idx ON webhook_deliveries (endpoint_id, created_at DESC, id DESC);
CREATE INDEX webhook_deliveries_finished_idx ON webhook_deliveries (created_at) WHERE status <> 'pending';
CREATE INDEX webhook_deliveries_pending_idx ON webhook_deliveries (endpoint_id) WHERE status = 'pending';

ALTER TABLE webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_endpoints FORCE ROW LEVEL SECURITY;
ALTER TABLE webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_deliveries FORCE ROW LEVEL SECURITY;

-- At most five endpoints a merchant. Two people adding at once are made to take turns, or both
-- would see four and add a fifth and a sixth.
CREATE FUNCTION webhook_endpoints_limit() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.merchant_id::text, 2));
  IF (SELECT count(*) FROM public.webhook_endpoints WHERE merchant_id = NEW.merchant_id) >= 5 THEN
    RAISE EXCEPTION 'merchant % already has five webhook endpoints', NEW.merchant_id
      USING ERRCODE = 'WE409';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER webhook_endpoints_limit BEFORE INSERT ON webhook_endpoints
  FOR EACH ROW EXECUTE FUNCTION webhook_endpoints_limit();

-- A secret is made at version 1 and rotated by raising the version by one: never lowered, never
-- skipped. Lowering it would bring back a secret that was retired because it may have leaked.
CREATE FUNCTION webhook_endpoints_secret_version() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.secret_version := 1;
  ELSIF NEW.secret_version <> OLD.secret_version AND NEW.secret_version <> OLD.secret_version + 1 THEN
    RAISE EXCEPTION 'a secret''s version goes up by one' USING ERRCODE = 'WE422';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER webhook_endpoints_secret_version BEFORE INSERT OR UPDATE ON webhook_endpoints
  FOR EACH ROW EXECUTE FUNCTION webhook_endpoints_secret_version();

-- The two times of a delivery that the worker must not choose. A time the application writes can
-- be 'infinity' (never tried again, never deleted) or '-infinity' (always first in the queue), so
-- the database stamps the moment a delivery is delivered and keeps the next attempt within a day
-- behind and an hour ahead of now (the hour is the longest wait worker/backoff.ts asks for).
-- clock_timestamp(), not now(): a request to a merchant's server is made inside the transaction,
-- and now() is the moment the transaction began.
CREATE FUNCTION webhook_deliveries_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  IF NEW.status = 'delivered' AND OLD.status IS DISTINCT FROM 'delivered' THEN
    NEW.delivered_at := clock_timestamp();
  END IF;
  IF NEW.next_attempt_at IS DISTINCT FROM OLD.next_attempt_at THEN
    NEW.next_attempt_at := least(
      greatest(NEW.next_attempt_at, clock_timestamp() - interval '1 day'),
      clock_timestamp() + interval '1 hour');
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER webhook_deliveries_guard BEFORE UPDATE ON webhook_deliveries
  FOR EACH ROW EXECUTE FUNCTION webhook_deliveries_guard();

-- The API role: its merchant's endpoints (the address, whether it is on, the secret's version), and
-- its merchant's deliveries to read.
CREATE POLICY webhook_endpoints_select ON webhook_endpoints FOR SELECT TO acme_app
  USING (merchant_id = app_current_merchant_id());
CREATE POLICY webhook_endpoints_insert ON webhook_endpoints FOR INSERT TO acme_app
  WITH CHECK (merchant_id = app_current_merchant_id());
CREATE POLICY webhook_endpoints_update ON webhook_endpoints FOR UPDATE TO acme_app
  USING (merchant_id = app_current_merchant_id())
  WITH CHECK (merchant_id = app_current_merchant_id());
CREATE POLICY webhook_endpoints_delete ON webhook_endpoints FOR DELETE TO acme_app
  USING (merchant_id = app_current_merchant_id());
CREATE POLICY webhook_deliveries_select ON webhook_deliveries FOR SELECT TO acme_app
  USING (merchant_id = app_current_merchant_id());

GRANT SELECT ON webhook_endpoints TO acme_app;
GRANT INSERT (merchant_id, url) ON webhook_endpoints TO acme_app;
GRANT UPDATE (url, enabled, secret_version) ON webhook_endpoints TO acme_app;
GRANT DELETE ON webhook_endpoints TO acme_app;
GRANT SELECT ON webhook_deliveries TO acme_app;

-- The worker: every endpoint's address and secret version, and every delivery (it signs and sends
-- the body, for every merchant, as the inbox is worked across merchants), and the outcome of an
-- attempt on a delivery that is still pending: a finished one is never touched again. It writes
-- nothing of an endpoint, and of a delivery nothing but the outcome (not the body, the event, the
-- endpoint, when it was made, or when it was delivered, which the trigger above stamps).
CREATE POLICY webhook_endpoints_system_select ON webhook_endpoints FOR SELECT TO acme_system
  USING (true);
CREATE POLICY webhook_deliveries_system_select ON webhook_deliveries FOR SELECT TO acme_system
  USING (true);
CREATE POLICY webhook_deliveries_system_update ON webhook_deliveries FOR UPDATE TO acme_system
  USING (status = 'pending') WITH CHECK (true);

GRANT SELECT (id, merchant_id, url, secret_version, enabled) ON webhook_endpoints TO acme_system;
GRANT SELECT ON webhook_deliveries TO acme_system;
GRANT UPDATE (status, attempts, next_attempt_at, last_status, last_failure)
  ON webhook_deliveries TO acme_system;

-- Retention (ADR 0016): a delivery that is done, delivered or set aside, is kept 30 days from when
-- it was made. A pending one is never deleted. Changing the period is a migration and the
-- constant in worker/retention.ts, which a test compares with this policy.
CREATE POLICY webhook_deliveries_system_delete ON webhook_deliveries FOR DELETE TO acme_system
  USING (status <> 'pending' AND created_at < now() - interval '30 days');
GRANT DELETE ON webhook_deliveries TO acme_system;

-- The fan-out: one delivery per enabled endpoint of the event's merchant, in the transaction that
-- wrote the event. It runs as the table's owner (the writer of an outbox event is a trigger that
-- already does), so it needs the owner's own policies where row-level security is forced and the
-- owner is not a superuser (the migrator of a managed database is not).
--
-- Two things keep a webhook from ever costing a payment its transaction. It locks the endpoints it
-- reads: without that, an endpoint deleted at the same moment is still in its snapshot, the foreign
-- key of the delivery waits for the delete and then fails, and the payment or refund that wrote the
-- event is rolled back. With the lock it waits for the delete, finds the endpoint gone and goes on
-- with the others. And whatever else goes wrong in the fan-out is a warning in the log and an
-- event that is not delivered to webhooks, never an error in the transaction that wrote it.
CREATE POLICY webhook_endpoints_definer_select ON webhook_endpoints FOR SELECT TO CURRENT_USER
  USING (true);
-- The fan-out locks the endpoints it reads (FOR KEY SHARE, below), which Postgres treats as an
-- update for row-level security: without a policy for it, an owner that is not a superuser locks
-- nothing and reads no rows, and no delivery is made. The policy lets the lock be taken and no row
-- be written (WITH CHECK (false)).
CREATE POLICY webhook_endpoints_definer_lock ON webhook_endpoints FOR UPDATE TO CURRENT_USER
  USING (true) WITH CHECK (false);
CREATE POLICY webhook_deliveries_definer_insert ON webhook_deliveries FOR INSERT TO CURRENT_USER
  WITH CHECK (true);
CREATE POLICY webhook_deliveries_definer_select ON webhook_deliveries FOR SELECT TO CURRENT_USER
  USING (true);

CREATE FUNCTION enqueue_webhook_deliveries() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  BEGIN
    INSERT INTO public.webhook_deliveries (merchant_id, endpoint_id, outbox_event_id, event_type, body)
    SELECT NEW.merchant_id, endpoints.id, NEW.id, NEW.event_type,
           jsonb_build_object(
             'id', 'evt_' || NEW.id,
             'type', NEW.event_type,
             'created_at', NEW.created_at,
             'data', NEW.payload
           )::text
    FROM public.webhook_endpoints AS endpoints
    WHERE endpoints.merchant_id = NEW.merchant_id AND endpoints.enabled
    FOR KEY SHARE OF endpoints;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'webhook deliveries of outbox event % were not written (SQLSTATE %)', NEW.id, SQLSTATE;
  END;
  RETURN NULL;
END
$$;

CREATE TRIGGER outbox_events_enqueue_webhooks AFTER INSERT ON outbox_events
  FOR EACH ROW EXECUTE FUNCTION enqueue_webhook_deliveries();

-- A test send and a resend: rows written for the caller, for its own merchant's endpoint or
-- delivery only. The API role has no right to insert a delivery, so these are the only ways a
-- person makes one. Each refuses with a code of its own, so the route can answer 404 and not
-- take a constraint of another table for it, and each refuses (WD409) an endpoint that already has
-- a hundred deliveries waiting, so that neither can be used to pile rows up behind a receiver that
-- does not answer. The count is not locked: two at the same moment may leave a few over.
CREATE FUNCTION send_test_webhook(p_endpoint uuid) RETURNS uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  v_merchant uuid := public.app_current_merchant_id();
  v_id uuid := gen_random_uuid();
  v_found uuid;
BEGIN
  IF v_merchant IS NULL THEN
    RAISE EXCEPTION 'no merchant selected' USING ERRCODE = 'WE404';
  END IF;
  SELECT endpoints.id INTO v_found FROM public.webhook_endpoints AS endpoints
  WHERE endpoints.id = p_endpoint AND endpoints.merchant_id = v_merchant;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'endpoint % not found', p_endpoint USING ERRCODE = 'WE404';
  END IF;
  IF (SELECT count(*) FROM public.webhook_deliveries AS waiting
      WHERE waiting.endpoint_id = v_found AND waiting.status = 'pending') >= 100 THEN
    RAISE EXCEPTION 'endpoint % has too many deliveries waiting', p_endpoint USING ERRCODE = 'WD409';
  END IF;
  INSERT INTO public.webhook_deliveries (id, merchant_id, endpoint_id, event_type, body)
  SELECT v_id, endpoints.merchant_id, endpoints.id, 'webhook.test',
         jsonb_build_object(
           'id', 'evt_test_' || replace(v_id::text, '-', ''),
           'type', 'webhook.test',
           'created_at', now(),
           'data', jsonb_build_object('message', 'A test delivery from Acme Pay.')
         )::text
  FROM public.webhook_endpoints AS endpoints
  WHERE endpoints.id = p_endpoint AND endpoints.merchant_id = v_merchant;
  RETURN v_id;
END
$$;

CREATE FUNCTION resend_webhook_delivery(p_delivery uuid) RETURNS uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  v_merchant uuid := public.app_current_merchant_id();
  v_id uuid := gen_random_uuid();
  v_endpoint uuid;
BEGIN
  IF v_merchant IS NULL THEN
    RAISE EXCEPTION 'no merchant selected' USING ERRCODE = 'WD404';
  END IF;
  SELECT deliveries.endpoint_id INTO v_endpoint FROM public.webhook_deliveries AS deliveries
  WHERE deliveries.id = p_delivery AND deliveries.merchant_id = v_merchant;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'delivery % not found', p_delivery USING ERRCODE = 'WD404';
  END IF;
  IF (SELECT count(*) FROM public.webhook_deliveries AS waiting
      WHERE waiting.endpoint_id = v_endpoint AND waiting.status = 'pending') >= 100 THEN
    RAISE EXCEPTION 'endpoint % has too many deliveries waiting', v_endpoint USING ERRCODE = 'WD409';
  END IF;
  INSERT INTO public.webhook_deliveries (id, merchant_id, endpoint_id, resent_from, event_type, body)
  SELECT v_id, deliveries.merchant_id, deliveries.endpoint_id, deliveries.id,
         deliveries.event_type, deliveries.body
  FROM public.webhook_deliveries AS deliveries
  WHERE deliveries.id = p_delivery AND deliveries.merchant_id = v_merchant;
  RETURN v_id;
END
$$;

REVOKE ALL ON FUNCTION send_test_webhook(uuid), resend_webhook_delivery(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION send_test_webhook(uuid), resend_webhook_delivery(uuid) TO acme_app;

-- Down Migration

REVOKE EXECUTE ON FUNCTION send_test_webhook(uuid), resend_webhook_delivery(uuid) FROM acme_app;
DROP FUNCTION resend_webhook_delivery(uuid);
DROP FUNCTION send_test_webhook(uuid);
DROP TRIGGER outbox_events_enqueue_webhooks ON outbox_events;
DROP FUNCTION enqueue_webhook_deliveries();
DROP TABLE webhook_deliveries;
DROP TABLE webhook_endpoints;
DROP FUNCTION webhook_deliveries_guard();
DROP FUNCTION webhook_endpoints_secret_version();
DROP FUNCTION webhook_endpoints_limit();
