-- Up Migration

-- The payment provider changed from Mollie to Stripe Checkout (ADR 0009).
-- Stripe has no 'authorized' or 'canceled' state for a Checkout Session, so
-- the state machine loses them instead of carrying states that cannot happen.
-- If any payment is in one of those states this migration fails, on purpose.

DELETE FROM payment_status_transitions;

INSERT INTO payment_status_transitions (from_status, to_status) VALUES
  ('created', 'open'), ('created', 'failed'),
  ('open', 'pending'), ('open', 'paid'), ('open', 'expired'),
  ('pending', 'paid'), ('pending', 'failed');

ALTER TABLE payments DROP CONSTRAINT payments_status_check;
ALTER TABLE payments ADD CONSTRAINT payments_status_check
  CHECK (status IN ('created', 'open', 'pending', 'paid', 'failed', 'expired'));

-- Stripe stores the response to a request, server errors included, and
-- replays it for the same idempotency key. After such a failure the next
-- attempt needs a new key; this counter is what makes the key new.
ALTER TABLE payments ADD COLUMN provider_attempt integer NOT NULL DEFAULT 0
  CHECK (provider_attempt >= 0);

GRANT UPDATE (provider_attempt) ON payments TO acme_app;

-- Down Migration

REVOKE UPDATE (provider_attempt) ON payments FROM acme_app;
ALTER TABLE payments DROP COLUMN provider_attempt;

ALTER TABLE payments DROP CONSTRAINT payments_status_check;
ALTER TABLE payments ADD CONSTRAINT payments_status_check
  CHECK (status IN ('created', 'open', 'pending', 'authorized', 'paid', 'failed', 'canceled', 'expired'));

DELETE FROM payment_status_transitions;

INSERT INTO payment_status_transitions (from_status, to_status) VALUES
  ('created', 'open'), ('created', 'failed'),
  ('open', 'pending'), ('open', 'authorized'), ('open', 'paid'),
  ('open', 'failed'), ('open', 'canceled'), ('open', 'expired'),
  ('pending', 'authorized'), ('pending', 'paid'),
  ('pending', 'failed'), ('pending', 'canceled'), ('pending', 'expired'),
  ('authorized', 'paid'), ('authorized', 'failed'),
  ('authorized', 'canceled'), ('authorized', 'expired');
