-- Up Migration

-- Everything that asks what the ledger holds for a payment looks transactions up by `payment_id`: the
-- payment's detail page, and the reconciliation export (ADR 0038), once per payment. Only the
-- captures had an index for it (the partial unique one of migration 0004, which dropped the
-- UNIQUE (payment_id, kind) that used to serve the refunds too), so a payment's refunds were found by
-- reading every transaction of the merchant: harmless for a handful, and a query of up to ten
-- thousand payments that read the whole table once per payment. One plain index serves both kinds.
CREATE INDEX ledger_transactions_payment_idx ON ledger_transactions (payment_id);

-- The ledger export reads one merchant's entries in order. Row-level security and the explicit
-- merchant condition of the query both filter by merchant, and without this index a small merchant
-- in a large database walked every entry of everybody in id order to find its own.
CREATE INDEX ledger_entries_merchant_idx ON ledger_entries (merchant_id, id);

-- Down Migration

DROP INDEX ledger_entries_merchant_idx;
DROP INDEX ledger_transactions_payment_idx;
