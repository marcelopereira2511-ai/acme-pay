# 0041. Outbound webhooks

- Status: accepted; the delivery core is built (this decision's first part), the tables, the worker, the routes and the screens follow in later pull requests and amend this record as they land
- Date: 2026-12-09

## Context

A merchant that takes payments through this system wants to hear about them in its own: a payment was paid, a refund succeeded. The inbox is for the provider's events to us (ADR 0012); nothing sends ours out. The outbox already holds what happened here, written by triggers in the transaction that changed it, with a payload of ids, statuses and amounts and nothing about a customer (ADR 0008, migration 0008), and it is published to Pub/Sub for the warehouse. A merchant's own endpoint is the first consumer that is **outside** the system and chosen by a stranger.

That is the new risk. A server that makes a request to an address a stranger typed is a way into everything it can reach and the stranger cannot: its own loopback, the cloud's metadata server, a private network (server-side request forgery). The rest (a signature to check, retries, a history) is well understood.

## Decision

**A merchant registers an address and receives each event of its own merchant, signed, with a history, a test send and a resend. All of it is built on the outbox. The part that decides where a request may go is small, separate and tested on its own.**

This record decides the whole feature; the first pull request is the part that carries the risk.

- **Where a delivery may go** (`deliveries/address-guard.ts`, `endpoint-url.ts`, `sender.ts`). An address is accepted only if it is `https`, has no user name or password, is not a name that means this machine or its network (`localhost`, `.local`, `.internal`...), is not an IP address outside the public internet, and uses port 443 or a port from 1024. That is the check on what the address says. The one that matters is made when a delivery is sent: the connection's own lookup resolves the name and **every** address it answers with must be public, and the connection goes to the address that was checked, not to one looked up again, so a name that answers public and then private (DNS rebinding) is not a way round. An address literal is checked too, because a connection to a literal does no lookup. The sender runs the address check itself (credentials, port, local names) and does not rely on its caller having done it. Plain http, which only a development machine allows, goes only to the machine itself and never to a public address. The public internet is defined by what is allowed and not by what is listed for IPv6 (global unicast, minus what that range reserves) and by IANA's special-purpose registries for IPv4, with Node's `net.BlockList`. An IPv4-mapped IPv6 address is refused whole.
- **What a delivery does.** One `POST` of a JSON body with the signature headers, a timeout, and the status read from the answer. No redirect is followed, nothing the other side says is kept (the failure is one word from a fixed vocabulary and the status code), no connection is reused, and the body of the answer is never read. A value Node cannot send in a header is an outcome, not an exception. The sender tells a refused address from a failed connection, for the logs; **what the worker stores and the dashboard shows is one word for both**, or a merchant could probe which names resolve to private addresses.
- **The signature** is Standard Webhooks' (three headers, HMAC-SHA256 over `id.timestamp.body`), so a merchant checks it with the library of their language. The secret of an endpoint is **not stored**: it is derived from a key the services hold (a secret of its own in the cloud) and the endpoint's id and version. The dashboard shows it once, when the endpoint is made or its secret rotated (the version goes up), and a stolen copy of the database holds nothing that signs.
- **Which events** are the outbox's payment and refund events of the merchant, to every enabled endpoint it has. A trigger on the outbox writes one delivery row per endpoint in the transaction that wrote the event, as the outbox is itself written (an event is never lost between the two, and an endpoint registered later hears nothing about earlier events).
- **Delivery** is a worker task like the others: due deliveries are taken with `FOR UPDATE SKIP LOCKED`, sent, and recorded with the attempt, the status, the failure word and the next attempt by backoff; after a fixed number of attempts one is set aside as failed. Each one keeps the body that was sent.
- **Who may.** Owner and admin make, change, rotate and delete endpoints, each with a recent second factor (an address that receives a merchant's payment events is a way to take them, so it is as consequential as a role change), at most five endpoints a merchant. Reading the history is for the same roles. A test send and a resend are rows the database function writes for the caller (the API role has no right to insert deliveries), and the worker sends them: **every outbound request is made by the worker**, through the one sender.
- **In the cloud** the sender refuses plain http and loopback; on a development machine `RUNTIME=local` lets the stack deliver to a receiver beside it, and only to the machine itself.

## Alternatives rejected

- **A library that filters requests by address** (`request-filtering-agent`, `ssrf-req-filter` and the like). They would put a dependency the project cannot read in the one place that must be right, under the two-week rule on new releases (ADR 0020); the checking is about forty lines over a Node built-in, and each rule has a test that fails without it.
- **Checking the name once and connecting by name.** The name can answer differently the second time. The lookup the connection uses is the check.
- **Following redirects, to be liberal in what is accepted.** A redirect is a second address chosen by the receiver, and the checks are about the first.
- **Allowing `http`.** A merchant's payment events would travel in the clear, and plain http is the usual way to a local address. The development exception is for `RUNTIME=local` and the machine itself.
- **Storing each endpoint's secret, encrypted.** It needs a key either way, and then the database holds ciphertext that the services can decrypt, a column to rotate and a format to migrate. Deriving it holds nothing, at the price that the secret cannot be shown again (it is rotated instead), which is how the providers' own consoles behave.
- **Sending from the API's request.** It would put the SSRF-prone code in the internet-facing service and in a request a person waits for. The worker has no inbound path from the internet.
- **Letting a merchant choose which events.** Everything the outbox publishes about the merchant is sent. A filter is a column and a screen for a need nobody has shown.

## Consequences

Every request to an address a merchant chose goes through one function, and the rules about where it may go are tested against a real server that would have answered, to show the request never reached it. The cost is that a legitimate receiver on a private address (a merchant's own network) cannot be reached: the merchant exposes an https endpoint on the public internet and checks the signature, as every provider asks.

A name is resolved at every delivery, so a merchant that changes where its name points changes where deliveries go, within the public internet. The merchant's server sees our address and a user agent, and the payload holds ids, statuses and amounts; the secret and the signature are the only authentication.

Ports from 1024 on public addresses are allowed, so a merchant can make us send an HTTP POST to a third party's port of another protocol; nothing that port answers is read or kept. The signing key will be required to be 32 bytes of base64 when the services read it, not only 32 characters.

The delivery waits on a merchant's server while it holds a row lock and a connection, with a timeout, as the inbox does for the provider; a slow receiver costs the worker's run, bounded by the batch size and the timeout.
