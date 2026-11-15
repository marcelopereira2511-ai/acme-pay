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

# The migrator owns the schema. The application role, which has no BYPASSRLS,
# is created by the migrations themselves (phase 1).
resource "random_password" "migrator" {
  length  = 32
  special = false
}

resource "google_sql_user" "migrator" {
  name     = "migrator"
  instance = google_sql_database_instance.main.name
  password = random_password.migrator.result
}

output "private_ip" {
  value = google_sql_database_instance.main.private_ip_address
}

output "database_name" {
  value = google_sql_database.app.name
}

output "migrator_password" {
  value     = random_password.migrator.result
  sensitive = true
}
