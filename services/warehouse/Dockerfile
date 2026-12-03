# syntax=docker/dockerfile:1
# Build context: services/warehouse. The loader, the dbt models and the report.
# REQUIREMENTS picks the adapter: requirements.txt (DuckDB, the laptop) or
# requirements-bigquery.txt (the dbt job in the cloud).

FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016
ARG REQUIREMENTS=requirements.txt
# dbt reports anonymous usage to its vendor unless told not to.
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PYTHONPATH=/app/src \
    DBT_SEND_ANONYMOUS_USAGE_STATS=false \
    DBT_PROFILES_DIR=/app/dbt DBT_PROJECT_DIR=/app/dbt
# Pull in OS security fixes published after the base image was built.
RUN apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt requirements-bigquery.txt ./
RUN pip install --no-cache-dir -r "$REQUIREMENTS"
COPY src src
COPY dbt dbt
RUN useradd --system --create-home app && mkdir /data && chown app /data
USER app
# dbt writes its compiled files and logs where this user may write.
ENV WAREHOUSE_PATH=/data/warehouse.duckdb DBT_TARGET_PATH=/data/target DBT_LOG_PATH=/data/logs
CMD ["dbt", "build"]
