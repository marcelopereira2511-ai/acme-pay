-- Up Migration

-- Two more roles, for the services that act without a signed-in user, neither
-- owning anything nor able to bypass row-level security (ADR 0010).
--
-- acme_webhook is the internet-facing receiver. It may only add a notification
-- to the inbox and count a repeat; it cannot read or change a payment, a
-- refund, the ledger or the outbox. A flaw in the receiver therefore cannot
-- move money, whatever merchant it names.
--
-- acme_system is the worker. It reads payments and refunds across merchants,
-- because reconciliation sweeps all of them, and writes a merchant's data only
-- inside the merchant selected for the transaction.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'acme_webhook') THEN
    CREATE ROLE acme_webhook NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'acme_system') THEN
    CREATE ROLE acme_system NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO acme_webhook, acme_system;

-- 'webhook' tells a provider notification apart from a manual refresh.
ALTER TABLE payment_events DROP CONSTRAINT payment_events_source_check;
ALTER TABLE payment_events ADD CONSTRAINT payment_events_source_check
  CHECK (source IN ('api', 'provider', 'webhook', 'reconciliation'));

-- Refunds. A payment stays 'paid' when it is refunded: a refund is its own
-- record with its own life, and one payment may have several (ADR 0011).
CREATE TABLE refunds (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id        uuid NOT NULL REFERENCES merchants (id),
  payment_id         uuid NOT NULL,
  provider_refund_id text UNIQUE,
  amount_minor       integer NOT NULL CHECK (amount_minor > 0),
  currency           text NOT NULL CHECK (currency IN ('EUR')),
  reason             text CHECK (reason IN ('duplicate', 'fraudulent', 'requested_by_customer')),
  -- created: exists here, the provider has not confirmed it yet.
  -- pending: the provider accepted it, the money has not moved yet.
  status             text NOT NULL DEFAULT 'created'
    CHECK (status IN ('created', 'pending', 'succeeded', 'failed')),
  -- The client's Idempotency-Key: the same key never makes a second refund.
  idempotency_key    text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 255),
  -- Pseudonymous id of who asked for it, as in the audit log.
  created_by         uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, idempotency_key),
  UNIQUE (id, merchant_id),
  FOREIGN KEY (payment_id, merchant_id) REFERENCES payments (id, merchant_id)
);

CREATE INDEX refunds_payment_idx ON refunds (payment_id, created_at, id);
CREATE INDEX refunds_unsettled_idx ON refunds (created_at) WHERE status IN ('created', 'pending');

-- A refund starts as 'created', is for a paid payment, and all refunds of a
-- payment that have not failed never add up to more than the payment. The
-- payment row is locked first, so two refunds asked for at the same moment
-- are checked one after the other and cannot both fit in the same remainder.
CREATE FUNCTION enforce_refund_insert() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  payment  record;
  reserved bigint;
BEGIN
  IF NEW.status <> 'created' OR NEW.provider_refund_id IS NOT NULL THEN
    RAISE EXCEPTION 'a refund starts as created, without a provider id'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT status, amount_minor, currency INTO payment
  FROM payments
  WHERE id = NEW.payment_id AND merchant_id = NEW.merchant_id
  FOR UPDATE;

  IF NOT FOUND OR payment.status <> 'paid' THEN
    RAISE EXCEPTION 'only a paid payment can be refunded'
      USING ERRCODE = 'check_violation';
  END IF;
  IF payment.currency <> NEW.currency THEN
    RAISE EXCEPTION 'a refund is in the currency of its payment'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT coalesce(sum(amount_minor), 0) INTO reserved
  FROM refunds
  WHERE payment_id = NEW.payment_id AND status <> 'failed';

  IF reserved + NEW.amount_minor > payment.amount_minor THEN
    RAISE EXCEPTION 'refunds of payment % would exceed its amount: % already, % more, of %',
      NEW.payment_id, reserved, NEW.amount_minor, payment.amount_minor
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER refunds_enforce_insert BEFORE INSERT ON refunds
  FOR EACH ROW EXECUTE FUNCTION enforce_refund_insert();

