-- Up Migration

-- Retention (ADR 0016). Until now no role could delete anything. The worker may
-- now delete from four tables, and only rows older than the table's period. The
-- period is part of the row-level security policy, so Postgres refuses to let
-- the worker delete a younger row whatever it is asked to do. The periods are
-- written here; the job in src/worker/retention.ts repeats them only to choose
-- which rows to try, and a test checks that the two agree.
--
-- What is guaranteed. A row is deleted only after its period has passed, counted
-- from an instant the worker cannot move into the past:
--   idempotency_keys, audit_log: from created_at / occurred_at, columns the
--     worker has no right to write.
--   webhook_inbox, outbox_events: from the moment the row was processed or
--     published. The worker does write those columns, so a trigger stamps the
--     moment with now() the first time it is set and refuses any later change;
--     without it, UPDATE ... SET processed_at = '1970-01-01' followed by DELETE
--     would empty the table. A row that was never processed or published is
--     deleted only if the worker first marks it, and then only after the period
--     has run from that mark.
-- Not guaranteed: that an old unfinished webhook or unpublished event is kept
-- forever. A compromised worker can mark it and then wait out the period.
--
-- Not covered, on purpose: payments, payment events, refunds and the ledger are
-- accounting records, kept for the period the accounting rules ask (ten years)
-- and not deleted by any job here.
--
-- A policy that has to read the row to decide needs the column to be readable,
-- so idempotency_keys and audit_log get a SELECT policy with the same age
-- condition and column-level SELECT: the worker cannot see a row too young to
-- delete there. On webhook_inbox and outbox_events it already sees every row,
-- because it works their queues.

-- The first time a webhook is marked processed, set aside or ignored, its
-- processed_at is now(), whatever was asked; after that it cannot change.
CREATE FUNCTION webhook_inbox_stamp_processed() RETURNS trigger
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

CREATE TRIGGER webhook_inbox_processed_at BEFORE UPDATE ON webhook_inbox
  FOR EACH ROW EXECUTE FUNCTION webhook_inbox_stamp_processed();

CREATE FUNCTION outbox_events_stamp_published() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW.published_at IS DISTINCT FROM OLD.published_at THEN
    IF OLD.published_at IS NOT NULL THEN
      RAISE EXCEPTION 'published_at of outbox event % cannot change once set', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.published_at := now();
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER outbox_events_published_at BEFORE UPDATE ON outbox_events
  FOR EACH ROW EXECUTE FUNCTION outbox_events_stamp_published();

-- Idempotency keys: 30 days. A client retries within hours; the stored response
-- holds the payment as it was created, including its free-text description.
CREATE POLICY idempotency_keys_system_select ON idempotency_keys FOR SELECT TO acme_system
  USING (created_at < now() - interval '30 days');
CREATE POLICY idempotency_keys_system_delete ON idempotency_keys FOR DELETE TO acme_system
  USING (created_at < now() - interval '30 days');
GRANT SELECT (merchant_id, key, created_at) ON idempotency_keys TO acme_system;
GRANT DELETE ON idempotency_keys TO acme_system;

-- Webhooks: 90 days once processed or ignored, 180 days once set aside as
-- failed (counted from receipt, which the worker cannot write).
CREATE POLICY webhook_inbox_system_delete ON webhook_inbox FOR DELETE TO acme_system
  USING (
    (status IN ('processed', 'ignored')
      AND coalesce(processed_at, received_at) < now() - interval '90 days')
    OR (status = 'failed' AND received_at < now() - interval '180 days')
  );
GRANT DELETE ON webhook_inbox TO acme_system;

-- Outbox: 30 days after it was published.
CREATE POLICY outbox_events_system_delete ON outbox_events FOR DELETE TO acme_system
  USING (published_at IS NOT NULL AND published_at < now() - interval '30 days');
GRANT DELETE ON outbox_events TO acme_system;

-- Audit log: five years. It stays insert-only for every other role.
CREATE POLICY audit_log_system_select ON audit_log FOR SELECT TO acme_system
  USING (occurred_at < now() - interval '5 years');
CREATE POLICY audit_log_system_delete ON audit_log FOR DELETE TO acme_system
  USING (occurred_at < now() - interval '5 years');
GRANT SELECT (id, occurred_at) ON audit_log TO acme_system;
GRANT DELETE ON audit_log TO acme_system;

-- So that an hourly run reads the rows that are due and not the whole table.
-- The job orders by these columns. Each costs one index entry per insert, and
-- appends arrive in time order, so they land on the rightmost page. The
-- webhook index is partial: an unfinished webhook is never a candidate.
CREATE INDEX idempotency_keys_created_at_idx ON idempotency_keys (created_at);
CREATE INDEX audit_log_occurred_at_idx ON audit_log (occurred_at);
CREATE INDEX outbox_events_published_at_idx ON outbox_events (published_at)
  WHERE published_at IS NOT NULL;
CREATE INDEX webhook_inbox_finished_idx ON webhook_inbox (received_at)
  WHERE status <> 'received';

-- Down Migration

DROP INDEX webhook_inbox_finished_idx;
DROP INDEX outbox_events_published_at_idx;
DROP INDEX audit_log_occurred_at_idx;
DROP INDEX idempotency_keys_created_at_idx;

REVOKE DELETE ON audit_log FROM acme_system;
REVOKE SELECT (id, occurred_at) ON audit_log FROM acme_system;
DROP POLICY audit_log_system_delete ON audit_log;
DROP POLICY audit_log_system_select ON audit_log;

REVOKE DELETE ON outbox_events FROM acme_system;
DROP POLICY outbox_events_system_delete ON outbox_events;

REVOKE DELETE ON webhook_inbox FROM acme_system;
DROP POLICY webhook_inbox_system_delete ON webhook_inbox;

REVOKE DELETE ON idempotency_keys FROM acme_system;
REVOKE SELECT (merchant_id, key, created_at) ON idempotency_keys FROM acme_system;
DROP POLICY idempotency_keys_system_delete ON idempotency_keys;
DROP POLICY idempotency_keys_system_select ON idempotency_keys;

DROP TRIGGER outbox_events_published_at ON outbox_events;
DROP FUNCTION outbox_events_stamp_published();
DROP TRIGGER webhook_inbox_processed_at ON webhook_inbox;
DROP FUNCTION webhook_inbox_stamp_processed();
