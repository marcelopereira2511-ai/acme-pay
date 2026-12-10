-- Up Migration

-- B6 (ADR 0044): the balance a merchant is owed, simulated payouts out of it, and the provider's
-- disputes, which take money back. All three are the ledger's: the balance is never stored, it is
-- the sum of the merchant_balance account, and every movement is a balanced ledger transaction
-- that the database refuses to commit without. Nothing here loosens what captures and refunds
-- already had to satisfy (0002, 0004): their checks are copied below unchanged.

-- Payouts are simulated: no money moves anywhere, the row and its ledger transaction are the whole
-- event. They settle at once, so there is no status. The table is insert-only for the API role;
-- an amount, a time or a merchant that is wrong is corrected by a new transaction, as in the
-- ledger. `created_by` is the pseudonymous id of the person who asked, as in `refunds`.
CREATE TABLE payouts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id     uuid NOT NULL REFERENCES merchants (id),
  amount_minor    integer NOT NULL CHECK (amount_minor > 0),
  currency        text NOT NULL CHECK (currency IN ('EUR')),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 255),
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, idempotency_key),
  UNIQUE (id, merchant_id)
);

CREATE INDEX payouts_merchant_idx ON payouts (merchant_id, created_at DESC, id DESC);

-- A payout cannot be for more than the merchant is owed. The advisory lock makes two payouts of
-- one merchant pass here one after the other, so the second reads the balance the first left (the
-- first's ledger entries are committed with it). Filtered by merchant explicitly: this must hold
-- for a role that row-level security does not confine as well. A dispute can still take the balance
-- below zero after this check, as it does at the provider: only a payout may not.
CREATE FUNCTION enforce_payout_insert() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  available bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('payout:' || NEW.merchant_id::text, 0));
  SELECT coalesce(sum(CASE entries.direction WHEN 'credit' THEN entries.amount_minor
                                             ELSE -entries.amount_minor END), 0)
  INTO available
  FROM ledger_entries AS entries
  JOIN ledger_accounts AS accounts ON accounts.id = entries.account_id
  WHERE entries.merchant_id = NEW.merchant_id AND accounts.type = 'merchant_balance';
  -- A payout of this same transaction that is not booked yet has already spent its part: its ledger
  -- transaction is written after the row, so the entries above do not show it.
  available := available - (
    SELECT coalesce(sum(payouts.amount_minor), 0)
    FROM payouts
    WHERE payouts.merchant_id = NEW.merchant_id
      AND NOT EXISTS (SELECT 1 FROM ledger_transactions WHERE ledger_transactions.payout_id = payouts.id)
  );
  IF NEW.amount_minor > available THEN
    RAISE EXCEPTION 'a payout of % is more than the balance of %', NEW.amount_minor, available
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER payouts_enforce_insert BEFORE INSERT ON payouts
  FOR EACH ROW EXECUTE FUNCTION enforce_payout_insert();

-- Disputes, as the provider reports them. Made and moved only by the worker, after it has asked
-- the provider (ADR 0018's rule), and only inside the merchant it works in. What the dispute is
-- about (payment, amount, provider id) never changes: the UPDATE grant leaves them out.
CREATE TABLE disputes (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id         uuid NOT NULL REFERENCES merchants (id),
  payment_id          uuid NOT NULL,
  provider_dispute_id text NOT NULL UNIQUE CHECK (provider_dispute_id ~ '^dp_[A-Za-z0-9_]{1,250}$'),
  amount_minor        integer NOT NULL CHECK (amount_minor > 0),
  currency            text NOT NULL CHECK (currency IN ('EUR')),
  -- The provider's word ('fraudulent', 'product_not_received', ...): shown, never acted on.
  reason              text NOT NULL CHECK (reason ~ '^[a-z_]{1,50}$'),
  -- warning_*: an inquiry, no money has moved. The others are disputes proper, and the funds are
  -- withdrawn from the first of them on. `charge_refunded` ends a dispute in the merchant's favour
  -- as `won` does.
  status              text NOT NULL CHECK (status IN (
    'warning_needs_response', 'warning_under_review', 'warning_closed',
    'needs_response', 'under_review', 'won', 'lost', 'charge_refunded'
  )),
  -- A moment, never 'infinity': the worker may write this column, and the list would fail on it.
  evidence_due_by     timestamptz CHECK (isfinite(evidence_due_by)),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, merchant_id),
  FOREIGN KEY (payment_id, merchant_id) REFERENCES payments (id, merchant_id)
);