CREATE FUNCTION enforce_refund_update() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
    (OLD.status = 'created' AND NEW.status IN ('pending', 'succeeded', 'failed'))
    OR (OLD.status = 'pending' AND NEW.status IN ('succeeded', 'failed'))
  ) THEN
    RAISE EXCEPTION 'refund status cannot go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.provider_refund_id IS NOT NULL
     AND NEW.provider_refund_id IS DISTINCT FROM OLD.provider_refund_id THEN
    RAISE EXCEPTION 'provider refund id of refund % cannot change once set', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IN ('pending', 'succeeded') AND NEW.provider_refund_id IS NULL THEN
    RAISE EXCEPTION 'refund % cannot be % without a provider id', OLD.id, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

CREATE TRIGGER refunds_enforce_update BEFORE UPDATE ON refunds
  FOR EACH ROW EXECUTE FUNCTION enforce_refund_update();

-- The ledger learns a second kind of transaction. A refund that succeeded
-- undoes part of the capture: we owe the merchant less (debit
-- merchant_balance) and the provider owes us less (credit provider_receivable).
ALTER TABLE ledger_transactions ADD COLUMN refund_id uuid;
ALTER TABLE ledger_transactions DROP CONSTRAINT ledger_transactions_kind_check;
ALTER TABLE ledger_transactions ADD CONSTRAINT ledger_transactions_kind_check
  CHECK (kind IN ('payment_captured', 'payment_refunded'));
ALTER TABLE ledger_transactions ADD CONSTRAINT ledger_transactions_refund_check
  CHECK ((kind = 'payment_refunded') = (refund_id IS NOT NULL));
ALTER TABLE ledger_transactions ADD CONSTRAINT ledger_transactions_refund_fkey
  FOREIGN KEY (refund_id, merchant_id) REFERENCES refunds (id, merchant_id);

-- Still one capture per payment, and now one ledger transaction per refund.
-- The old constraint allowed one transaction per (payment, kind), which would
-- have refused the second partial refund of a payment.
ALTER TABLE ledger_transactions DROP CONSTRAINT ledger_transactions_payment_id_kind_key;
CREATE UNIQUE INDEX ledger_transactions_one_capture_idx
  ON ledger_transactions (payment_id) WHERE kind = 'payment_captured';
ALTER TABLE ledger_transactions ADD CONSTRAINT ledger_transactions_refund_id_key UNIQUE (refund_id);

CREATE OR REPLACE FUNCTION assert_ledger_transaction_balanced() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  checked_id     uuid;
  debits         bigint;
  credits        bigint;
  captured       record;
  refunded       record;
BEGIN
  IF TG_TABLE_NAME = 'ledger_transactions' THEN
    checked_id := NEW.id;
  ELSE
    checked_id := NEW.transaction_id;
  END IF;

  SELECT coalesce(sum(amount_minor) FILTER (WHERE direction = 'debit'), 0),
         coalesce(sum(amount_minor) FILTER (WHERE direction = 'credit'), 0)
  INTO debits, credits
  FROM ledger_entries
  WHERE transaction_id = checked_id;

  IF debits = 0 OR debits <> credits THEN
    RAISE EXCEPTION 'ledger transaction % does not balance: debits %, credits %',
      checked_id, debits, credits
      USING ERRCODE = 'check_violation';
  END IF;

  -- A capture must be for a payment that is paid, and for exactly its amount.
  SELECT payments.status, payments.amount_minor
  INTO captured
  FROM ledger_transactions
  JOIN payments ON payments.id = ledger_transactions.payment_id
  WHERE ledger_transactions.id = checked_id
    AND ledger_transactions.kind = 'payment_captured';

  IF FOUND AND (captured.status <> 'paid' OR captured.amount_minor <> debits) THEN
    RAISE EXCEPTION 'ledger transaction % does not match its payment: status %, amount %, debits %',
      checked_id, captured.status, captured.amount_minor, debits
      USING ERRCODE = 'check_violation';
  END IF;

  -- A refund transaction must be for a refund that succeeded, of the same
  -- payment, and for exactly its amount.
  SELECT refunds.status, refunds.amount_minor,
         refunds.payment_id = ledger_transactions.payment_id AS same_payment
  INTO refunded
  FROM ledger_transactions
  JOIN refunds ON refunds.id = ledger_transactions.refund_id
  WHERE ledger_transactions.id = checked_id
    AND ledger_transactions.kind = 'payment_refunded';

  IF FOUND AND (refunded.status <> 'succeeded' OR refunded.amount_minor <> debits
                OR NOT refunded.same_payment) THEN
    RAISE EXCEPTION 'ledger transaction % does not match its refund: status %, amount %, debits %',
      checked_id, refunded.status, refunded.amount_minor, debits
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;

