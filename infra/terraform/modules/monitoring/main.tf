variable "name" {
  type = string
}

variable "project_id" {
  type = string
}

variable "project_number" {
  description = "The billing budget API wants the project number, not the id."
  type        = string
}

variable "billing_account" {
  type = string
}

variable "budget_usd" {
  description = "The budget amount, in budget_currency (the name is historical)."
  type        = number
}

variable "budget_currency" {
  description = "Must be the billing account's own currency, or the API answers 400."
  type        = string
}

variable "alert_email" {
  type = string
}

variable "dead_letter_subscription" {
  description = "Name of the subscription that holds dead letters."
  type        = string
}

locals {
  # Threat model F8. Each is a message the backend logs word for word
  # (services/backend/src/shared/alert-messages.ts; a test compares the two),
  # and how many in five minutes are worth an e-mail.
  log_alerts = {
    rate_limited = {
      message   = "rate limited"
      threshold = 50
      about     = "Many requests refused by a rate limit: someone may be guessing or scraping."
    }
    account_erased = {
      message   = "account erased"
      threshold = 0
      about     = "A person erased their account."
    }
    role_changed = {
      message   = "member role changed"
      threshold = 0
      about     = "A member's role was changed. The merchant's audit log says who and by whom."
    }
    member_removed = {
      message   = "member removed"
      threshold = 0
      about     = "A member was removed from a merchant. The merchant's audit log says who and by whom."
    }
    failed_but_paid = {
      message   = "payment failed here but the provider says it was paid"
      threshold = 0
      about     = "Money arrived for a payment recorded as failed (H8). Look at it by hand: the database will not reopen it."
    }
    query_refused = {
      message   = "generated query refused"
      threshold = 0
      about     = "A query a model wrote was refused by the allow-list: a model mistake, or someone probing it."
    }
    unhandled_error = {
      message   = "unhandled error"
      threshold = 0
      about     = "A request failed for a reason nobody planned for."
    }
  }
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
    projects = ["projects/${var.project_number}"]
  }

  amount {
    specified_amount {
      currency_code = var.budget_currency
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

# Cloud Run turns each JSON log line into jsonPayload; the backend's logger
# writes the message under "msg".
resource "google_logging_metric" "alert" {
  for_each = local.log_alerts

  name   = "${var.name}/${each.key}"
  filter = "resource.type=\"cloud_run_revision\" AND jsonPayload.msg=\"${each.value.message}\""

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
  }
}

resource "google_monitoring_alert_policy" "log" {
  for_each = local.log_alerts

  display_name          = "${var.name}: ${each.value.message}"
  combiner              = "OR"
  notification_channels = [google_monitoring_notification_channel.email.id]

  documentation {
    content = each.value.about
  }

  # One e-mail when it starts; a condition that stays true (the same failed but
  # paid payment, found again every run for a week) does not send another, and
  # the incident closes itself a day after it stops.
  alert_strategy {
    auto_close = "86400s"
  }

  conditions {
    display_name = "More than ${each.value.threshold} in five minutes"

    condition_threshold {
      filter          = "resource.type = \"cloud_run_revision\" AND metric.type = \"logging.googleapis.com/user/${google_logging_metric.alert[each.key].name}\""
      comparison      = "COMPARISON_GT"
      threshold_value = each.value.threshold
      duration        = "0s"

      aggregations {
        alignment_period     = "300s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
      }
    }
  }
}