CREATE INDEX disputes_merchant_idx ON disputes (merchant_id, created_at DESC, id DESC);
CREATE INDEX disputes_payment_idx ON disputes (payment_id);

-- Where a dispute can go. Forward only: a report that is not a step forward is old news (the
-- worker applies it as no change, as for payments and refunds), and a closed one is final.
CREATE FUNCTION dispute_status_rank(status text) RETURNS integer
  LANGUAGE sql IMMUTABLE
  AS $$
  SELECT CASE status
    WHEN 'warning_needs_response' THEN 0
    WHEN 'warning_under_review' THEN 1
    WHEN 'warning_closed' THEN 2
    WHEN 'needs_response' THEN 3
    WHEN 'under_review' THEN 4
    ELSE 5
  END
$$;

-- A dispute is about a payment that was paid, for no more than it, in its currency.
CREATE FUNCTION enforce_dispute_insert() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  payment record;
BEGIN
  SELECT status, amount_minor, currency INTO payment
  FROM payments
  WHERE id = NEW.payment_id AND merchant_id = NEW.merchant_id;
  IF NOT FOUND OR payment.status <> 'paid' THEN
    RAISE EXCEPTION 'only a paid payment can be disputed'
      USING ERRCODE = 'check_violation';
  END IF;
  IF payment.currency <> NEW.currency OR NEW.amount_minor > payment.amount_minor THEN
    RAISE EXCEPTION 'a dispute is in the currency of its payment and for no more than it'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER disputes_enforce_insert BEFORE INSERT ON disputes
  FOR EACH ROW EXECUTE FUNCTION enforce_dispute_insert();

CREATE FUNCTION enforce_dispute_update() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND (
    OLD.status IN ('warning_closed', 'won', 'lost', 'charge_refunded')
    OR dispute_status_rank(NEW.status) <= dispute_status_rank(OLD.status)
  ) THEN
    RAISE EXCEPTION 'dispute status cannot go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;

CREATE TRIGGER disputes_enforce_update BEFORE UPDATE ON disputes
  FOR EACH ROW EXECUTE FUNCTION enforce_dispute_update();

-- The ledger learns three more kinds of transaction. A payout is not about a payment, so
-- `payment_id` may be empty exactly for it; a dispute's two transactions are about the payment
-- disputed and name the dispute.
ALTER TABLE ledger_transactions ALTER COLUMN payment_id DROP NOT NULL;
ALTER TABLE ledger_transactions ADD COLUMN payout_id uuid;
ALTER TABLE ledger_transactions ADD COLUMN dispute_id uuid;
ALTER TABLE ledger_transactions DROP CONSTRAINT ledger_transactions_kind_check;
ALTER TABLE ledger_transactions ADD CONSTRAINT ledger_transactions_kind_check
  CHECK (kind IN ('payment_captured', 'payment_refunded', 'payout_paid',
                  'dispute_withdrawn', 'dispute_reinstated'));
ALTER TABLE ledger_transactions ADD CONSTRAINT ledger_transactions_payment_check
  CHECK ((kind = 'payout_paid') = (payment_id IS NULL));
ALTER TABLE ledger_transactions ADD CONSTRAINT ledger_transactions_payout_check
  CHECK ((kind = 'payout_paid') = (payout_id IS NOT NULL));
