variable "name" {
  type = string
}

variable "region" {
  type = string
}

variable "image" {
  type = string
}

variable "args" {
  description = "Overrides the image command. Empty keeps the image default."
  type        = list(string)
  default     = []
}

variable "port" {
  type = number
}

variable "public" {
  description = "Whether anyone on the internet may call the service. Private services require an IAM-authenticated caller."
  type        = bool
}

variable "invokers" {
  description = "IAM members allowed to call a private service (the scheduler, for the worker)."
  type        = list(string)
  default     = []
}

variable "service_account_email" {
  type = string
}

variable "network_id" {
  type = string
}

variable "subnetwork_id" {
  type = string
}

variable "min_instances" {
  type = number
}

variable "max_instances" {
  type = number
}

variable "memory" {
  type    = string
  default = "512Mi"
}

variable "env" {
  description = "Plain environment variables."
  type        = map(string)
  default     = {}
}

variable "secret_env" {
  description = "Environment variable name => Secret Manager secret id."
  type        = map(string)
  default     = {}
}

resource "google_cloud_run_v2_service" "this" {
  name                = var.name
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = false

  template {
    service_account = var.service_account_email
    timeout         = "30s"

    scaling {
      min_instance_count = var.min_instances
      max_instance_count = var.max_instances
    }

    # Direct VPC egress: only private ranges (the database) go through the VPC.
    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"

      network_interfaces {
        network    = var.network_id
        subnetwork = var.subnetwork_id
      }
    }

    containers {
      image = var.image
      args  = length(var.args) > 0 ? var.args : null

      ports {
        container_port = var.port
      }

      resources {
        cpu_idle = true
        # More CPU while the container starts: a Node server boots in a third of the time.
        startup_cpu_boost = true
        limits = {
          cpu    = "1"
          memory = var.memory
        }
      }

      # Cloud Run's default checks every 10 seconds, so a server that was ready after 3 seconds
      # waited for the next check: a cold start of 10 to 13 seconds (measured on 2026-12-11).
      # Checking every second, for up to 30 seconds, makes it as long as the server needs.
      startup_probe {
        period_seconds    = 1
        timeout_seconds   = 1
        failure_threshold = 30
        http_get {
          path = "/healthz"
        }
      }

      dynamic "env" {
        for_each = var.env
        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = var.secret_env
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value
              version = "latest"
            }
          }
        }
      }
    }
  }

  # After the first apply the pipeline owns the image (`gcloud run deploy` in
  # .github/workflows/deploy.yml, which sends all traffic to the new revision), so
  # Terraform must not revert it or the traffic.
  lifecycle {
    ignore_changes = [
      client,
      client_version,
      template[0].containers[0].image,
      traffic,
    ]
  }
}

resource "google_cloud_run_v2_service_iam_member" "public" {
  count = var.public ? 1 : 0

  name     = google_cloud_run_v2_service.this.name
  location = google_cloud_run_v2_service.this.location
  role     = "roles/run.invoker"
  member   = "allUsers"
}

resource "google_cloud_run_v2_service_iam_member" "invoker" {
  # Keyed by position: the member values are only known after apply.
  for_each = { for index, member in var.invokers : tostring(index) => member }

  name     = google_cloud_run_v2_service.this.name
  location = google_cloud_run_v2_service.this.location
  role     = "roles/run.invoker"
  member   = each.value
}

output "url" {
  value = google_cloud_run_v2_service.this.uri
}
