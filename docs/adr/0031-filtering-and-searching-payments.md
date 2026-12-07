# 0031. Filtering and searching the payments list

- Status: accepted
- Date: 2026-12-07

## Context

The payments list took a cursor and nothing else: finding one payment meant paging through them newest first. A dashboard for a merchant who makes payments all day needs to narrow the list by status and by date, and to find a payment by what a person remembers of it.

## Decision

**The list takes four filters, all optional, and any other field is an error.** `GET /v1/payments` accepts `status` (one or more of the six statuses, comma separated, each at most once), `created_from` and `created_before` (moments with their time zone, the first included and the second excluded, so adjacent ranges never share a payment), and `q`, a search of 1 to 100 characters after trimming. The schema is strict, as every other: a field it does not know, a status that does not exist, a date with no time zone or one that cannot exist, and a blank or over-long search are each a 400, and a range that ends before it starts is an empty list, not an error. All of it is bound as query parameters of one static statement, never joined into SQL text.

**A search matches the start of the payment's id, the start of the provider's id, or a word of the description, whatever its case.** The ids are matched by their start because that is how a person quotes one (the first eight characters are what the dashboard shows), and the description anywhere in it. `%`, `_` and `\` in the search are escaped, so they stand for themselves: `100%` finds the payment described "100% cotton", not every payment. The cursor still carries only the position of the last row, so a client sends the same filters with every page, and the answer to a page is the same whatever filters it was reached with: a position, not a result set.

**Row-level security still decides what can be seen.** The filters narrow the rows the merchant's own policy lets through; a search that would match another merchant's payment finds nothing of it (tested with a matching payment of another merchant for every kind of search). The API does not log the query string (its request serializer keeps only the path), so a search term, which can be a customer's name typed into a description, does not reach the logs.

**In the dashboard the filters live in the address.** The payments page has a plain GET form (a search box, a checkbox for each status, a first and a last day), so it works with no script and a filtered list can be bookmarked or sent. The page reads the address back with the same suspicion as the API: a status that does not exist, a day that is not a real calendar day, a blank or over-long search, or a cursor that is not a single value is dropped, never passed on. Days are UTC, and the last day is included: the page asks the API for everything before the start of the next. "Load older" keeps the filters. The preview build, which has sample data and no API, shows its samples whatever is chosen.

## Alternative rejected

Full-text search or trigram matching (`pg_trgm`), which would make a search of the description fast on a large table. It needs an extension and an index that this project's managed database was not checked to allow, and nothing says it is needed: a search is a scan of one merchant's payments, narrowed first by the merchant's index on creation time and by any other filter. A POST for the search was rejected too: it would not be bookmarkable and a page of results could not be reached by a link.

## Consequences

A search of the description with no other filter scans every payment of the merchant. That was not measured and is not a problem at the volumes of a test-mode demo; it is the first thing to measure, and `pg_trgm` is the answer, if it ever is. The provider's id is matched by its start only, so a search for the middle of one finds nothing; that is said on the screen ("Payment id, provider id or description") and tested.

The filters cover the list, not what is exported or reported: the CSV export (a later piece of work) will need to take the same ones. Amounts and currencies are not filters yet: the system takes euros only, and an amount range would add a currency question that nothing asks.
