-- Up Migration

-- Recovery codes for the authenticator app (ADR 0036). A person who has lost the phone with their
-- authenticator spends one of these, together with a password typed just now, to have the identity
-- provider's second factor removed, and sets a new one up. The codes are made when the app is set
-- up and shown once; this table holds only a hash of each (the code is 80 bits of randomness, so
-- the hash cannot be searched for), the person's id at the provider, and when a code was spent.
-- Spending is a claim on the row (`used_at`) that makes two requests with one code impossible; the
-- route then removes the whole set in the same transaction, since it belonged to the old app.
-- Not an append-only record: the API's role may delete a spent row (a new set replaces the old) and
-- could write the same hash again, so "one use" is the route's rule and the update policy's, and a
-- compromised API could do far worse by choosing whose id it acts as (D5).
CREATE TABLE recovery_codes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL,
  code_hash  text NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at    timestamptz,
  UNIQUE (user_id, code_hash)
);

ALTER TABLE recovery_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE recovery_codes FORCE ROW LEVEL SECURITY;

-- Every policy is about the person alone and never about a merchant, so selecting a merchant for
-- the request changes nothing here, and no other person's code can be read, spent or removed.
CREATE POLICY recovery_codes_select ON recovery_codes FOR SELECT TO acme_app
  USING (user_id = app_current_user_id());

CREATE POLICY recovery_codes_insert ON recovery_codes FOR INSERT TO acme_app
  WITH CHECK (user_id = app_current_user_id());

-- Spending: an unspent code of one's own, and the only change allowed is to mark it spent. A spent
-- code can never be changed by an UPDATE again (its USING no longer matches), so a second spend of
-- the same row is refused by the database and not only by the route.
CREATE POLICY recovery_codes_spend ON recovery_codes FOR UPDATE TO acme_app
  USING (user_id = app_current_user_id() AND used_at IS NULL)
  WITH CHECK (user_id = app_current_user_id() AND used_at IS NOT NULL);

-- A new set replaces the old one, and an erased person's codes go with them (ADR 0017, erase.ts).
CREATE POLICY recovery_codes_delete ON recovery_codes FOR DELETE TO acme_app
  USING (user_id = app_current_user_id());

-- Only the columns each step needs. The spend reads code_hash in its WHERE, which needs SELECT.
GRANT SELECT ON recovery_codes TO acme_app;
GRANT INSERT (user_id, code_hash) ON recovery_codes TO acme_app;
GRANT UPDATE (used_at) ON recovery_codes TO acme_app;
GRANT DELETE ON recovery_codes TO acme_app;

-- Down Migration

DROP TABLE recovery_codes;
