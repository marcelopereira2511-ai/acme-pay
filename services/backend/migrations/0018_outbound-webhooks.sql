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
--   * The worker role reads every endpoint's address and every due delivery, and records the
--     outcome of an attempt in six columns. It sends, nobody else does: every request to a
--     merchant's address is made by the worker, through one function (deliveries/sender.ts).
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

ALTER TABLE webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_endpoints FORCE ROW LEVEL SECURITY;
ALTER TABLE webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_deliveries FORCE ROW LEVEL SECURITY;

-- At most five endpoints a merchant. Two people adding at once are made to take turns, or both
-- would see four and add a fifth and a sixth.
CREATE FUNCTION webhook_endpoints_limit() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.merchant_id::text, 2));
  IF (SELECT count(*) FROM webhook_endpoints WHERE merchant_id = NEW.merchant_id) >= 5 THEN
    RAISE EXCEPTION 'merchant % already has five webhook endpoints', NEW.merchant_id
      USING ERRCODE = 'WE409';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER webhook_endpoints_limit BEFORE INSERT ON webhook_endpoints
  FOR EACH ROW EXECUTE FUNCTION webhook_endpoints_limit();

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

-- The worker: every endpoint's address and every delivery (it sends for every merchant, as the
-- inbox is worked across merchants), and the outcome of an attempt. Not the endpoint's other
-- columns, and not a delivery's body or event.
CREATE POLICY webhook_endpoints_system_select ON webhook_endpoints FOR SELECT TO acme_system
  USING (true);
CREATE POLICY webhook_deliveries_system_select ON webhook_deliveries FOR SELECT TO acme_system
  USING (true);
CREATE POLICY webhook_deliveries_system_update ON webhook_deliveries FOR UPDATE TO acme_system
  USING (true) WITH CHECK (true);

GRANT SELECT (id, merchant_id, url, secret_version, enabled) ON webhook_endpoints TO acme_system;
GRANT SELECT ON webhook_deliveries TO acme_system;
GRANT UPDATE (status, attempts, next_attempt_at, last_status, last_failure, delivered_at)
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
CREATE POLICY webhook_endpoints_definer_select ON webhook_endpoints FOR SELECT TO CURRENT_USER
  USING (true);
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
  INSERT INTO public.webhook_deliveries (merchant_id, endpoint_id, outbox_event_id, event_type, body)
  SELECT NEW.merchant_id, endpoints.id, NEW.id, NEW.event_type,
         jsonb_build_object(
           'id', 'evt_' || NEW.id,
           'type', NEW.event_type,
           'created_at', NEW.created_at,
           'data', NEW.payload
         )::text
  FROM public.webhook_endpoints AS endpoints
  WHERE endpoints.merchant_id = NEW.merchant_id AND endpoints.enabled;
  RETURN NULL;
END
$$;

CREATE TRIGGER outbox_events_enqueue_webhooks AFTER INSERT ON outbox_events
  FOR EACH ROW EXECUTE FUNCTION enqueue_webhook_deliveries();

-- A test send and a resend: rows written for the caller, for its own merchant's endpoint or
-- delivery only. The API role has no right to insert a delivery, so these are the only ways a
-- person makes one. Each refuses with a code of its own, so the route can answer 404 and not
-- take a constraint of another table for it.
CREATE FUNCTION send_test_webhook(p_endpoint uuid) RETURNS uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  v_merchant uuid := public.app_current_merchant_id();
  v_id uuid := gen_random_uuid();
BEGIN
  IF v_merchant IS NULL THEN
    RAISE EXCEPTION 'no merchant selected' USING ERRCODE = 'WE404';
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
  IF NOT FOUND THEN
    RAISE EXCEPTION 'endpoint % not found', p_endpoint USING ERRCODE = 'WE404';
  END IF;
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
BEGIN
  IF v_merchant IS NULL THEN
    RAISE EXCEPTION 'no merchant selected' USING ERRCODE = 'WD404';
  END IF;
  INSERT INTO public.webhook_deliveries (id, merchant_id, endpoint_id, resent_from, event_type, body)
  SELECT v_id, deliveries.merchant_id, deliveries.endpoint_id, deliveries.id,
         deliveries.event_type, deliveries.body
  FROM public.webhook_deliveries AS deliveries
  WHERE deliveries.id = p_delivery AND deliveries.merchant_id = v_merchant;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'delivery % not found', p_delivery USING ERRCODE = 'WD404';
  END IF;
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
DROP FUNCTION webhook_endpoints_limit();
