-- Up Migration

-- Money is always an integer number of minor units (cents). Never a float.
CREATE TABLE payments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id         uuid NOT NULL REFERENCES merchants (id),
  provider_payment_id text UNIQUE,
  amount_minor        integer NOT NULL CHECK (amount_minor > 0),
  currency            text NOT NULL CHECK (currency IN ('EUR')),
  description         text NOT NULL CHECK (char_length(description) BETWEEN 1 AND 255),
  status              text NOT NULL DEFAULT 'created'
    CHECK (status IN ('created', 'open', 'pending', 'authorized', 'paid', 'failed', 'canceled', 'expired')),
  checkout_url        text,
  -- Optimistic concurrency: every update must carry the version it read.
  version             integer NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  -- Lets other tables reference a payment together with its merchant, so a
  -- row can never point at a payment of a different merchant.
  UNIQUE (id, merchant_id)
);

CREATE INDEX payments_merchant_created_idx ON payments (merchant_id, created_at DESC, id DESC);

-- The state machine, as data. 'created' is local only: the payment exists
-- here but the provider has not confirmed it yet.
CREATE TABLE payment_status_transitions (
  from_status text NOT NULL,
  to_status   text NOT NULL,
  PRIMARY KEY (from_status, to_status)
);

INSERT INTO payment_status_transitions (from_status, to_status) VALUES
  ('created', 'open'), ('created', 'failed'),
  ('open', 'pending'), ('open', 'authorized'), ('open', 'paid'),
  ('open', 'failed'), ('open', 'canceled'), ('open', 'expired'),
  ('pending', 'authorized'), ('pending', 'paid'),
  ('pending', 'failed'), ('pending', 'canceled'), ('pending', 'expired'),
  ('authorized', 'paid'), ('authorized', 'failed'),
  ('authorized', 'canceled'), ('authorized', 'expired');

-- Enforced here, not only in the API: no code path, present or future, can
-- move a payment along an edge that is not in the table, or skip the version.
CREATE FUNCTION enforce_payment_update() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT EXISTS (
    SELECT 1 FROM payment_status_transitions
    WHERE from_status = OLD.status AND to_status = NEW.status
  ) THEN
    RAISE EXCEPTION 'payment status cannot go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.provider_payment_id IS NOT NULL
     AND NEW.provider_payment_id IS DISTINCT FROM OLD.provider_payment_id THEN
    RAISE EXCEPTION 'provider payment id of payment % cannot change once set', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'payment version must increase by one, from % to %', OLD.version, NEW.version
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

CREATE TRIGGER payments_enforce_update BEFORE UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION enforce_payment_update();

-- Insert-only history of every status change.
CREATE TABLE payment_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  payment_id  uuid NOT NULL,
  merchant_id uuid NOT NULL,
  from_status text,
  to_status   text NOT NULL,
  source      text NOT NULL CHECK (source IN ('api', 'provider', 'reconciliation')),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (payment_id, merchant_id) REFERENCES payments (id, merchant_id)
);

CREATE INDEX payment_events_payment_idx ON payment_events (payment_id, id);

-- Double-entry ledger. Insert-only: a correction is a new transaction.
CREATE TABLE ledger_accounts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants (id),
  -- provider_receivable: what the payment provider owes us (asset).
  -- merchant_balance: what we owe the merchant (liability).
  type        text NOT NULL CHECK (type IN ('provider_receivable', 'merchant_balance')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, type),
  UNIQUE (id, merchant_id)
);

CREATE TABLE ledger_transactions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL,
  payment_id  uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('payment_captured')),
  currency    text NOT NULL CHECK (currency IN ('EUR')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  -- A payment is captured at most once, whatever the API does.
  UNIQUE (payment_id, kind),
  UNIQUE (id, merchant_id),
  FOREIGN KEY (payment_id, merchant_id) REFERENCES payments (id, merchant_id)
);

CREATE TABLE ledger_entries (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transaction_id uuid NOT NULL,
  merchant_id    uuid NOT NULL,
  account_id     uuid NOT NULL,
  direction      text NOT NULL CHECK (direction IN ('debit', 'credit')),
  amount_minor   integer NOT NULL CHECK (amount_minor > 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (transaction_id, merchant_id) REFERENCES ledger_transactions (id, merchant_id),
  FOREIGN KEY (account_id, merchant_id) REFERENCES ledger_accounts (id, merchant_id)
);

CREATE INDEX ledger_entries_transaction_idx ON ledger_entries (transaction_id);

-- Every ledger transaction must balance: debits equal credits, and there is
-- at least one of each. Checked at COMMIT, once all entries are in. A plain
-- CHECK cannot do this because it only sees one row.
CREATE FUNCTION assert_ledger_transaction_balanced() RETURNS trigger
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
  RETURN NULL;
END
$$;

-- The other direction: a payment cannot be committed as paid without its
-- capture in the ledger.
CREATE FUNCTION assert_paid_payment_is_booked() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM ledger_transactions
    WHERE payment_id = NEW.id AND kind = 'payment_captured'
  ) THEN
    RAISE EXCEPTION 'payment % is paid but has no ledger transaction', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER payments_paid_is_booked
  AFTER UPDATE ON payments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.status = 'paid' AND OLD.status IS DISTINCT FROM 'paid')
  EXECUTE FUNCTION assert_paid_payment_is_booked();

