from fastapi.testclient import TestClient

from agents.main import Settings, create_app

LOCAL = Settings.from_env({"AGENTS_TOKEN": "a-shared-token-of-24-chars-x"})


def test_health_check_reports_the_service_name() -> None:
    client = TestClient(create_app(LOCAL, model_factory=lambda *_: None))

    response = client.get("/healthz")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": "agents"}


def test_interactive_docs_are_not_exposed() -> None:
    client = TestClient(create_app(LOCAL, model_factory=lambda *_: None))

    response = client.get("/docs")

    assert response.status_code == 404
