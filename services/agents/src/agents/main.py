"""HTTP entrypoint of the agents service.

The support agent, the Text2SQL agent and their evaluations arrive in phases
8 and 9. Phase 0 only proves the service builds, starts and answers.
"""

from fastapi import FastAPI

SERVICE_NAME = "agents"


def create_app() -> FastAPI:
    # The interactive docs are off: nothing here is a public API.
    app = FastAPI(title="Acme Pay agents", docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/healthz")
    def healthz() -> dict[str, str]:
        return {"status": "ok", "service": SERVICE_NAME}

    return app


app = create_app()
