-- Up Migration

-- Notifications and e-mails (ADR 0042). Three things a merchant's people should hear of without
-- looking for them are written as notifications for the members who can act on them, in the
-- transaction that changed the thing: a payment that failed here and that the provider says was
-- paid (a finding in the review queue), provider events that were set aside as failed, and
-- deliveries to a merchant's webhook endpoint that were set aside. Each notification also queues
-- an e-mail. No provider is configured (zero cost, ADR 0042): the worker's sender writes to the log
-- and the row says `logged`, never `sent`.
--
-- What is stored is a kind and the id of what it is about, never a sentence and never an address:
-- the dashboard words it and links to it, and the e-mail address of a person lives at the identity
-- provider, which a real sender would ask. A notification belongs to a membership, so it goes when
-- the person leaves the merchant or erases their account.
--
--   * The API role reads and marks read its own notifications for the merchant it acts for (and,
--     for the personal-data export, its own notifications of every merchant, with no merchant
--     selected). It cannot make, change or delete one.
--   * The worker role reads notifications to send their e-mails, records the outcome of an attempt,
--     and deletes what is old (retention, ADR 0016).
--   * Only the trigger functions below make a notification, as the table's owner.

CREATE TABLE notifications (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  merchant_id uuid NOT NULL,
  user_id     uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('review.opened', 'webhook.failed', 'delivery.failed')),
  -- What it is about: a payment's id, a merchant's id, an endpoint's id.
  ref         text NOT NULL CHECK (char_length(ref) BETWEEN 1 AND 64),
  created_at  timestamptz NOT NULL DEFAULT now(),
  read_at     timestamptz,
  FOREIGN KEY (merchant_id, user_id) REFERENCES memberships (merchant_id, user_id) ON DELETE CASCADE
);

-- One unread notification of a kind for a thing, for a person: a dead endpoint that fails a hundred
-- deliveries is one notification until it is read, not a hundred.
CREATE UNIQUE INDEX notifications_unread_idx ON notifications (user_id, merchant_id, kind, ref)
  WHERE read_at IS NULL;
CREATE INDEX notifications_list_idx ON notifications (user_id, merchant_id, created_at DESC, id DESC);
CREATE INDEX notifications_age_idx ON notifications (created_at);

CREATE TABLE email_outbox (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  notification_id bigint NOT NULL UNIQUE REFERENCES notifications (id) ON DELETE CASCADE,
  -- `logged` is a message that was written to the log and sent to nobody (no provider is configured).
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'logged', 'failed')),
  attempts        integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'pending') = (finished_at IS NULL))
);

CREATE INDEX email_outbox_due_idx ON email_outbox (next_attempt_at, id) WHERE status = 'pending';
CREATE INDEX email_outbox_done_idx ON email_outbox (created_at) WHERE status <> 'pending';

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
ALTER TABLE email_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_outbox FORCE ROW LEVEL SECURITY;

-- A notification is read once, at the database's own time, and stays read at that time: whatever an
-- update says, it only ever marks the notification read. The clock, not the transaction's start.
CREATE FUNCTION notifications_mark_read() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  IF OLD.read_at IS NOT NULL THEN
    NEW.read_at := OLD.read_at;
  ELSE
    NEW.read_at := clock_timestamp();
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER notifications_mark_read BEFORE UPDATE ON notifications
  FOR EACH ROW EXECUTE FUNCTION notifications_mark_read();

-- An e-mail's finish and its next attempt are the database's, as a delivery's are (migration 0018):
-- a time the application writes can be 'infinity'.
CREATE FUNCTION email_outbox_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  IF NEW.status <> 'pending' AND OLD.status = 'pending' THEN
    NEW.finished_at := clock_timestamp();
  END IF;
  IF NEW.next_attempt_at IS DISTINCT FROM OLD.next_attempt_at THEN
    NEW.next_attempt_at := least(
      greatest(NEW.next_attempt_at, clock_timestamp() - interval '1 day'),
      clock_timestamp() + interval '1 hour');
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER email_outbox_guard BEFORE UPDATE ON email_outbox
  FOR EACH ROW EXECUTE FUNCTION email_outbox_guard();

-- The API role: its own notifications for the merchant it acts for. Reading is by person and by
-- merchant; marking read changes one column, and the trigger above decides the time.
CREATE POLICY notifications_select ON notifications FOR SELECT TO acme_app
  USING (user_id = app_current_user_id() AND merchant_id = app_current_merchant_id());
CREATE POLICY notifications_update ON notifications FOR UPDATE TO acme_app
  USING (user_id = app_current_user_id() AND merchant_id = app_current_merchant_id())
  WITH CHECK (user_id = app_current_user_id() AND merchant_id = app_current_merchant_id());
-- The export of a person's own data runs with no merchant selected (migration 0006's rule: a policy
-- for it says so, or it would widen every request that has a merchant).
CREATE POLICY notifications_export ON notifications FOR SELECT TO acme_app
  USING (user_id = app_current_user_id() AND app_current_merchant_id() IS NULL);

GRANT SELECT ON notifications TO acme_app;
GRANT UPDATE (read_at) ON notifications TO acme_app;

-- The worker: every notification's recipient and subject, to send its e-mail; the outcome of an
-- attempt; and deletion of what is old.
CREATE POLICY notifications_system_select ON notifications FOR SELECT TO acme_system
  USING (true);
CREATE POLICY notifications_system_delete ON notifications FOR DELETE TO acme_system
  USING (created_at < now() - interval '90 days');
CREATE POLICY email_outbox_system_select ON email_outbox FOR SELECT TO acme_system
  USING (true);
