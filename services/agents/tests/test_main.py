import httpx
import pytest
from fastapi.testclient import TestClient

from agents.evals.support_cases import PAID, PAYMENTS
from agents.main import ConfigError, Settings, create_app
from agents.model import ModelError, Reply, ToolCall, Turn
from agents.scripted import ScriptedModel

MERCHANT = "00000000-0000-4000-8000-000000000001"
TOKEN = "a-shared-token-of-24-chars-x"  # noqa: S105 - a test value
LOCAL = {"AGENTS_TOKEN": TOKEN, "API_URL": "http://api:8080"}


def api_answering(seen: list[httpx.Request]) -> httpx.Client:
    """Stands in for the backend API: answers one payment, as the person asking."""

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        payment = next(p for p in PAYMENTS if p["id"] == PAID)
        return httpx.Response(200, json={"data": payment})

    return httpx.Client(transport=httpx.MockTransport(handler))


def client_with(model, seen: list[httpx.Request] | None = None) -> TestClient:
    app = create_app(
        Settings.from_env(LOCAL),
        model_factory=lambda *_: model,
        client=api_answering(seen if seen is not None else []),
    )
    return TestClient(app)


def ask(client: TestClient, **headers: str) -> httpx.Response:
    base = {
        "authorization": f"Bearer {TOKEN}",
        "x-user-token": "the-persons-own-jwt",
        "x-merchant-id": MERCHANT,
    }
    return client.post("/support/answer", json={"question": "status?"}, headers={**base, **headers})


def test_reads_as_the_person_asking_and_answers():
    seen: list[httpx.Request] = []
    model = ScriptedModel(
        [Reply(tool_calls=(ToolCall("get_payment", {"payment_id": PAID}),)), Reply(text="Paid.")]
    )

    response = ask(client_with(model, seen))

    assert response.status_code == 200
    assert response.json() == {
        "answer": "Paid.",
        "handed_off": False,
        "handoff_reason": None,
        "model": "scripted",
        "prompt_version": "support-2026-12-03.2",
    }
    # First a cheap read to check the person's token, then the payment itself.
    assert [request.url.path for request in seen] == ["/v1/payments", f"/v1/payments/{PAID}"]
    for request in seen:
        assert request.headers["authorization"] == "Bearer the-persons-own-jwt"
        assert request.headers["x-merchant-id"] == MERCHANT


def test_a_token_the_api_refuses_never_reaches_the_model():
    model = ScriptedModel([Reply(text="should not be asked")])
    refusing = httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(401)))
    app = create_app(Settings.from_env(LOCAL), model_factory=lambda *_: model, client=refusing)

    response = ask(TestClient(app))

    assert response.status_code == 401
    assert model.calls == []


def test_refuses_a_caller_without_the_service_token():
    assert ask(client_with(ScriptedModel([])), authorization="Bearer nope").status_code == 401


@pytest.mark.parametrize("headers", [{"x-user-token": ""}, {"x-merchant-id": "not-a-uuid"}])
def test_needs_the_person_and_their_merchant(headers):
    assert ask(client_with(ScriptedModel([])), **headers).status_code == 400


def test_without_a_model_it_says_it_cannot_answer():
    assert ask(client_with(None)).status_code == 503


def test_a_model_failure_is_a_502_without_its_detail():
    def broken(*_):
        raise ModelError("Vertex AI answered 500 with internals")

    response = ask(client_with(ScriptedModel(broken)))

    assert response.status_code == 502
    assert "internals" not in response.text


def test_settings_refuse_what_only_a_laptop_may_do():
    with pytest.raises(ConfigError, match="AGENTS_TOKEN is required"):
        Settings.from_env({})
    with pytest.raises(ConfigError, match="https"):
        Settings.from_env({"RUNTIME": "cloud", "API_URL": "http://api:8080"})
    with pytest.raises(ConfigError, match="RUNTIME"):
        Settings.from_env({"K_SERVICE": "acme-pay-agents", "RUNTIME": "local"})
    with pytest.raises(ConfigError, match="VERTEX_MODEL"):
        Settings.from_env({**LOCAL, "VERTEX_MODEL": "../../evil"})
    cloud = Settings.from_env({"K_SERVICE": "acme-pay-agents", "API_URL": "https://api.run.app"})
    assert cloud.cloud
    assert cloud.agents_token is None


