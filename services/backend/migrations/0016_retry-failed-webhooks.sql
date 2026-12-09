-- Up Migration

-- A merchant's owners and admins can send a failed webhook back to the worker (ADR 0039). Until now
-- the API role could only read the inbox. Sending one back is a narrow write, so it is given as
-- narrowly as the database can say it:
--
--   * Only the merchant's own rows, and only a row that is `failed`. A row the worker is still
--     handling (`received`) or that is done (`processed`, `ignored`) is out of reach, so a retry can
--     neither cut the queue nor make a finished event run again.
--   * Only to `received`; no other status can be written, so the API role cannot mark an event
--     processed or ignored by hand.
--   * Only one column: the status. The attempts, the payload, the error, the merchant and the time
--     the worker may take the event are not in the grant, so a retry cannot hide how many times an
--     event was tried, change what the event says, jump the queue or park the row for ever. The
--     time is set by the trigger below, not by the caller.
--
-- What the worker does with the event afterwards is unchanged: it asks the provider before it books
-- anything (ADR 0018), so a retry can make a payment move only as far as the provider says it did.
CREATE POLICY webhook_inbox_retry ON webhook_inbox FOR UPDATE TO acme_app
  USING (merchant_id = app_current_merchant_id() AND status = 'failed')
  WITH CHECK (merchant_id = app_current_merchant_id() AND status = 'received');

GRANT UPDATE (status) ON webhook_inbox TO acme_app;

-- The moment an event was set aside could not change once set (0005), so that nobody could backdate
-- a row and then delete it. A retry has to clear it: the row is not set aside any more, and the
-- worker stamps it again when it finishes. The trigger does that itself, only for the one change
-- that is a retry (failed back to received), and whatever the statement asked for. Every other
-- attempt to change a time already set is refused as before, and the age used to delete a
-- failed row is the time it was received, which no role the application uses can write.
-- The same change makes the event due now, whatever the statement says (whichever role makes it): a
-- retry is taken by the worker on its next run, neither ahead of events that were due before it
-- nor never.
CREATE OR REPLACE FUNCTION webhook_inbox_stamp_processed() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF OLD.status = 'failed' AND NEW.status = 'received' THEN
    NEW.processed_at := NULL;
    NEW.next_attempt_at := now();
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

REVOKE UPDATE (status) ON webhook_inbox FROM acme_app;
DROP POLICY webhook_inbox_retry ON webhook_inbox;