CREATE POLICY email_outbox_system_update ON email_outbox FOR UPDATE TO acme_system
  USING (status = 'pending') WITH CHECK (true);
CREATE POLICY email_outbox_system_delete ON email_outbox FOR DELETE TO acme_system
  USING (status <> 'pending' AND created_at < now() - interval '30 days');

GRANT SELECT (id, merchant_id, user_id, kind, ref, created_at) ON notifications TO acme_system;
GRANT DELETE ON notifications TO acme_system;
GRANT SELECT ON email_outbox TO acme_system;
GRANT UPDATE (status, attempts, next_attempt_at) ON email_outbox TO acme_system;
GRANT DELETE ON email_outbox TO acme_system;

-- What the trigger functions need as the table's owner, where row-level security is forced and the
-- owner is not a superuser (the migrator of a managed database is not).
CREATE POLICY notifications_definer_insert ON notifications FOR INSERT TO CURRENT_USER
  WITH CHECK (true);
CREATE POLICY notifications_definer_select ON notifications FOR SELECT TO CURRENT_USER
  USING (true);
CREATE POLICY email_outbox_definer_insert ON email_outbox FOR INSERT TO CURRENT_USER
  WITH CHECK (true);

-- Tells the members of a merchant who hold one of the roles. A notification must never cost the
-- change that caused it its transaction: an error here is a warning in the log and a notification
-- that is not made (a statement timeout or a cancel is not caught, and ends the transaction as it
-- would anywhere else).
--
-- It locks the memberships it reads (FOR KEY SHARE; migration 0006's owner policy for updates lets a
-- non-superuser owner take it). Without the lock, a member removed at the same moment is still in
-- the statement's snapshot, the foreign key of their notification waits for the removal and fails,
-- and the notifications of every other member of that event are lost with it; with it, the
-- statement waits for the removal, finds the member gone and goes on with the others. Two events
-- of the same kind for the same thing at the same moment wait for each other on the unique index
-- for as long as the first transaction is open, then the second adds nothing.
CREATE FUNCTION notify_members(p_merchant uuid, p_roles text[], p_kind text, p_ref text) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  BEGIN
    WITH made AS (
      INSERT INTO public.notifications (merchant_id, user_id, kind, ref)
      SELECT memberships.merchant_id, memberships.user_id, p_kind, p_ref
      FROM public.memberships AS memberships
      WHERE memberships.merchant_id = p_merchant AND memberships.role = ANY (p_roles)
      FOR KEY SHARE OF memberships
      ON CONFLICT (user_id, merchant_id, kind, ref) WHERE read_at IS NULL DO NOTHING
      RETURNING id)
    INSERT INTO public.email_outbox (notification_id) SELECT made.id FROM made;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'notifications of kind % were not made (SQLSTATE %)', p_kind, SQLSTATE;
  END;
END
$$;

REVOKE ALL ON FUNCTION notify_members(uuid, text[], text, text) FROM PUBLIC;

-- A finding in the review queue: those who keep the books and those who answer for the merchant.
CREATE FUNCTION notify_review_opened() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  PERFORM public.notify_members(NEW.merchant_id, ARRAY['owner', 'admin', 'analyst'],
                                'review.opened', NEW.payment_id::text);
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION notify_review_opened() FROM PUBLIC;

CREATE TRIGGER payment_reviews_notify AFTER INSERT ON payment_reviews
  FOR EACH ROW EXECUTE FUNCTION notify_review_opened();

-- A provider event that was set aside after its last attempt and needs a person: one unread
-- notification for the merchant, however many events fail.
CREATE FUNCTION notify_webhook_failed() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  PERFORM public.notify_members(NEW.merchant_id, ARRAY['owner', 'admin'],
                                'webhook.failed', NEW.merchant_id::text);
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION notify_webhook_failed() FROM PUBLIC;

CREATE TRIGGER webhook_inbox_notify AFTER UPDATE OF status ON webhook_inbox
  FOR EACH ROW WHEN (NEW.status = 'failed' AND OLD.status IS DISTINCT FROM 'failed'
                     AND NEW.merchant_id IS NOT NULL)
  EXECUTE FUNCTION notify_webhook_failed();

-- A delivery to an endpoint that was set aside, unless the person turned the endpoint off: one unread
-- notification for the endpoint.
CREATE FUNCTION notify_delivery_failed() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  PERFORM public.notify_members(NEW.merchant_id, ARRAY['owner', 'admin'],
                                'delivery.failed', NEW.endpoint_id::text);
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION notify_delivery_failed() FROM PUBLIC;

CREATE TRIGGER webhook_deliveries_notify AFTER UPDATE OF status ON webhook_deliveries
  FOR EACH ROW WHEN (NEW.status = 'failed' AND OLD.status = 'pending'
                     AND NEW.last_failure IS DISTINCT FROM 'disabled')
  EXECUTE FUNCTION notify_delivery_failed();

-- Down Migration

DROP TRIGGER webhook_deliveries_notify ON webhook_deliveries;
DROP FUNCTION notify_delivery_failed();
DROP TRIGGER webhook_inbox_notify ON webhook_inbox;
DROP FUNCTION notify_webhook_failed();
DROP TRIGGER payment_reviews_notify ON payment_reviews;
DROP FUNCTION notify_review_opened();
DROP FUNCTION notify_members(uuid, text[], text, text);
DROP TABLE email_outbox;
DROP TABLE notifications;
DROP FUNCTION email_outbox_guard();
DROP FUNCTION notifications_mark_read();
