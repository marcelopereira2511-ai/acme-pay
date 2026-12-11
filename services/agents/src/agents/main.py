"""HTTP entrypoint of the agents service.

Only the API calls it (Cloud Run lets no one else invoke it in the cloud; a shared
token guards it on the laptop). The API forwards the person's own token and merchant,
so the agent reads with that person's rights and has none of its own (ADR 0024).
"""

from __future__ import annotations

import hmac
import os
import re
from collections.abc import Callable
from dataclasses import dataclass

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

from agents.model import Model, ModelError
from agents.payments_data import UUID, ApiPayments, DataError, NotAllowedError
from agents.support import MAX_QUESTION_CHARS, QuestionError, answer
from agents.text2sql import QuestionError as SqlQuestionError
from agents.text2sql import propose
from agents.vertex import TIMEOUT_SECONDS, VertexGemini, configure_usage_log, metadata_token

SERVICE_NAME = "agents"
MIN_TOKEN_LENGTH = 24
MODEL_NAME = re.compile(r"[a-z0-9][a-z0-9.\-]{1,80}")
PROJECT_ID = re.compile(r"[a-z][a-z0-9-]{4,28}[a-z0-9]")
# The data stays in the EU (ADR 0027): a region outside it is a mistake, not a choice. A list,
# not a pattern: europe-west2 (London) and europe-west6 (Zurich) are not in the EU.
EU_REGIONS = frozenset(
    {
        "europe-west1",  # Belgium
        "europe-west3",  # Frankfurt
        "europe-west4",  # Netherlands
        "europe-west8",  # Milan
        "europe-west9",  # Paris
        "europe-west10",  # Berlin
        "europe-west12",  # Turin
        "europe-north1",  # Finland
        "europe-north2",  # Stockholm
        "europe-southwest1",  # Madrid
        "europe-central2",  # Warsaw
    }
)
DEFAULT_VERTEX_REGION = "europe-west3"


class ConfigError(RuntimeError):
    pass


@dataclass(frozen=True)
class Settings:
    api_url: str
    agents_token: str | None
    vertex_project: str | None
    vertex_region: str
    vertex_model: str | None
    cloud: bool

    @staticmethod
    def from_env(env: dict[str, str] | None = None) -> Settings:
        env = dict(os.environ if env is None else env)
        cloud = env.get("RUNTIME") == "cloud" or bool(env.get("K_SERVICE"))
        if env.get("K_SERVICE") and env.get("RUNTIME", "cloud") != "cloud":
            raise ConfigError("RUNTIME cannot be other than cloud on Cloud Run")
        token = env.get("AGENTS_TOKEN") or None
        if token is not None and len(token) < MIN_TOKEN_LENGTH:
            raise ConfigError("AGENTS_TOKEN is too short")
        if not cloud and token is None:
            raise ConfigError("AGENTS_TOKEN is required outside the cloud")
        project = env.get("VERTEX_PROJECT") or None
        model = env.get("VERTEX_MODEL") or None
        region = env.get("VERTEX_REGION") or DEFAULT_VERTEX_REGION
        if project is not None and not PROJECT_ID.fullmatch(project):
            raise ConfigError("VERTEX_PROJECT is not a project id")
        if model is not None and (not MODEL_NAME.fullmatch(model) or ".." in model):
            raise ConfigError("VERTEX_MODEL is not a model name")
        if region not in EU_REGIONS:
            raise ConfigError("VERTEX_REGION is not a region in the EU")
        api_url = env.get("API_URL", "http://api:8080")
        if cloud and not api_url.startswith("https://"):
            raise ConfigError("in the cloud API_URL is https")
        return Settings(
            api_url=api_url,
            agents_token=token,
            vertex_project=project,
            vertex_region=region,
            vertex_model=model,
            cloud=cloud,
        )


class Question(BaseModel):
    question: str = Field(min_length=1, max_length=MAX_QUESTION_CHARS)


class SqlProposal(BaseModel):
    sql: str | None
    reason: str | None
    model: str
    prompt_version: str