-- The other direction: a refund cannot be committed as succeeded without its
-- ledger transaction.
CREATE FUNCTION assert_succeeded_refund_is_booked() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM ledger_transactions
    WHERE refund_id = NEW.id AND kind = 'payment_refunded'
  ) THEN
    RAISE EXCEPTION 'refund % succeeded but has no ledger transaction', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER refunds_succeeded_is_booked
  AFTER UPDATE ON refunds
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.status = 'succeeded' AND OLD.status IS DISTINCT FROM 'succeeded')
  EXECUTE FUNCTION assert_succeeded_refund_is_booked();

-- Inbox: every provider notification that passed the signature check, once.
-- The provider's event id is the key: a notification delivered again is
-- counted on the row it already has and never processed a second time.
CREATE TABLE webhook_inbox (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider_event_id   text NOT NULL UNIQUE CHECK (provider_event_id ~ '^evt_[A-Za-z0-9_]{1,250}$'),
  event_type          text NOT NULL CHECK (char_length(event_type) BETWEEN 1 AND 100),
  -- Only the fields this system acts on. The provider's full event can carry
  -- the customer's name, email and address; none of that is kept.
  payload             jsonb NOT NULL,
  provider_created_at timestamptz NOT NULL,
  -- received: waiting for the worker. processed: handled. ignored: nothing to
  -- do (an event type we do not act on, or a payment we do not know).
  -- failed: gave up after the last attempt; needs a person.
  status              text NOT NULL DEFAULT 'received'
    CHECK (status IN ('received', 'processed', 'ignored', 'failed')),
  outcome             text CHECK (char_length(outcome) BETWEEN 1 AND 100),
  attempts            integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at     timestamptz NOT NULL DEFAULT now(),
  last_error          text CHECK (char_length(last_error) <= 500),
  duplicate_count     integer NOT NULL DEFAULT 0 CHECK (duplicate_count >= 0),
  -- Unknown on arrival; set when the worker finds the payment.
  merchant_id         uuid REFERENCES merchants (id),
  payment_id          uuid,
  received_at         timestamptz NOT NULL DEFAULT now(),
  last_received_at    timestamptz NOT NULL DEFAULT now(),
  processed_at        timestamptz
);

CREATE INDEX webhook_inbox_due_idx ON webhook_inbox (next_attempt_at, id) WHERE status = 'received';
CREATE INDEX webhook_inbox_merchant_idx ON webhook_inbox (merchant_id, id DESC);

-- Outbox: what happened, waiting to be published. Rows are written by the
-- triggers below, in the transaction that made the change, so there is never
-- a change without its event nor an event for a change that was rolled back.
CREATE TABLE outbox_events (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  merchant_id     uuid NOT NULL REFERENCES merchants (id),
  event_type      text NOT NULL CHECK (char_length(event_type) BETWEEN 1 AND 100),
  aggregate_type  text NOT NULL CHECK (aggregate_type IN ('payment', 'refund')),
  aggregate_id    uuid NOT NULL,
  payload         jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  published_at    timestamptz,
  attempts        integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error      text CHECK (char_length(last_error) <= 500)
);

CREATE INDEX outbox_events_unpublished_idx ON outbox_events (id) WHERE published_at IS NULL;

