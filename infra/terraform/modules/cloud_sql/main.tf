variable "name" {
  type = string
}

variable "region" {
  type = string
}

variable "tier" {
  type = string
}

variable "network_id" {
  type = string
}

variable "deletion_protection" {
  type = bool
}

variable "retained_backups" {
  type    = number
  default = 7
}

resource "google_sql_database_instance" "main" {
  name                = "${var.name}-pg"
  region              = var.region
  database_version    = "POSTGRES_17"
  deletion_protection = var.deletion_protection

  settings {
    tier              = var.tier
    edition           = "ENTERPRISE"
    availability_type = "ZONAL"
    disk_size         = 10
    disk_autoresize   = false

    # Private IP only: the database is not reachable from the internet.
    ip_configuration {
      ipv4_enabled    = false
      private_network = var.network_id
      ssl_mode        = "ENCRYPTED_ONLY"
    }

    backup_configuration {
      enabled                        = true
      point_in_time_recovery_enabled = true

      backup_retention_settings {
        retained_backups = var.retained_backups
      }
    }
  }
}

resource "google_sql_database" "app" {
  name     = "acme_pay"
  instance = google_sql_database_instance.main.name
}

# The migrator, which owns the schema, is created by hand with a password that
# never enters Terraform (threat model F7): see the README, "Before the first
# apply". The service roles are created by the migrations themselves, without
# BYPASSRLS, and get their passwords from the migration job.

output "private_ip" {
  value = google_sql_database_instance.main.private_ip_address
}

output "database_name" {
  value = google_sql_database.app.name
}
