variable "name" {
  type = string
}

variable "project_number" {
  type = string
}

variable "publishers" {
  description = "IAM members allowed to publish payment events."
  type        = list(string)
}

variable "subscriptions" {
  description = "Consumer subscriptions on the payment events topic. Each gets the dead-letter policy. Consumers arrive in phases 3 and 7."
  type        = set(string)
  default     = []
}

variable "bigquery_table" {
  description = "project.dataset.table the warehouse subscription writes every event to."
  type        = string
}

variable "max_delivery_attempts" {
  type    = number
  default = 5
}

locals {
  pubsub_service_agent = "serviceAccount:service-${var.project_number}@gcp-sa-pubsub.iam.gserviceaccount.com"
}

resource "google_pubsub_topic" "payment_events" {
  name = "${var.name}-payment-events"
}

resource "google_pubsub_topic" "dead_letter" {
  name = "${var.name}-payment-events-dead-letter"
}

# Keeps dead letters until someone looks at them; the alert watches this backlog.
resource "google_pubsub_subscription" "dead_letter" {
  name                       = "${var.name}-payment-events-dead-letter"
  topic                      = google_pubsub_topic.dead_letter.id
  message_retention_duration = "604800s"
}

resource "google_pubsub_subscription" "consumer" {
  for_each = var.subscriptions

  name  = "${var.name}-${each.value}"
  topic = google_pubsub_topic.payment_events.id

  retry_policy {
    minimum_backoff = "10s"
    maximum_backoff = "600s"
  }

  dead_letter_policy {
    dead_letter_topic     = google_pubsub_topic.dead_letter.id
    max_delivery_attempts = var.max_delivery_attempts
  }
}

# The warehouse's way in (phase 7): Pub/Sub writes each message into BigQuery
# itself, with its id, time and attributes. A message BigQuery refuses goes to the
# dead letters, which the alert watches.
resource "google_pubsub_subscription" "warehouse" {
  name  = "${var.name}-warehouse"
  topic = google_pubsub_topic.payment_events.id

  bigquery_config {
    table          = var.bigquery_table
    write_metadata = true
  }

  dead_letter_policy {
    dead_letter_topic     = google_pubsub_topic.dead_letter.id
    max_delivery_attempts = var.max_delivery_attempts
  }
}

resource "google_pubsub_subscription_iam_member" "warehouse_dead_letter" {
  subscription = google_pubsub_subscription.warehouse.id
  role         = "roles/pubsub.subscriber"
  member       = local.pubsub_service_agent
}

resource "google_pubsub_topic_iam_member" "publisher" {
  # Keyed by position: the member values are only known after apply, and
  # for_each keys must be known at plan time.
  for_each = { for index, member in var.publishers : tostring(index) => member }

  topic  = google_pubsub_topic.payment_events.id
  role   = "roles/pubsub.publisher"
  member = each.value
}

# Dead-lettering is done by the Pub/Sub service agent: it must be able to
# publish to the dead-letter topic and acknowledge on the source subscriptions.
resource "google_pubsub_topic_iam_member" "dead_letter_publisher" {
  topic  = google_pubsub_topic.dead_letter.id
  role   = "roles/pubsub.publisher"
  member = local.pubsub_service_agent
}

resource "google_pubsub_subscription_iam_member" "dead_letter_subscriber" {
  for_each = google_pubsub_subscription.consumer

  subscription = each.value.id
  role         = "roles/pubsub.subscriber"
  member       = local.pubsub_service_agent
}

output "topic_id" {
  value = google_pubsub_topic.payment_events.id
}

output "topic_name" {
  value = google_pubsub_topic.payment_events.name
}

output "dead_letter_subscription" {
  value = google_pubsub_subscription.dead_letter.name
}
