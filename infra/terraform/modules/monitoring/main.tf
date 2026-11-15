variable "name" {
  type = string
}

variable "project_id" {
  type = string
}

variable "billing_account" {
  type = string
}

variable "budget_usd" {
  type = number
}

variable "alert_email" {
  type = string
}

variable "dead_letter_subscription" {
  description = "Name of the subscription that holds dead letters."
  type        = string
}

resource "google_monitoring_notification_channel" "email" {
  display_name = "${var.name} alerts"
  type         = "email"

  labels = {
    email_address = var.alert_email
  }
}

# Any message in the dead-letter backlog means a consumer gave up on it.
resource "google_monitoring_alert_policy" "dead_letters" {
  display_name          = "${var.name}: messages in the dead-letter queue"
  combiner              = "OR"
  notification_channels = [google_monitoring_notification_channel.email.id]

  conditions {
    display_name = "Dead-letter backlog above zero"

    condition_threshold {
      filter          = "resource.type = \"pubsub_subscription\" AND resource.labels.subscription_id = \"${var.dead_letter_subscription}\" AND metric.type = \"pubsub.googleapis.com/subscription/num_undelivered_messages\""
      comparison      = "COMPARISON_GT"
      threshold_value = 0
      duration        = "60s"

      aggregations {
        alignment_period   = "60s"
        per_series_aligner = "ALIGN_MAX"
      }
    }
  }
}

# An alert, not a cap: the hard stop is the free trial closing on its own.
resource "google_billing_budget" "monthly" {
  billing_account = var.billing_account
  display_name    = "${var.name} monthly budget"

  budget_filter {
    projects = ["projects/${var.project_id}"]
  }

  amount {
    specified_amount {
      currency_code = "USD"
      units         = tostring(var.budget_usd)
    }
  }

  dynamic "threshold_rules" {
    for_each = [0.25, 0.5, 0.9]
    content {
      threshold_percent = threshold_rules.value
    }
  }

  all_updates_rule {
    monitoring_notification_channels = [google_monitoring_notification_channel.email.id]
    disable_default_iam_recipients   = false
  }
}
