# 0042. Notifications and e-mails

- Status: accepted and built (migration 0019, the worker task `/tasks/emails`, the routes under `/v1/notifications`, the page `/notifications` and the count in the navigation)
- Date: 2026-12-10

## Context

Three things happen to a merchant that its people should hear of without going to look: a payment that failed here and that the provider says was paid (a finding in the review queue, ADR 0040), provider events that were set aside as failed (the webhook inbox, ADR 0039), and deliveries to a merchant's own webhook endpoint that were set aside (ADR 0041). Today each is a log line that raises an alert for the operator, or a row on a screen that a person has to open. The owner's decision of 2026-12-07 is zero cost: no mail provider, no account, no card.

## Decision

**A notification is written for the members who can act on the thing, in the transaction that changed it, and an e-mail is queued for it. The e-mail goes through a sender, and the only sender there is writes to the log.**

- **What is stored is a kind and the id of what it is about**, never a sentence and never an address. The three kinds are `review.opened`, `webhook.failed` and `delivery.failed`; the reference is a payment's id, a merchant's id or an endpoint's id. The dashboard words each kind in text written there, and links to the screen about it only when the reference is an id. A sentence stored by the database would be a place for a provider's text or a person's to reach a page; an address stored here would be a second copy of what lives at the identity provider.
- **Who is told** is decided in the database, by the role: owners, admins and analysts for a finding (those who keep the books and those who answer for the merchant, as the review queue is read, ADR 0040); owners and admins for failed events and failed deliveries. A trigger on `payment_reviews`, one on the inbox's status and one on a delivery's status call one `SECURITY DEFINER` function, `notify_members`. A delivery that was set aside because the person turned its endpoint off is not told.
- **One unread notification of a kind for a thing, for a person.** A partial unique index and `ON CONFLICT DO NOTHING`: a dead endpoint that fails a hundred deliveries is one notification until it is read, and a failure after it was read is a new one. Without it a failing receiver would flood every owner.
- **A notification never costs the change its transaction.** `notify_members` catches everything: what fails there is a warning in the log and a notification that is not made (the same rule as the fan-out of webhook deliveries, ADR 0041). A notification belongs to a membership by a composite foreign key with `ON DELETE CASCADE`, so it goes when the person leaves the merchant or erases their account (no code to forget), and so does its e-mail.
- **Reading and marking.** The API role reads its own notifications for the merchant it acts for (row-level security by person and by merchant, and each query says it too), and its own of every merchant, with no merchant selected, for the personal-data export (a second policy that says so, or it would widen every request, as migration 0006 learned). It can change one column, `read_at`, and a trigger decides the time and keeps it: whatever an update says, it only marks read, once, at the database's clock. It cannot make or delete a notification. Every role may read its own; who is told is decided when it is made. The dashboard's navigation shows the count of unread (up to "99+"), read in the layout, and a count that cannot be read is zero, not an error on every page.
- **The e-mail queue** (`email_outbox`) is worked by a task like the others (`POST /tasks/emails`, its own scheduler job and loop): a row at a time with `FOR UPDATE SKIP LOCKED`, the outcome committed with it, a backoff and a limit of attempts, the time budget of a run. The sender is an interface that is given the e-mail's id, kind, the reference, the merchant and the person's id, nothing else. **The sender that exists writes the id and the kind to the log and says `logged`**, and the row says `logged`, never `sent`: the queue does not claim an e-mail that went to nobody. The page says so too. A real sender would ask the identity provider for the address of the person (the admin key, which the cloud does not have) and say `sent`; one that throws is retried.
- **Retention (ADR 0016).** Notifications 90 days, read or not; e-mails that are done 30 days; each is a policy of the database and a constant of the job, compared by the drift test. The times of an e-mail's finish and next attempt are stamped and bounded by a trigger, as a delivery's are (ADR 0041): a time the application writes can be `infinity`.
- **The personal-data export** has the person's notifications (the kind, the reference, the merchant, the times); erasure takes them with the membership.

## Alternatives rejected

- **A real mail provider now.** An account and, past a free allowance, a card; and the cloud is shut down after the credit (CLAUDE.md, 2026-12-07). The seam is the sender, and the cost of a provider later is one sender and a secret.
- **Storing the text, or the address, in the row.** See above: the text would be a way for something written by someone else to reach a person's screen, and the address is the identity provider's.
- **Making notifications in the application code** (the worker, the API). Each place that changes the thing would have to remember, a path added later would not, and a failed insert would be a failed change. A trigger is the one place all paths go through, in the transaction.
- **A notification for every failed delivery or event.** A receiver that is down for an hour would fill every owner's list. One while unread says as much.
- **Letting a person delete notifications.** A person wants to be done with one, which is read; deleting would be a right to remove what the system told them, which the retention does at 90 days. The API role has no right to delete.
- **Pushing the count to the browser** (polling or a socket). The count is read when a page is rendered. Nothing here needs more, and a poll costs the API's budget for a number nobody is waiting for.

## Consequences

Today no e-mail is sent: they are queued, written to the log and recorded as `logged`, and the page and the README say so. Turning real mail on is a sender, a secret for the provider, and the identity provider's admin key to resolve addresses, which the cloud does not have by the owner's decision: a person who wants e-mail would also need the key there.

A notification is written inside the transaction of the change, so a finding opens one notification for each member in the same commit; a merchant of many members costs a few rows. If a member is removed at the very moment an event is written, the foreign key of their notification can fail and the whole set for that event is not made (a warning in the log); the notification is lost, the change is not.

The count in the navigation is one more request for every page, answered by an index; it falls back to zero if the API is slow or down, which is also what a person with no notifications sees.