CREATE FUNCTION enqueue_payment_event() RETURNS trigger
  LANGUAGE plpgsql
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
  -- Row-level security hides the payment when no merchant, or the wrong one,
  -- is selected. Losing the event silently would be worse than failing.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment % is not visible, its event cannot be queued', NEW.payment_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER payment_events_enqueue AFTER INSERT ON payment_events
  FOR EACH ROW EXECUTE FUNCTION enqueue_payment_event();

CREATE FUNCTION enqueue_refund_event() RETURNS trigger
  LANGUAGE plpgsql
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

CREATE TRIGGER refunds_enqueue AFTER INSERT OR UPDATE ON refunds
  FOR EACH ROW EXECUTE FUNCTION enqueue_refund_event();

-- Row-level security.
ALTER TABLE refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE refunds FORCE ROW LEVEL SECURITY;
ALTER TABLE webhook_inbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_inbox FORCE ROW LEVEL SECURITY;
ALTER TABLE outbox_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox_events FORCE ROW LEVEL SECURITY;

-- The API role: its merchant's refunds, and its merchant's inbox rows for the
-- dashboard (read only, without last_error, which holds raw exception text).
CREATE POLICY refunds_select ON refunds FOR SELECT TO acme_app
  USING (merchant_id = app_current_merchant_id());
CREATE POLICY refunds_insert ON refunds FOR INSERT TO acme_app
  WITH CHECK (merchant_id = app_current_merchant_id());
CREATE POLICY refunds_update ON refunds FOR UPDATE TO acme_app
  USING (merchant_id = app_current_merchant_id())
  WITH CHECK (merchant_id = app_current_merchant_id());

CREATE POLICY webhook_inbox_select ON webhook_inbox FOR SELECT TO acme_app
  USING (merchant_id = app_current_merchant_id());