ALTER TABLE ledger_transactions ADD CONSTRAINT ledger_transactions_dispute_check
  CHECK ((kind IN ('dispute_withdrawn', 'dispute_reinstated')) = (dispute_id IS NOT NULL));
ALTER TABLE ledger_transactions ADD CONSTRAINT ledger_transactions_payout_fkey
  FOREIGN KEY (payout_id, merchant_id) REFERENCES payouts (id, merchant_id);
ALTER TABLE ledger_transactions ADD CONSTRAINT ledger_transactions_dispute_fkey
  FOREIGN KEY (dispute_id, merchant_id) REFERENCES disputes (id, merchant_id);
-- One transaction a payout, and a dispute's funds are withdrawn once and reinstated once.
ALTER TABLE ledger_transactions ADD CONSTRAINT ledger_transactions_payout_id_key UNIQUE (payout_id);
CREATE UNIQUE INDEX ledger_transactions_dispute_kind_idx
  ON ledger_transactions (dispute_id, kind) WHERE dispute_id IS NOT NULL;

-- The balance check of 0004, with the three new kinds added after the two it already had (copied
-- unchanged). The new kinds also fix which account each side lands on: the balance is read from
-- the merchant_balance account, so an entry on the wrong side would be a wrong balance that still
-- balances. A payout and a withdrawal take from it (debit) and the provider's receivable goes
-- down with it (credit); a reinstatement is the same turned round.
CREATE OR REPLACE FUNCTION assert_ledger_transaction_balanced() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
DECLARE
  checked_id     uuid;
  debits         bigint;
  credits        bigint;
  captured       record;
  refunded       record;
  moved          record;
  sides          record;
  subject        record;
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

  -- The new kinds.
  SELECT kind, payout_id, dispute_id INTO moved
  FROM ledger_transactions WHERE id = checked_id;

  IF moved.kind IN ('payout_paid', 'dispute_withdrawn', 'dispute_reinstated') THEN
    SELECT
      coalesce(sum(entries.amount_minor) FILTER (
        WHERE accounts.type = 'merchant_balance' AND entries.direction = 'debit'), 0) AS balance_debit,
      coalesce(sum(entries.amount_minor) FILTER (
        WHERE accounts.type = 'merchant_balance' AND entries.direction = 'credit'), 0) AS balance_credit,
      coalesce(sum(entries.amount_minor) FILTER (
        WHERE accounts.type = 'provider_receivable' AND entries.direction = 'debit'), 0) AS receivable_debit,
      coalesce(sum(entries.amount_minor) FILTER (
        WHERE accounts.type = 'provider_receivable' AND entries.direction = 'credit'), 0) AS receivable_credit
    INTO sides
    FROM ledger_entries AS entries
    JOIN ledger_accounts AS accounts ON accounts.id = entries.account_id
    WHERE entries.transaction_id = checked_id;

    IF moved.kind = 'dispute_reinstated' THEN
      IF sides.receivable_debit <> debits OR sides.balance_credit <> debits THEN
        RAISE EXCEPTION 'ledger transaction % must debit the receivable and credit the balance', checked_id
          USING ERRCODE = 'check_violation';
      END IF;
    ELSIF sides.balance_debit <> debits OR sides.receivable_credit <> debits THEN
      RAISE EXCEPTION 'ledger transaction % must debit the balance and credit the receivable', checked_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF moved.kind = 'payout_paid' THEN
    SELECT amount_minor INTO subject FROM payouts WHERE id = moved.payout_id;
    IF NOT FOUND OR subject.amount_minor <> debits THEN
      RAISE EXCEPTION 'ledger transaction % does not match its payout: debits %', checked_id, debits
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF moved.kind IN ('dispute_withdrawn', 'dispute_reinstated') THEN
    SELECT disputes.amount_minor, disputes.status,
           disputes.payment_id = ledger_transactions.payment_id AS same_payment
    INTO subject
    FROM disputes
    JOIN ledger_transactions ON ledger_transactions.dispute_id = disputes.id
    WHERE disputes.id = moved.dispute_id AND ledger_transactions.id = checked_id;
    IF NOT FOUND OR subject.amount_minor <> debits OR NOT subject.same_payment THEN
      RAISE EXCEPTION 'ledger transaction % does not match its dispute: debits %', checked_id, debits
        USING ERRCODE = 'check_violation';
    END IF;
    -- Funds are only withdrawn once a warning has become a dispute, and only given back to the
    -- merchant for a dispute that ended in its favour, after they were taken.
    IF moved.kind = 'dispute_withdrawn' AND subject.status LIKE 'warning\_%' THEN
      RAISE EXCEPTION 'ledger transaction % withdraws funds for a dispute that is only a warning', checked_id
        USING ERRCODE = 'check_violation';
    END IF;
    IF moved.kind = 'dispute_reinstated' AND (
      subject.status NOT IN ('won', 'charge_refunded') OR NOT EXISTS (
        SELECT 1 FROM ledger_transactions
        WHERE dispute_id = moved.dispute_id AND kind = 'dispute_withdrawn'
      )
    ) THEN
      RAISE EXCEPTION 'ledger transaction % reinstates funds that were not withdrawn from a won dispute', checked_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END