class SupportAnswer(BaseModel):
    answer: str
    handed_off: bool
    handoff_reason: str | None
    model: str
    prompt_version: str


ModelFactory = Callable[[Settings, httpx.Client], Model | None]


def vertex_model(
    settings: Settings, client: httpx.Client, *, timeout_seconds: float = TIMEOUT_SECONDS
) -> Model | None:
    if settings.vertex_project is None or settings.vertex_model is None:
        return None
    # Here, where every real model is made (the service and the evals job alike), so no caller
    # can forget it and a call's tokens are always written down.
    configure_usage_log()
    return VertexGemini(
        project=settings.vertex_project,
        region=settings.vertex_region,
        model=settings.vertex_model,
        token=metadata_token(client),
        client=client,
        timeout_seconds=timeout_seconds,
    )


def create_app(
    settings: Settings | None = None,
    *,
    model_factory: ModelFactory = vertex_model,
    client: httpx.Client | None = None,
) -> FastAPI:
    # The interactive docs are off: nothing here is a public API.
    app = FastAPI(title="Acme Pay agents", docs_url=None, redoc_url=None, openapi_url=None)
    settings = settings or Settings.from_env()
    http = client or httpx.Client()
    model = model_factory(settings, http)

    def require_service_token(authorization: str | None = Header(default=None)) -> None:
        """Runs before the body is checked against its schema: no token, 401, nothing of its shape.

        FastAPI parses the JSON before any dependency runs, so malformed JSON is still a 422.
        """
        if settings.agents_token is not None and not hmac.compare_digest(
            (authorization or "").encode(), f"Bearer {settings.agents_token}".encode()
        ):
            raise HTTPException(status_code=401, detail="unauthenticated")

    @app.get("/healthz")
    def healthz() -> dict[str, str]:
        return {"status": "ok", "service": SERVICE_NAME}

    @app.post("/support/answer", dependencies=[Depends(require_service_token)])
    def support_answer(
        body: Question,
        x_user_token: str | None = Header(default=None),
        x_merchant_id: str | None = Header(default=None),
    ) -> SupportAnswer:
        if not x_user_token or not x_merchant_id or not UUID.fullmatch(x_merchant_id):
            raise HTTPException(status_code=400, detail="the person and merchant are required")
        if model is None:
            raise HTTPException(status_code=503, detail="no model is configured")
        payments = ApiPayments(
            api_url=settings.api_url,
            user_token=x_user_token,
            merchant_id=x_merchant_id,
            client=http,
        )
        try:
            payments.check_access()
        except NotAllowedError as error:
            raise HTTPException(status_code=401, detail="unauthenticated") from error
        except DataError as error:
            raise HTTPException(status_code=503, detail="the payments cannot be read") from error
        try:
            result = answer(body.question, model=model, payments=payments)
        except QuestionError as error:
            raise HTTPException(status_code=400, detail=str(error)) from error
        except ModelError as error:
            raise HTTPException(status_code=502, detail="the model did not answer") from error
        return SupportAnswer(
            answer=result.text,
            handed_off=result.handed_off,
            handoff_reason=result.handoff_reason,
            model=result.model,
            prompt_version=result.prompt_version,
        )

    @app.post("/text2sql/propose", dependencies=[Depends(require_service_token)])
    def text2sql_propose(body: Question) -> SqlProposal:
        # No data and no token of the asker: the agent only writes a query, which the
        # API checks and runs itself (ADR 0025).
        if model is None:
            raise HTTPException(status_code=503, detail="no model is configured")
        try:
            proposal = propose(body.question, model=model)
        except SqlQuestionError as error:
            raise HTTPException(status_code=400, detail=str(error)) from error
        except ModelError as error:
            raise HTTPException(status_code=502, detail="the model did not answer") from error
        return SqlProposal(
            sql=proposal.sql,
            reason=proposal.reason,
            model=proposal.model,
            prompt_version=proposal.prompt_version,
        )

    return app


def build() -> FastAPI:
    """The app uvicorn serves: configured from the environment."""
    return create_app(Settings.from_env())
