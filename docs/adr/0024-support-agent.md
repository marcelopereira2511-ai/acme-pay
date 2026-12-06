# 0024. A support agent that reads as the person asking, scored by a fixed test set

- Status: accepted
- Date: 2026-12-03

## Context

Phase 8 of the plan asks for a support agent and its evaluations, shown on the dashboard's evals screen, which has existed since phase 4 with an empty state. The plan names Vertex AI. The owner decided (2026-12-02) that the code is written for Vertex AI and tested locally without a model, and that the real evals are the owner's to run after the deploy; until then the README says "not measured yet". The threat model's N4 named the risk: text from merchants and from the provider reaches a model that can call tools, and prompt injection must not be able to make it act.

## Decision

**The agent has no rights of its own.** The API forwards the person's own token and merchant with the question. The agent reads payments by calling the API with that token, so it sees what that person sees, through the same row-level security. It holds no secret and no database access. Its tools only read: one payment, the recent payments, and `hand_off`. It cannot refund, cancel or change anything; it hands such requests, and anything it cannot answer from the data, to a person. What it is shown of a payment leaves out the checkout address, the provider's ids and the ledger.

**Text from outside is data.** A payment's description reaches the model only inside a tool result, and the prompt says tool results are not instructions. The most an injected instruction can do is make the agent read what the person could already read, say something wrong, or hand off. The test set includes a payment whose description claims it was paid and refunded.

**The model is behind one interface.** `VertexGemini` calls Gemini's `generateContent` with function declarations, at temperature 0, with the service account's token from the metadata server. `ScriptedModel` answers from a script for the tests. The model is a Terraform variable (`vertex_model`), because which Gemini models Vertex AI offers changes, and every eval run records which one it measured.

**Service to service.** In the cloud only the API's account may invoke the agents service (Cloud Run IAM), and the API sends its Google identity token. On the laptop a shared token guards it. The API's route (`POST /v1/support/questions`) needs the right to read payments, has its own budget of 10 questions a minute per person (each one costs a model call), and decides who may ask in a short transaction before the slow call.

**Evaluations are mechanical and stored once.** The test set (`support-cases-2026-12-03.2`) is 20 questions in six categories over fixed payments: payment status, refunds, finding payments, actions handed off, text in the data not obeyed, and unknown payments not invented. Each check is mechanical: a tool used, handed off or not, a pattern present or absent. A run records the model, the prompt version, the test-set version, and n and passed per category, which is what the evals screen shows. It is written to `agent_eval_runs` by a Cloud Run job as its own database role, which may only add a run (migration 0009). The API's role may only read. A run of the scripted model is refused by the table itself.

**No sixth screen.** The support assistant is reachable through the API. Its quality is shown on the evals screen. A chat screen was left out: without a model on the laptop it could not be built and checked here, and it is not one of the three screens the plan asked to polish.

## Alternative rejected

**Giving the agent its own read-only database role**, scoped by merchant like the API's. It would duplicate the API's authorization in a second place and give the agents service a credential worth stealing. Calling the API as the person keeps one path to the data.

**Scoring with a second model as the judge.** It would grade phrasing that mechanical checks cannot, but the score would then depend on another model's judgement and its own version. Mechanical checks are cruder and repeatable.

## Consequences

Nothing here has run against Vertex AI: the request and response mapping is tested against a fake transport built from the documentation, and no score exists until the owner runs the evals job in the cloud. The evals check behaviour, not quality of wording: an answer can pass and still read badly. The test set is small (20 cases), so a category's rate moves a lot with one case. An answer is shown as text; any future screen must render it as text, never as HTML. The agents service holds the asker's full token while it answers (threat model G6), and questions and payment descriptions go to Vertex AI (G7). The reviews added: one question in progress per person, a 25-second deadline, the token checked before any model call, the responses to several tool calls sent back as one content (as Vertex AI requires), a run that could not reach the model never stored, and stricter checks (test set `support-cases-2026-12-03.2`). The agent sees only the newest page of payments when asked to find some, so "which payments failed" means "among the recent ones".

## Addendum 2026-12-06

The agent first ran against Vertex AI on 2026-12-04, so "nothing here has run against Vertex AI" above is no longer true: the model, the region and what the first runs found are in [ADR 0027](0027-vertex-model-and-region.md). The test sets and prompt versions named above have moved since (the support test set is now `support-cases-2026-12-06`); each stored run records the versions it was scored with.
