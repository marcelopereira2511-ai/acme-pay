# 0043. The screens of the two assistants

- Status: accepted and built (`/support`, `/reports`, `components/ask`)
- Date: 2026-12-10

## Context

The support assistant (ADR 0024) and Text2SQL (ADR 0025) have been in the API since phases 8 and 9: `POST /v1/support/questions` and `POST /v1/reports/questions`, with evals. The dashboard showed only their eval results; a person could not ask either one. The routes are guarded (a person's own token, one question at a time, a guard on every query), and what remained was a screen that does not weaken them.

## Decision

**Two pages, one component.** `/support` ("Support assistant") and `/reports` ("Ask the data"), in the navigation for every role (the API lets every role that reads payments ask), each a form with one question and an answer region, built on one client component, `AskBox`, and two presentational views, `SupportAnswerView` and `ReportAnswerView`.

- **What an answer is, on screen, is text.** The assistant's answer is rendered as text with line breaks kept; a query's cells are rendered as text, cut at 200 characters, with nothing shown as markup; a reason for declining is text. React escapes all of it and the tests put markup in each place. Nothing from a model is ever a link, an image or a style.
- **The page says whose words they are.** Under every answer: "Written by an AI model (model, prompt version). It can be wrong: check what matters before you act on it." A hand-off to a person is said in words. The page's description says what the assistant can do (the support assistant only reads, as the person asking; the data assistant proposes a query that the system checks against an allow-list and runs read-only on the merchant's own data) and asks for no personal details.
- **The query is shown.** A person who asks the data a question sees the SQL that was run, as text, above the rows (up to 200, and it says when the result was cut), so a wrong answer can be checked and not trusted.
- **The question is checked twice and the answer once.** The form checks length (1 to 500 characters), line breaks and hidden characters before it asks; the server action checks again before it calls the API, and refuses to act for a merchant the session has moved away from. The API's answer is read against its shape before it is handed on (an answer that is not one is "unreadable", and the person is told to try again). A refusal is said in words written on the page from the status and the code (not available here, failed, a question already in progress, a query that is not allowed, too slow or could not run): the API's own message is never shown.
- **The same patterns as the other screens**: an async transition and a ref against a double click (the model may think for half a minute, and the API also refuses a second question from the same person), `aria-disabled` and not `disabled`, the typed question kept when refused, a live region for "the answer is below" or the refusal, the new answer taking the focus.
- **A longer wait.** The call to the API waits up to 45 s (the API itself waits 30 s for the agents service); the other changes of the dashboard wait 15 s.

## Alternatives rejected

- **Rendering the answer as Markdown.** It would make the model's words able to make links and images; the answer is plain text, with the lines kept.
- **Streaming the answer.** The agents service answers whole, and a half-written answer to a question about money is worse than a wait.
- **Hiding the query to keep the screen simple.** The query is how a person decides how far to trust the answer.
- **One page with both.** The two assistants have different powers and different failures (one reads and talks, the other writes a query that the system runs); one page would blur which is which.

## Consequences

An environment with no model (the cloud's agents service is off after the credit, and a laptop has none) answers "not available in this environment" to both pages, which is true and says nothing is wrong. The assistants' answers are not measured by this change: the evals are (ADR 0024, 0025), and run by the owner.
