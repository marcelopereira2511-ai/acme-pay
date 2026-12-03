-- Up Migration

-- Threat model F18. The marker of an erased account is dated by the day, not the
-- moment (0006, for the reason given at unlinked_proofs.erased_at), so a marker
-- written late in a day was already up to a day old when it was written. Kept
-- seven days by that date, it could go after six, while a token can last a week.
-- Eight days by the date is at least seven after the erasure.

DROP POLICY erased_accounts_system_select ON erased_accounts;
DROP POLICY erased_accounts_system_delete ON erased_accounts;

CREATE POLICY erased_accounts_system_select ON erased_accounts FOR SELECT TO acme_system
  USING (erased_at < now() - interval '8 days');
CREATE POLICY erased_accounts_system_delete ON erased_accounts FOR DELETE TO acme_system
  USING (erased_at < now() - interval '8 days');

-- Down Migration

DROP POLICY erased_accounts_system_select ON erased_accounts;
DROP POLICY erased_accounts_system_delete ON erased_accounts;

CREATE POLICY erased_accounts_system_select ON erased_accounts FOR SELECT TO acme_system
  USING (erased_at < now() - interval '7 days');
CREATE POLICY erased_accounts_system_delete ON erased_accounts FOR DELETE TO acme_system
  USING (erased_at < now() - interval '7 days');
