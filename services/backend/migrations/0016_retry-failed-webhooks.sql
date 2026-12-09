-- Up Migration

-- A merchant's owners and admins can send a failed webhook back to the worker (ADR 0039). Until now
-- the API role could only read the inbox. Sending one back is a narrow write, so it is given as
-- narrowly as the database can say it:
--
--   * Only the merchant's own rows, and only a row that is `failed`. A row the worker is still
--     handling (`received`) or that is done (`processed`, `ignored`) is out of reach, so a retry can
--     neither cut the queue nor make a finished event run again.
--   * Only to `received`. The new row must be the one the worker takes next; no other status can be
--     written, so the API role cannot mark an event processed or ignored by hand.
--   * Only two columns: the status and the time the worker may take it. The attempts, the payload,
--     the error and the merchant are not in the grant, so a retry cannot hide how many times an
--     event was tried nor change what the event says.
--
-- What the worker does with the event afterwards is unchanged: it asks the provider before it books
-- anything (ADR 0018), so a retry can make a payment move only as far as the provider says it did.
CREATE POLICY webhook_inbox_retry ON webhook_inbox FOR UPDATE TO acme_app
  USING (merchant_id = app_current_merchant_id() AND status = 'failed')
  WITH CHECK (merchant_id = app_current_merchant_id() AND status = 'received');

GRANT UPDATE (status, next_attempt_at) ON webhook_inbox TO acme_app;

-- The moment an event was set aside could not change once set (0005), so that nobody could backdate
-- a row and then delete it. A retry has to clear it: the row is not set aside any more, and the
-- worker stamps it again when it finishes. The trigger does that itself, only for the one change
-- that is a retry (failed back to received), and whatever the statement asked for. Every other
-- attempt to change a time already set is refused as before, and the age used to delete a
-- failed row is the time it was received, which no role the application uses can write.
CREATE OR REPLACE FUNCTION webhook_inbox_stamp_processed() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF OLD.status = 'failed' AND NEW.status = 'received' THEN
    NEW.processed_at := NULL;
  ELSIF NEW.processed_at IS DISTINCT FROM OLD.processed_at THEN
    IF OLD.processed_at IS NOT NULL THEN
      RAISE EXCEPTION 'processed_at of webhook % cannot change once set', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.processed_at := now();
  END IF;
  RETURN NEW;
END
$$;

-- Down Migration

CREATE OR REPLACE FUNCTION webhook_inbox_stamp_processed() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW.processed_at IS DISTINCT FROM OLD.processed_at THEN
    IF OLD.processed_at IS NOT NULL THEN
      RAISE EXCEPTION 'processed_at of webhook % cannot change once set', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.processed_at := now();
  END IF;
  RETURN NEW;
END
$$;

REVOKE UPDATE (status, next_attempt_at) ON webhook_inbox FROM acme_app;
DROP POLICY webhook_inbox_retry ON webhook_inbox;
