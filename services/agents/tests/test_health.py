from fastapi.testclient import TestClient

from agents.main import create_app


def test_health_check_reports_the_service_name() -> None:
    client = TestClient(create_app())

    response = client.get("/healthz")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": "agents"}


def test_interactive_docs_are_not_exposed() -> None:
    client = TestClient(create_app())

    response = client.get("/docs")

    assert response.status_code == 404
