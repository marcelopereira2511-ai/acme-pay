# 0038. CSV exports of payments, the ledger and a reconciliation

- Status: accepted
- Date: 2026-12-09

## Context

A merchant keeps its books in a spreadsheet, and an auditor asks for files. Until now the only export was a person's own data (ADR 0017). [ADR 0031](0031-filtering-and-searching-payments.md) said the payments filters "cover the list, not what is exported" and that the export, when it came, would take the same ones. A file of a merchant's money is also a bulk read of what the list shows a page at a time, so who may ask, how much one file may hold, what a spreadsheet does with its text and what record it leaves are decisions of their own.

## Decision

**Three files, each a `GET` under `/v1/exports/`, behind one new permission and with one rule for size, text and record.**

- **`payments.csv`** takes the list's filters (`status`, `q`, `created_from`, `created_before`) from the one definition the list uses (`payments/search.ts`), so what a person filters is what they download. **`ledger.csv`** has every ledger entry of the merchant, balanced by transaction, with the payment, the kind and the refund it belongs to, and takes a range of dates. **`reconciliation.csv`** has one row per payment (the list's filters again) with what the ledger captured on the merchant's balance, the refunds that succeeded, what the ledger booked back, the net, and `reconciled`: yes when a paid payment's capture is its amount (and an unpaid one's is nothing) and the refunds that succeeded are what the ledger booked back. The database refuses to commit a payment or a refund that breaks these, so a "no" can only be what got past it; the file is how a merchant, or an auditor, sees that it held at that moment.
- **Who.** A new permission `exports:read`: owner, admin and analyst. A developer builds the integration and a support person answers customers; neither keeps the books. No second factor is asked, as for reading the list (ADR 0006 keeps it for moving money and for changing who may do what); the bound is the next three points.
- **Size.** At most 10,000 rows a file. A request for more is refused with a 422 `export_too_large` that says to narrow the filters or the dates, never cut short in silence: a file that stops at an arbitrary row looks complete and is not. Each file is also limited to five a minute per person and route, counted in Redis: while Redis is down the API serves uncounted (ADR 0014), and the statement timeout is the only bound.
- **Text.** Cells follow RFC 4180, and text that a spreadsheet may run as a formula (it starts, after any spaces, with `=`, `+`, `-`, `@`, a tab or a carriage return, or the full-width forms of the four signs) gets a leading apostrophe; that is OWASP's list and a guess about East Asian locales, and nothing was tried in a real spreadsheet. A description is typed by whoever creates a payment, so without this `=HYPERLINK(...)` in one runs when somebody opens the file. Numbers stay numbers (a negative amount is not a formula). The file starts with a byte order mark so a spreadsheet reads it as UTF-8, and the rows end in CRLF.
- **Record.** Each file that is sent writes an audit entry (`export.payments`, `export.ledger`, `export.reconciliation`) with who asked, how many rows, the statuses and the dates that were set, and the length of a search but never its text (a search is often a customer's name or address, and the audit log is kept five years). Nothing is written for a refused request.
- **The dashboard** offers the three files as links under the payments filters, for the roles that may; the payments and the reconciliation carry the list's current filters, the ledger its dates. They are plain links (not downloads) to a route handler that asks the API with the session's token and the session's merchant, and answers either with the file or, when it cannot, with a redirect to the payments page and a notice in its own words. The file keeps its byte order mark on the way (reading the answer as text drops it).

## Alternatives rejected

- **An asynchronous job that makes the file and e-mails a link.** The right answer for files of millions of rows, and a whole subsystem (storage, expiry, e-mail, a place to authorise the link) for a number nothing here comes near. The row limit says plainly when it would be needed.
- **Cutting the file at the limit and saying so in a header.** A person who opens a file does not read a header. A refusal is the only answer that cannot be mistaken for the whole.
- **Asking a second factor.** It would be a rule the list does not have, on data the list shows in full; a person with a stolen password session can read every page of it. The size, the rate and the record are what make a bulk read visible. Revisit it if the audit log gets a screen that is watched.
- **XLSX.** A library and a format with its own formula and macro surface, for what a CSV does.

## Consequences

The reconciliation looks a payment's ledger transactions up one payment at a time, and the ledger file reads a merchant's entries in order, so both need indexes that only the captures had (migration 0015: transactions by payment, entries by merchant; the payment's detail page needed the first too).

A merchant can hand its books to an accountant, and the files are the same numbers the screens show. The record shows who took them and when; it does not stop them, and a person who may export can take 10,000 rows five times a minute. The reconciliation checks payments against the ledger and the refunds, not against the provider (that is the worker's reconciliation, ADR 0010). The limits of the form's dates are the list's (a day, in UTC).
