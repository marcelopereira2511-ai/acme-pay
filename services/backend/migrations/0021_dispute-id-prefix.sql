-- Up Migration

-- B6 (ADR 0044), found at the real sandbox on 2026-12-10: a dispute's id begins `du_`, not the
-- `dp_` that 0020 (and the documentation it was written from) said. The first real test dispute
-- was refused by the reader and its events sat in the inbox. Both prefixes are accepted: `dp_` is
-- what older disputes and the simulator's past rows carry. Nothing else about the column changes;
-- the pattern is still the guard that keeps a foreign id (a payment intent's, a charge's) out.
ALTER TABLE disputes DROP CONSTRAINT disputes_provider_dispute_id_check;
ALTER TABLE disputes ADD CONSTRAINT disputes_provider_dispute_id_check
  CHECK (provider_dispute_id ~ '^d[pu]_[A-Za-z0-9_]{1,250}$');

-- Down Migration

-- Forward-only in practice: this fails while any row holds a `du_` id (the provider's real prefix),
-- because the old pattern refuses it. Rewriting or deleting accounting rows to make it pass would
-- be worse than keeping the failure.

ALTER TABLE disputes DROP CONSTRAINT disputes_provider_dispute_id_check;
ALTER TABLE disputes ADD CONSTRAINT disputes_provider_dispute_id_check
  CHECK (provider_dispute_id ~ '^dp_[A-Za-z0-9_]{1,250}$');
