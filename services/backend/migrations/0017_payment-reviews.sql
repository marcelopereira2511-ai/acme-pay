-- Up Migration

-- The review queue (ADR 0040): a payment that failed here and that the provider says was paid is a
-- finding for a person. Until now reconciliation only logged it, every run for a week, and nothing
-- recorded that anyone had seen it. A failed payment is final in the database (ADR 0018), so the
-- finding lives beside the payment and never changes it.
--
--   * One row a payment. Only the worker makes it (it is the one that asks the provider), only for a
--     payment of the merchant it is working in that is `failed` right now, and only as an insert; it
--     can then touch one column (`last_seen_at`), and only until a person has acknowledged it.
--   * A person acknowledges it with a note. The API role may write the note and nothing else, only on
--     its own merchant's row and only while it is not acknowledged; the time of the acknowledgement
--     is the database's (a trigger), so it cannot be chosen, and an acknowledged row cannot change
--     again, whoever asks. No service role deletes: the finding is part of the payment's accounting
--     history (the table's owner could, as for every table).
--   * The note is free text a person typed. The table limits its length and refuses one that starts
--     or ends with a space; the route also requires printable characters and at least one letter
--     or digit. It is kept as long as the payment is, and the table holds no user id: who
--     acknowledged is in the audit log (kept five years, so after that the note has no recorded
--     author; an erasure cuts the audit entry's link to the person, it does not remove the entry).
--   * The worker reads the rows' marks but not the note.
CREATE TABLE payment_reviews (
  payment_id      uuid PRIMARY KEY,
  merchant_id     uuid NOT NULL REFERENCES merchants (id),
  reason          text NOT NULL CHECK (reason IN ('failed_but_paid')),
  found_at        timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz,
  note            text CHECK (char_length(note) BETWEEN 1 AND 500 AND note = btrim(note)),
  -- A review that points at a payment of another merchant cannot exist.
  FOREIGN KEY (payment_id, merchant_id) REFERENCES payments (id, merchant_id),
  -- Acknowledged means there is a note, and a note means it was acknowledged.
  CHECK ((acknowledged_at IS NULL) = (note IS NULL))
);

CREATE INDEX payment_reviews_merchant_idx ON payment_reviews (merchant_id, found_at DESC, payment_id DESC);

-- The time of an acknowledgement and the last-seen mark are the database's: writing a note is what
-- acknowledges, and the time is stamped here whatever the statement said; any other update is the
-- worker seeing the finding again, and stamps the mark. The clock, not the transaction's start
-- (`now()`), so a transaction that opened before the worker committed cannot acknowledge "before"
-- the finding was last seen. An acknowledged row is final (for the table's owner as well, but a
-- trigger is not a lock: the owner can still delete, disable the trigger or change a policy).
CREATE FUNCTION payment_reviews_acknowledge() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF OLD.acknowledged_at IS NOT NULL THEN
    RAISE EXCEPTION 'review of payment % was acknowledged and cannot change', OLD.payment_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.note IS NOT NULL THEN
    NEW.acknowledged_at := clock_timestamp();
  ELSE
    NEW.last_seen_at := clock_timestamp();
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER payment_reviews_acknowledge BEFORE UPDATE ON payment_reviews
  FOR EACH ROW EXECUTE FUNCTION payment_reviews_acknowledge();

ALTER TABLE payment_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_reviews FORCE ROW LEVEL SECURITY;

-- The API role: its merchant's reviews, and the note on one that is not acknowledged yet.
CREATE POLICY payment_reviews_select ON payment_reviews FOR SELECT TO acme_app
  USING (merchant_id = app_current_merchant_id());
CREATE POLICY payment_reviews_acknowledge ON payment_reviews FOR UPDATE TO acme_app
  USING (merchant_id = app_current_merchant_id() AND acknowledged_at IS NULL)
  WITH CHECK (merchant_id = app_current_merchant_id() AND acknowledged_at IS NOT NULL);

GRANT SELECT ON payment_reviews TO acme_app;
GRANT UPDATE (note) ON payment_reviews TO acme_app;

-- The worker: it reads every merchant's marks (reconciliation is one sweep, and it skips what is
-- acknowledged), makes a review inside the merchant it works in for a payment that failed, and
-- moves the last-seen mark of one that is still open.
CREATE POLICY payment_reviews_system_select ON payment_reviews FOR SELECT TO acme_system
  USING (true);
CREATE POLICY payment_reviews_system_insert ON payment_reviews FOR INSERT TO acme_system
  WITH CHECK (
    merchant_id = app_current_merchant_id()
    AND EXISTS (
      SELECT 1 FROM payments
      WHERE payments.id = payment_reviews.payment_id
        AND payments.merchant_id = payment_reviews.merchant_id
        AND payments.status = 'failed'
    )
  );
CREATE POLICY payment_reviews_system_update ON payment_reviews FOR UPDATE TO acme_system
  USING (merchant_id = app_current_merchant_id() AND acknowledged_at IS NULL)
  WITH CHECK (merchant_id = app_current_merchant_id() AND acknowledged_at IS NULL);

GRANT SELECT (payment_id, merchant_id, reason, found_at, last_seen_at, acknowledged_at)
  ON payment_reviews TO acme_system;
GRANT INSERT (payment_id, merchant_id, reason) ON payment_reviews TO acme_system;
GRANT UPDATE (last_seen_at) ON payment_reviews TO acme_system;

-- Down Migration

REVOKE UPDATE (last_seen_at) ON payment_reviews FROM acme_system;
REVOKE INSERT (payment_id, merchant_id, reason) ON payment_reviews FROM acme_system;
REVOKE SELECT (payment_id, merchant_id, reason, found_at, last_seen_at, acknowledged_at)
  ON payment_reviews FROM acme_system;
REVOKE UPDATE (note) ON payment_reviews FROM acme_app;
REVOKE SELECT ON payment_reviews FROM acme_app;
DROP TABLE payment_reviews;
DROP FUNCTION payment_reviews_acknowledge();