CREATE CONSTRAINT TRIGGER ledger_transactions_balanced
  AFTER INSERT ON ledger_transactions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_ledger_transaction_balanced();

CREATE CONSTRAINT TRIGGER ledger_entries_balanced
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_ledger_transaction_balanced();

-- A client's Idempotency-Key, the hash of the request it came with and the
-- response that was returned. The same key with the same request replays the
-- response; with a different request it is an error.
CREATE TABLE idempotency_keys (
  merchant_id     uuid NOT NULL REFERENCES merchants (id),
  key             text NOT NULL CHECK (char_length(key) BETWEEN 1 AND 255),
  request_hash    text NOT NULL,
  status          text NOT NULL CHECK (status IN ('in_progress', 'completed')),
  resource_id     uuid,
  response_status integer,
  response_body   jsonb,
  -- Set while a request is being processed; cleared or expired afterwards.
  locked_at       timestamptz,
  -- Identifies the request that holds the key. A request that was slow enough
  -- to lose the key to a retry no longer matches and may not write the answer.
  lock_token      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, key)
);

-- Row-level security: every table is scoped to the selected merchant.
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_events FORCE ROW LEVEL SECURITY;
ALTER TABLE ledger_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE ledger_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_transactions FORCE ROW LEVEL SECURITY;
ALTER TABLE ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_entries FORCE ROW LEVEL SECURITY;
ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE idempotency_keys FORCE ROW LEVEL SECURITY;

CREATE POLICY payments_select ON payments FOR SELECT TO acme_app
  USING (merchant_id = app_current_merchant_id());
CREATE POLICY payments_insert ON payments FOR INSERT TO acme_app
  WITH CHECK (merchant_id = app_current_merchant_id());
CREATE POLICY payments_update ON payments FOR UPDATE TO acme_app
  USING (merchant_id = app_current_merchant_id())
  WITH CHECK (merchant_id = app_current_merchant_id());

CREATE POLICY payment_events_select ON payment_events FOR SELECT TO acme_app
  USING (merchant_id = app_current_merchant_id());
CREATE POLICY payment_events_insert ON payment_events FOR INSERT TO acme_app
  WITH CHECK (merchant_id = app_current_merchant_id());

CREATE POLICY ledger_accounts_select ON ledger_accounts FOR SELECT TO acme_app
  USING (merchant_id = app_current_merchant_id());
CREATE POLICY ledger_accounts_insert ON ledger_accounts FOR INSERT TO acme_app
  WITH CHECK (merchant_id = app_current_merchant_id());

CREATE POLICY ledger_transactions_select ON ledger_transactions FOR SELECT TO acme_app
  USING (merchant_id = app_current_merchant_id());
CREATE POLICY ledger_transactions_insert ON ledger_transactions FOR INSERT TO acme_app
  WITH CHECK (merchant_id = app_current_merchant_id());

CREATE POLICY ledger_entries_select ON ledger_entries FOR SELECT TO acme_app
  USING (merchant_id = app_current_merchant_id());
CREATE POLICY ledger_entries_insert ON ledger_entries FOR INSERT TO acme_app
  WITH CHECK (merchant_id = app_current_merchant_id());

CREATE POLICY idempotency_keys_select ON idempotency_keys FOR SELECT TO acme_app
  USING (merchant_id = app_current_merchant_id());
CREATE POLICY idempotency_keys_insert ON idempotency_keys FOR INSERT TO acme_app
  WITH CHECK (merchant_id = app_current_merchant_id());
CREATE POLICY idempotency_keys_update ON idempotency_keys FOR UPDATE TO acme_app
  USING (merchant_id = app_current_merchant_id())
  WITH CHECK (merchant_id = app_current_merchant_id());

-- Privileges. Amount, currency and merchant of a payment can never be
-- updated: the column list leaves them out. The ledger and the event history
-- have no UPDATE and no DELETE at all.
GRANT SELECT, INSERT ON payments TO acme_app;
GRANT UPDATE (status, provider_payment_id, checkout_url, version) ON payments TO acme_app;
GRANT SELECT ON payment_status_transitions TO acme_app;
GRANT SELECT, INSERT ON payment_events, ledger_accounts, ledger_transactions, ledger_entries TO acme_app;
GRANT SELECT, INSERT ON idempotency_keys TO acme_app;
GRANT UPDATE (status, resource_id, response_status, response_body, locked_at, lock_token) ON idempotency_keys TO acme_app;

-- Down Migration

DROP TABLE idempotency_keys;
DROP TABLE ledger_entries;
DROP TABLE ledger_transactions;
DROP TABLE ledger_accounts;
DROP TABLE payment_events;
DROP TABLE payments;
DROP TABLE payment_status_transitions;
DROP FUNCTION assert_paid_payment_is_booked();
DROP FUNCTION assert_ledger_transaction_balanced();
DROP FUNCTION enforce_payment_update();
