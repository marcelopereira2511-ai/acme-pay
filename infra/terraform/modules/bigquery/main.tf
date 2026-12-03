variable "name" {
  type = string
}

variable "region" {
  type = string
}

variable "project_number" {
  type = string
}

variable "dbt_member" {
  description = "The dbt job's account: reads the raw events, writes the marts."
  type        = string
}

locals {
  pubsub_service_agent = "serviceAccount:service-${var.project_number}@gcp-sa-pubsub.iam.gserviceaccount.com"
}

# Raw payment events land here; dbt models build on top of it (phase 7).
# The per-query byte cap is set by the clients (maximum bytes billed), not here.
resource "google_bigquery_dataset" "events" {
  dataset_id                 = "${replace(var.name, "-", "_")}_events"
  location                   = var.region
  description                = "Payment events published from the transactional outbox."
  delete_contents_on_destroy = false
}

# The columns a BigQuery subscription writes with write_metadata: the message's own
# id and time, its attributes, and the event itself as JSON. The local DuckDB raw
# table has the same columns (services/warehouse/src/warehouse/raw.py).
resource "google_bigquery_table" "raw" {
  dataset_id          = google_bigquery_dataset.events.dataset_id
  table_id            = "payment_events"
  deletion_protection = true

  time_partitioning {
    type  = "DAY"
    field = "publish_time"
  }

  schema = jsonencode([
    { name = "subscription_name", type = "STRING", mode = "NULLABLE" },
    { name = "message_id", type = "STRING", mode = "REQUIRED" },
    { name = "publish_time", type = "TIMESTAMP", mode = "REQUIRED" },
    { name = "attributes", type = "JSON", mode = "NULLABLE" },
    { name = "data", type = "JSON", mode = "REQUIRED" },
  ])
}

# What dbt builds. Nothing here is the source of truth: the database is.
resource "google_bigquery_dataset" "marts" {
  dataset_id                 = "${replace(var.name, "-", "_")}_marts"
  location                   = var.region
  description                = "dbt models of the payment events (phase 7)."
  delete_contents_on_destroy = true
}

# Pub/Sub's own agent writes the subscription's rows into the raw table.
resource "google_bigquery_table_iam_member" "subscription_writes" {
  dataset_id = google_bigquery_table.raw.dataset_id
  table_id   = google_bigquery_table.raw.table_id
  role       = "roles/bigquery.dataEditor"
  member     = local.pubsub_service_agent
}

# A BigQuery subscription also reads the table's schema before it writes.
resource "google_bigquery_table_iam_member" "subscription_reads_schema" {
  dataset_id = google_bigquery_table.raw.dataset_id
  table_id   = google_bigquery_table.raw.table_id
  role       = "roles/bigquery.metadataViewer"
  member     = local.pubsub_service_agent
}

resource "google_bigquery_dataset_iam_member" "subscription_sees_dataset" {
  dataset_id = google_bigquery_dataset.events.dataset_id
  role       = "roles/bigquery.metadataViewer"
  member     = local.pubsub_service_agent
}

resource "google_bigquery_dataset_iam_member" "dbt_reads_events" {
  dataset_id = google_bigquery_dataset.events.dataset_id
  role       = "roles/bigquery.dataViewer"
  member     = var.dbt_member
}

resource "google_bigquery_dataset_iam_member" "dbt_writes_marts" {
  dataset_id = google_bigquery_dataset.marts.dataset_id
  role       = "roles/bigquery.dataEditor"
  member     = var.dbt_member
}

# Running a query is a project-level permission in BigQuery.
resource "google_project_iam_member" "dbt_runs_queries" {
  project = google_bigquery_dataset.events.project
  role    = "roles/bigquery.jobUser"
  member  = var.dbt_member
}

output "dataset_id" {
  value = google_bigquery_dataset.events.dataset_id
}

output "raw_table" {
  description = "project.dataset.table, as a BigQuery subscription names it."
  # Pub/Sub checks its agent's access when the subscription is created.
  depends_on = [
    google_bigquery_table_iam_member.subscription_writes,
    google_bigquery_table_iam_member.subscription_reads_schema,
    google_bigquery_dataset_iam_member.subscription_sees_dataset,
  ]
  value       = "${google_bigquery_table.raw.project}.${google_bigquery_table.raw.dataset_id}.${google_bigquery_table.raw.table_id}"
}

output "marts_dataset_id" {
  value = google_bigquery_dataset.marts.dataset_id
}