@pytest.mark.parametrize(
    "region",
    [
        "us-central1",
        "global",
        "attacker.example/x?",
        "europe-west3\n",
        "europe",
        "europe-west2",  # London, not in the EU
        "europe-west6",  # Zurich, not in the EU
    ],
)
def test_settings_refuse_a_region_outside_the_eu(region):
    with pytest.raises(ConfigError, match="VERTEX_REGION"):
        Settings.from_env({**LOCAL, "VERTEX_REGION": region})


@pytest.mark.parametrize("name", ["gemini..x", "gemini-3.5-flash\n"])
def test_settings_refuse_a_model_name_with_dots_or_a_newline(name):
    with pytest.raises(ConfigError, match="VERTEX_MODEL"):
        Settings.from_env({**LOCAL, "VERTEX_MODEL": name})


def test_settings_refuse_a_project_id_with_a_newline():
    with pytest.raises(ConfigError, match="VERTEX_PROJECT"):
        Settings.from_env({**LOCAL, "VERTEX_PROJECT": "acme-pay-demo\n"})


def test_the_region_defaults_to_frankfurt_and_an_empty_one_is_the_default():
    assert Settings.from_env(LOCAL).vertex_region == "europe-west3"
    assert Settings.from_env({**LOCAL, "VERTEX_REGION": ""}).vertex_region == "europe-west3"
    assert Settings.from_env({**LOCAL, "VERTEX_REGION": "europe-west4"}).vertex_region == (
        "europe-west4"
    )


def test_the_service_keeps_its_thirty_seconds_whatever_the_evals_variable_says():
    from agents.main import vertex_model

    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if "metadata.google.internal" in str(request.url):
            return httpx.Response(200, json={"access_token": "ya29.t", "expires_in": 3600})
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "ok"}]}}]})

    settings = Settings.from_env(
        {
            **LOCAL,
            "VERTEX_PROJECT": "acme-pay-demo",
            "VERTEX_MODEL": "gemini-test",
            "EVALS_MODEL_TIMEOUT_SECONDS": "300",
        }
    )
    model = vertex_model(settings, httpx.Client(transport=httpx.MockTransport(handler)))
    assert model is not None

    model.reply("s", [Turn(role="user", text="q")], [])

    assert seen[-1].extensions["timeout"]["read"] == 30


@pytest.mark.parametrize("route", ["/support/answer", "/text2sql/propose"])
def test_a_wrong_service_token_is_refused_before_the_body_is_validated(route):
    # A caller without the token learns nothing about the shape of the body: 401, never 422.
    response = client_with(ScriptedModel([])).post(
        route, json={"unexpected": True}, headers={"authorization": "Bearer nope"}
    )

    assert response.status_code == 401


@pytest.mark.parametrize("route", ["/support/answer", "/text2sql/propose"])
def test_a_missing_service_token_is_refused_before_the_body_is_validated(route):
    response = client_with(ScriptedModel([])).post(route, json={"unexpected": True})

    assert response.status_code == 401


@pytest.mark.parametrize("route", ["/support/answer", "/text2sql/propose"])
def test_with_the_right_token_a_malformed_body_is_still_a_422(route):
    response = client_with(ScriptedModel([])).post(
        route, json={"unexpected": True}, headers={"authorization": f"Bearer {TOKEN}"}
    )

    assert response.status_code == 422


@pytest.mark.parametrize("route", ["/support/answer", "/text2sql/propose"])
@pytest.mark.parametrize("authorization", [f"Basic {TOKEN}", TOKEN, "Bearer", f"bearer {TOKEN}"])
def test_only_the_bearer_form_of_the_token_is_accepted(route, authorization):
    response = client_with(ScriptedModel([])).post(
        route, json={"unexpected": True}, headers={"authorization": authorization}
    )

    assert response.status_code == 401


@pytest.mark.parametrize("route", ["/support/answer", "/text2sql/propose"])
def test_malformed_json_is_still_a_422_before_the_token_is_looked_at(route):
    # What FastAPI does: it parses the JSON before it runs the dependencies. Pinned so that nobody
    # reads the 401 above as "the body is never read": only its shape is hidden from the caller.
    response = client_with(ScriptedModel([])).post(
        route, content=b"{", headers={"content-type": "application/json"}
    )

    assert response.status_code == 422
