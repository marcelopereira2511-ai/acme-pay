# syntax=docker/dockerfile:1
# Build context: services/agents.

FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PYTHONPATH=/app/src
# Pull in OS security fixes published after the base image was built.
RUN apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY src src
RUN useradd --system --no-create-home app
USER app
EXPOSE 8090
CMD ["uvicorn", "agents.main:app", "--host", "0.0.0.0", "--port", "8090"]