$$;

-- The other direction, as for captures and refunds: a payout is not committed without its ledger
-- transaction, a dispute past the warning stage not without the withdrawal of its funds, and one
-- that ended in the merchant's favour not without their return.
CREATE FUNCTION assert_payout_is_booked() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM ledger_transactions WHERE payout_id = NEW.id AND kind = 'payout_paid'
  ) THEN
    RAISE EXCEPTION 'payout % has no ledger transaction', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER payouts_is_booked
  AFTER INSERT ON payouts
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_payout_is_booked();

CREATE FUNCTION assert_dispute_is_booked() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW.status NOT LIKE 'warning\_%' AND NOT EXISTS (
    SELECT 1 FROM ledger_transactions WHERE dispute_id = NEW.id AND kind = 'dispute_withdrawn'
  ) THEN
    RAISE EXCEPTION 'dispute % is past the warning stage but its funds were not withdrawn', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IN ('won', 'charge_refunded') AND NOT EXISTS (
    SELECT 1 FROM ledger_transactions WHERE dispute_id = NEW.id AND kind = 'dispute_reinstated'
  ) THEN
    RAISE EXCEPTION 'dispute % was won but its funds were not reinstated', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER disputes_is_booked
  AFTER INSERT OR UPDATE OF status ON disputes
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_dispute_is_booked();

-- Row-level security and privileges.
ALTER TABLE payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE payouts FORCE ROW LEVEL SECURITY;
ALTER TABLE disputes ENABLE ROW LEVEL SECURITY;
ALTER TABLE disputes FORCE ROW LEVEL SECURITY;

-- Payouts are the API's: its merchant's, read and made, never changed or removed.
CREATE POLICY payouts_select ON payouts FOR SELECT TO acme_app
  USING (merchant_id = app_current_merchant_id());
CREATE POLICY payouts_insert ON payouts FOR INSERT TO acme_app
  WITH CHECK (merchant_id = app_current_merchant_id());
-- The personal-data export reads the payouts a person asked for, in every merchant, as it does for
-- refunds (0006): the condition keeps this policy to a request that selects no merchant, so it
-- does not widen what a merchant-scoped request reads. A list of payouts must still say
-- WHERE merchant_id = ..., and not lean on it.
CREATE POLICY payouts_select_own_requests ON payouts FOR SELECT TO acme_app
  USING (created_by = app_current_user_id() AND app_current_merchant_id() IS NULL);
