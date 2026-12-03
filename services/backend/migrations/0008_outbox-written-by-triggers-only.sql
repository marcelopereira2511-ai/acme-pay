-- Up Migration

-- Threat model F11, before the warehouse trusts the outbox (phase 7). Until now the
-- two triggers that queue an event ran as the caller, so the API and the worker each
-- held a plain INSERT on outbox_events: a taken-over API could queue any event it
-- liked about its own merchant ("payment.paid" for a payment nobody paid). Now the
-- triggers run as the schema's owner and are the only way in: neither service role
-- may insert into the outbox at all. A payment event, which both roles may still
-- insert, is queued only if it records the payment's real current status by a step
-- its history allows; a refund event comes from the refund row itself. The merchant
-- is the one the caller's transaction names, which the caller chooses (D5): a
-- taken-over role can make real changes within its rights, and those are published
-- as what they are, but it can no longer publish a change that did not happen.

CREATE OR REPLACE FUNCTION enqueue_payment_event() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  current_status text;
  previous_status text;
BEGIN
  -- As the owner nothing is hidden, so the caller's merchant is checked here: an
  -- event only for the merchant the caller's own transaction is confined to.
  IF NEW.merchant_id IS DISTINCT FROM public.app_current_merchant_id() THEN
    RAISE EXCEPTION 'payment % is not in this transaction''s merchant, its event cannot be queued',
      NEW.payment_id
      USING ERRCODE = 'check_violation';
  END IF;
  -- A payment event is believed downstream, and payment_events itself takes a plain
  -- INSERT from both service roles. So the event must be the record of a change
  -- that really happened: the payment is now in the event's status, and the event
  -- continues the payment's own history by a step the state machine allows.
  SELECT payments.status INTO current_status
  FROM public.payments
  WHERE payments.id = NEW.payment_id AND payments.merchant_id = NEW.merchant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment % is not visible, its event cannot be queued', NEW.payment_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF current_status IS DISTINCT FROM NEW.to_status THEN
    RAISE EXCEPTION 'payment % is %, not %: the event records no change', NEW.payment_id,
      current_status, NEW.to_status
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT events.to_status INTO previous_status
  FROM public.payment_events AS events
  WHERE events.payment_id = NEW.payment_id AND events.id < NEW.id
  ORDER BY events.id DESC
  LIMIT 1;
  IF previous_status IS DISTINCT FROM NEW.from_status
     OR (NEW.from_status IS NULL AND NEW.to_status <> 'created')
     OR (NEW.from_status IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.payment_status_transitions AS allowed
       WHERE allowed.from_status = NEW.from_status AND allowed.to_status = NEW.to_status)) THEN
    RAISE EXCEPTION 'payment % cannot have the event % to %', NEW.payment_id,
      coalesce(NEW.from_status, 'none'), NEW.to_status
      USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.outbox_events (merchant_id, event_type, aggregate_type, aggregate_id, payload)
  SELECT NEW.merchant_id, 'payment.' || NEW.to_status, 'payment', NEW.payment_id,
         jsonb_build_object(
           'payment_id', payments.id,
           'merchant_id', payments.merchant_id,
           'from_status', NEW.from_status,
           'to_status', NEW.to_status,
           'amount_minor', payments.amount_minor,
           'currency', payments.currency,
           'source', NEW.source,
           'occurred_at', NEW.occurred_at
         )
  FROM public.payments
  WHERE payments.id = NEW.payment_id AND payments.merchant_id = NEW.merchant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment % is not visible, its event cannot be queued', NEW.payment_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION enqueue_refund_event() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NULL;
  END IF;
  IF NEW.merchant_id IS DISTINCT FROM public.app_current_merchant_id() THEN
    RAISE EXCEPTION 'refund % is not in this transaction''s merchant, its event cannot be queued',
      NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.outbox_events (merchant_id, event_type, aggregate_type, aggregate_id, payload)
  VALUES (
    NEW.merchant_id, 'refund.' || NEW.status, 'refund', NEW.id,
    jsonb_build_object(
      'refund_id', NEW.id,
      'payment_id', NEW.payment_id,
      'merchant_id', NEW.merchant_id,
      'status', NEW.status,
      'amount_minor', NEW.amount_minor,
      'currency', NEW.currency,
      'occurred_at', now()
    )
  );
  RETURN NULL;
END
$$;

-- Only these functions may write the outbox and read a payment for its payload. The
-- owner is held back by row-level security where the table forces it (outbox_events
-- and payments do), unless it is a superuser, which a managed database's migrator is
-- not (ADR 0010); these policies are what lets the functions work there.
CREATE POLICY outbox_events_definer_insert ON outbox_events FOR INSERT TO CURRENT_USER
  WITH CHECK (true);
CREATE POLICY payments_definer_select ON payments FOR SELECT TO CURRENT_USER
  USING (true);
CREATE POLICY payment_events_definer_select ON payment_events FOR SELECT TO CURRENT_USER
  USING (true);

DROP POLICY outbox_events_insert ON outbox_events;
DROP POLICY outbox_events_system_insert ON outbox_events;
REVOKE INSERT ON outbox_events FROM acme_app, acme_system;

-- Down Migration

GRANT INSERT ON outbox_events TO acme_app, acme_system;
CREATE POLICY outbox_events_system_insert ON outbox_events FOR INSERT TO acme_system
  WITH CHECK (merchant_id = app_current_merchant_id());
CREATE POLICY outbox_events_insert ON outbox_events FOR INSERT TO acme_app
  WITH CHECK (merchant_id = app_current_merchant_id());

DROP POLICY payment_events_definer_select ON payment_events;
DROP POLICY payments_definer_select ON payments;
DROP POLICY outbox_events_definer_insert ON outbox_events;

CREATE OR REPLACE FUNCTION enqueue_payment_event() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY INVOKER
  AS $$
BEGIN
  INSERT INTO outbox_events (merchant_id, event_type, aggregate_type, aggregate_id, payload)
  SELECT NEW.merchant_id, 'payment.' || NEW.to_status, 'payment', NEW.payment_id,
         jsonb_build_object(
           'payment_id', payments.id,
           'merchant_id', payments.merchant_id,
           'from_status', NEW.from_status,
           'to_status', NEW.to_status,
           'amount_minor', payments.amount_minor,
           'currency', payments.currency,
           'source', NEW.source,
           'occurred_at', NEW.occurred_at
         )
  FROM payments
  WHERE payments.id = NEW.payment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment % is not visible, its event cannot be queued', NEW.payment_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION enqueue_refund_event() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY INVOKER
  AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NULL;
  END IF;
  INSERT INTO outbox_events (merchant_id, event_type, aggregate_type, aggregate_id, payload)
  VALUES (
    NEW.merchant_id, 'refund.' || NEW.status, 'refund', NEW.id,
    jsonb_build_object(
      'refund_id', NEW.id,
      'payment_id', NEW.payment_id,
      'merchant_id', NEW.merchant_id,
      'status', NEW.status,
      'amount_minor', NEW.amount_minor,
      'currency', NEW.currency,
      'occurred_at', now()
    )
  );
  RETURN NULL;
END
$$;
