-- Up Migration

-- Everything that asks what the ledger holds for a payment looks transactions up by `payment_id`: the
-- payment's detail page, and the reconciliation export (ADR 0038), once per payment. Only the
-- captures had an index for it (the partial unique one of migration 0004, which dropped the
-- UNIQUE (payment_id, kind) that used to serve the refunds too), so a payment's refunds were found by
-- reading the whole `ledger_transactions` table (row-level security filters after the read, it does
-- not narrow it): harmless for a handful, and for a reconciliation of ten thousand payments one full
-- read per payment. Measured on 50,000 payments: 12.8 s without the index, 0.19 s with it. One plain
-- index serves both kinds; the partial one stays the better choice for captures, and the planner
-- keeps using it.
CREATE INDEX ledger_transactions_payment_idx ON ledger_transactions (payment_id);

-- The ledger export reads one merchant's entries in order. Without this index a merchant with few
-- entries in a large ledger made the database read both ledger tables whole and join them to find
-- its own rows (a few milliseconds at 300,000 transactions, growing with the table); with it the
-- entries come straight from the merchant's own range.
CREATE INDEX ledger_entries_merchant_idx ON ledger_entries (merchant_id, id);

-- Down Migration

DROP INDEX ledger_entries_merchant_idx;
DROP INDEX ledger_transactions_payment_idx;