CREATE INDEX payouts_created_by_idx ON payouts (created_by, created_at DESC);
GRANT SELECT ON payouts TO acme_app;
-- Not created_at: the time is the database's.
GRANT INSERT (merchant_id, amount_minor, currency, idempotency_key, created_by)
  ON payouts TO acme_app;

-- Disputes are the worker's: it finds one across merchants (the provider names the dispute, not
-- the merchant), and writes only inside the merchant selected for its transaction. The API only reads.
CREATE POLICY disputes_select ON disputes FOR SELECT TO acme_app
  USING (merchant_id = app_current_merchant_id());
CREATE POLICY disputes_system_select ON disputes FOR SELECT TO acme_system USING (true);
CREATE POLICY disputes_system_insert ON disputes FOR INSERT TO acme_system
  WITH CHECK (merchant_id = app_current_merchant_id());
CREATE POLICY disputes_system_update ON disputes FOR UPDATE TO acme_system
  USING (merchant_id = app_current_merchant_id())
  WITH CHECK (merchant_id = app_current_merchant_id());
GRANT SELECT ON disputes TO acme_app, acme_system;
GRANT INSERT (merchant_id, payment_id, provider_dispute_id, amount_minor, currency, reason,
              status, evidence_due_by)
  ON disputes TO acme_system;
GRANT UPDATE (status, evidence_due_by) ON disputes TO acme_system;

-- Down Migration

-- Narrows the ledger back to captures and refunds. Fails, on purpose, if a payout or a dispute was
-- ever booked: the kind check and the NOT NULL on payment_id cannot hold with them. Only for an
-- empty or captures-and-refunds-only database.
REVOKE UPDATE (status, evidence_due_by) ON disputes FROM acme_system;
REVOKE INSERT (merchant_id, payment_id, provider_dispute_id, amount_minor, currency, reason,
               status, evidence_due_by)
  ON disputes FROM acme_system;
REVOKE SELECT ON disputes FROM acme_app, acme_system;
REVOKE INSERT (merchant_id, amount_minor, currency, idempotency_key, created_by)
  ON payouts FROM acme_app;
REVOKE SELECT ON payouts FROM acme_app;
DROP POLICY payouts_select_own_requests ON payouts;

DROP TRIGGER disputes_is_booked ON disputes;
DROP TRIGGER payouts_is_booked ON payouts;
DROP FUNCTION assert_dispute_is_booked();
DROP FUNCTION assert_payout_is_booked();

DROP INDEX ledger_transactions_dispute_kind_idx;
ALTER TABLE ledger_transactions DROP CONSTRAINT ledger_transactions_payout_id_key;
ALTER TABLE ledger_transactions DROP CONSTRAINT ledger_transactions_dispute_fkey;
ALTER TABLE ledger_transactions DROP CONSTRAINT ledger_transactions_payout_fkey;
ALTER TABLE ledger_transactions DROP CONSTRAINT ledger_transactions_dispute_check;
ALTER TABLE ledger_transactions DROP CONSTRAINT ledger_transactions_payout_check;
ALTER TABLE ledger_transactions DROP CONSTRAINT ledger_transactions_payment_check;
ALTER TABLE ledger_transactions DROP CONSTRAINT ledger_transactions_kind_check;
ALTER TABLE ledger_transactions ADD CONSTRAINT ledger_transactions_kind_check
  CHECK (kind IN ('payment_captured', 'payment_refunded'));
ALTER TABLE ledger_transactions DROP COLUMN dispute_id;
ALTER TABLE ledger_transactions DROP COLUMN payout_id;
ALTER TABLE ledger_transactions ALTER COLUMN payment_id SET NOT NULL;

-- The function as migration 0004 left it.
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

DROP TABLE disputes;
DROP TABLE payouts;
DROP FUNCTION enforce_dispute_update();
DROP FUNCTION enforce_dispute_insert();
DROP FUNCTION dispute_status_rank(text);
DROP FUNCTION enforce_payout_insert();