-- The API adds to the outbox only as a side effect of its own payment and
-- refund writes, through the triggers below, which run as the caller. Postgres
-- cannot limit a grant to "from a trigger", so the grant is a plain INSERT;
-- the policy keeps it to the caller's own merchant. A compromised API could
-- thus forge an event about its own merchant (never another's). Closing that
-- means moving the triggers to a definer role before the first consumer trusts
-- the outbox (phase 7); recorded in ADR 0012.
CREATE POLICY outbox_events_insert ON outbox_events FOR INSERT TO acme_app
  WITH CHECK (merchant_id = app_current_merchant_id());

GRANT SELECT, INSERT ON refunds TO acme_app;
GRANT UPDATE (status, provider_refund_id) ON refunds TO acme_app;
-- Not last_error, and not payload or next_attempt_at: the dashboard needs none
-- of them, and last_error can carry internal detail from a failed event.
GRANT SELECT (id, provider_event_id, event_type, status, outcome, attempts,
              duplicate_count, merchant_id, payment_id, provider_created_at,
              received_at, last_received_at, processed_at)
  ON webhook_inbox TO acme_app;
GRANT INSERT ON outbox_events TO acme_app;

-- The webhook receiver: insert a notification, count a repeat, nothing else.
CREATE POLICY webhook_inbox_receiver_insert ON webhook_inbox FOR INSERT TO acme_webhook
  WITH CHECK (true);
CREATE POLICY webhook_inbox_receiver_update ON webhook_inbox FOR UPDATE TO acme_webhook
  USING (true) WITH CHECK (true);
CREATE POLICY webhook_inbox_receiver_select ON webhook_inbox FOR SELECT TO acme_webhook
  USING (true);

GRANT INSERT (provider_event_id, event_type, payload, provider_created_at)
  ON webhook_inbox TO acme_webhook;
GRANT UPDATE (duplicate_count, last_received_at) ON webhook_inbox TO acme_webhook;
-- provider_event_id to match the conflicting row on a repeat, duplicate_count
-- to increment and return it. Nothing else of the row is readable.
GRANT SELECT (provider_event_id, duplicate_count) ON webhook_inbox TO acme_webhook;

-- The system role. The two queues are its own. Of a merchant's data it reads
-- payments and refunds across merchants, to find which merchant a
-- notification belongs to and what is overdue, and writes only inside the
-- merchant selected for the transaction.
CREATE POLICY webhook_inbox_system_select ON webhook_inbox FOR SELECT TO acme_system USING (true);
CREATE POLICY webhook_inbox_system_insert ON webhook_inbox FOR INSERT TO acme_system WITH CHECK (true);
CREATE POLICY webhook_inbox_system_update ON webhook_inbox FOR UPDATE TO acme_system
  USING (true) WITH CHECK (true);

CREATE POLICY outbox_events_system_select ON outbox_events FOR SELECT TO acme_system USING (true);
CREATE POLICY outbox_events_system_insert ON outbox_events FOR INSERT TO acme_system
  WITH CHECK (merchant_id = app_current_merchant_id());
CREATE POLICY outbox_events_system_update ON outbox_events FOR UPDATE TO acme_system
  USING (true) WITH CHECK (true);

CREATE POLICY payments_system_select ON payments FOR SELECT TO acme_system USING (true);
CREATE POLICY payments_system_update ON payments FOR UPDATE TO acme_system
  USING (merchant_id = app_current_merchant_id())
  WITH CHECK (merchant_id = app_current_merchant_id());

CREATE POLICY refunds_system_select ON refunds FOR SELECT TO acme_system USING (true);
CREATE POLICY refunds_system_update ON refunds FOR UPDATE TO acme_system
  USING (merchant_id = app_current_merchant_id())
  WITH CHECK (merchant_id = app_current_merchant_id());

CREATE POLICY payment_events_system_insert ON payment_events FOR INSERT TO acme_system
  WITH CHECK (merchant_id = app_current_merchant_id());

CREATE POLICY ledger_accounts_system_select ON ledger_accounts FOR SELECT TO acme_system
  USING (merchant_id = app_current_merchant_id());
CREATE POLICY ledger_accounts_system_insert ON ledger_accounts FOR INSERT TO acme_system
  WITH CHECK (merchant_id = app_current_merchant_id());
CREATE POLICY ledger_transactions_system_select ON ledger_transactions FOR SELECT TO acme_system
  USING (merchant_id = app_current_merchant_id());
CREATE POLICY ledger_transactions_system_insert ON ledger_transactions FOR INSERT TO acme_system
  WITH CHECK (merchant_id = app_current_merchant_id());
CREATE POLICY ledger_entries_system_select ON ledger_entries FOR SELECT TO acme_system
  USING (merchant_id = app_current_merchant_id());
CREATE POLICY ledger_entries_system_insert ON ledger_entries FOR INSERT TO acme_system
  WITH CHECK (merchant_id = app_current_merchant_id());

GRANT SELECT, INSERT ON webhook_inbox TO acme_system;
GRANT UPDATE (status, outcome, attempts, next_attempt_at, last_error, duplicate_count,
              merchant_id, payment_id, last_received_at, processed_at)
  ON webhook_inbox TO acme_system;
GRANT SELECT, INSERT ON outbox_events TO acme_system;
GRANT UPDATE (published_at, attempts, next_attempt_at, last_error) ON outbox_events TO acme_system;
-- No provider id, checkout address or amount: the system role only moves a
-- payment or a refund along its states.
GRANT SELECT ON payments, refunds, payment_status_transitions TO acme_system;
GRANT UPDATE (status, version) ON payments TO acme_system;
GRANT UPDATE (status, provider_refund_id) ON refunds TO acme_system;
GRANT INSERT ON payment_events TO acme_system;
GRANT SELECT, INSERT ON ledger_accounts, ledger_transactions, ledger_entries TO acme_system;

-- Down Migration

DROP TRIGGER refunds_enqueue ON refunds;
DROP TRIGGER payment_events_enqueue ON payment_events;
DROP FUNCTION enqueue_refund_event();
DROP FUNCTION enqueue_payment_event();
DROP TABLE outbox_events;
DROP TABLE webhook_inbox;

DROP POLICY ledger_entries_system_insert ON ledger_entries;
DROP POLICY ledger_entries_system_select ON ledger_entries;
DROP POLICY ledger_transactions_system_insert ON ledger_transactions;
DROP POLICY ledger_transactions_system_select ON ledger_transactions;
DROP POLICY ledger_accounts_system_insert ON ledger_accounts;
DROP POLICY ledger_accounts_system_select ON ledger_accounts;
DROP POLICY payment_events_system_insert ON payment_events;
DROP POLICY payments_system_update ON payments;
DROP POLICY payments_system_select ON payments;

-- This reversal narrows the ledger back to captures only. It fails, on
-- purpose, if any refund is booked: the UNIQUE (payment_id, kind) below cannot
-- hold once a payment has more than one refund transaction, and the
-- payment_captured-only CHECK further down rejects any payment_refunded row.
-- Likewise the payment_events source revert at the end fails while any
-- 'webhook' event exists. Down is only for an empty or captures-only database.
DROP INDEX ledger_transactions_one_capture_idx;
ALTER TABLE ledger_transactions ADD CONSTRAINT ledger_transactions_payment_id_kind_key
  UNIQUE (payment_id, kind);
ALTER TABLE ledger_transactions DROP CONSTRAINT ledger_transactions_refund_id_key;
ALTER TABLE ledger_transactions DROP CONSTRAINT ledger_transactions_refund_fkey;
ALTER TABLE ledger_transactions DROP CONSTRAINT ledger_transactions_refund_check;
ALTER TABLE ledger_transactions DROP CONSTRAINT ledger_transactions_kind_check;
ALTER TABLE ledger_transactions ADD CONSTRAINT ledger_transactions_kind_check
  CHECK (kind IN ('payment_captured'));
ALTER TABLE ledger_transactions DROP COLUMN refund_id;

CREATE OR REPLACE FUNCTION assert_ledger_transaction_balanced() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  checked_id     uuid;
  debits         bigint;
  credits        bigint;
  captured       record;
BEGIN
  IF TG_TABLE_NAME = 'ledger_transactions' THEN
    checked_id := NEW.id;
  ELSE
    checked_id := NEW.transaction_id;
  END IF;

  SELECT coalesce(sum(amount_minor) FILTER (WHERE direction = 'debit'), 0),
         coalesce(sum(amount_minor) FILTER (WHERE direction = 'credit'), 0)
  INTO debits, credits
  FROM ledger_entries
  WHERE transaction_id = checked_id;

  IF debits = 0 OR debits <> credits THEN
    RAISE EXCEPTION 'ledger transaction % does not balance: debits %, credits %',
      checked_id, debits, credits
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT payments.status, payments.amount_minor
  INTO captured
  FROM ledger_transactions
  JOIN payments ON payments.id = ledger_transactions.payment_id
  WHERE ledger_transactions.id = checked_id
    AND ledger_transactions.kind = 'payment_captured';

  IF FOUND AND (captured.status <> 'paid' OR captured.amount_minor <> debits) THEN
    RAISE EXCEPTION 'ledger transaction % does not match its payment: status %, amount %, debits %',
      checked_id, captured.status, captured.amount_minor, debits
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;

DROP TABLE refunds;
DROP FUNCTION assert_succeeded_refund_is_booked();
DROP FUNCTION enforce_refund_update();
DROP FUNCTION enforce_refund_insert();

ALTER TABLE payment_events DROP CONSTRAINT payment_events_source_check;
ALTER TABLE payment_events ADD CONSTRAINT payment_events_source_check
  CHECK (source IN ('api', 'provider', 'reconciliation'));

-- The webhook_inbox and outbox_events tables are dropped above, which takes
-- their policies and column grants for both roles with them.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM acme_system, acme_webhook;
REVOKE USAGE ON SCHEMA public FROM acme_system, acme_webhook;
DROP ROLE acme_system;
DROP ROLE acme_webhook;
