variable "name" {
  type = string
}

variable "region" {
  type = string
}

# Raw payment events land here; dbt models build on top of it (phase 7).
# The per-query byte cap is set by the clients (maximum bytes billed), not here.
resource "google_bigquery_dataset" "events" {
  dataset_id                 = "${replace(var.name, "-", "_")}_events"
  location                   = var.region
  description                = "Payment events published from the transactional outbox."
  delete_contents_on_destroy = false
}

output "dataset_id" {
  value = google_bigquery_dataset.events.dataset_id
}
