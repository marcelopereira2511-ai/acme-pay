variable "region" {
  type = string
}

variable "secrets" {
  description = "Secret name => IAM members allowed to read it."
  type        = map(list(string))
}

locals {
  bindings = merge([
    for secret, members in var.secrets : {
      for index, member in members : "${secret}/${index}" => { secret = secret, member = member }
    }
  ]...)
}

# Only the containers are managed here. Values are added by hand
# (`gcloud secrets versions add`), so no secret ever sits in Terraform state.
resource "google_secret_manager_secret" "this" {
  for_each = var.secrets

  secret_id = each.key

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }
}

resource "google_secret_manager_secret_iam_member" "accessor" {
  for_each = local.bindings

  secret_id = google_secret_manager_secret.this[each.value.secret].id
  role      = "roles/secretmanager.secretAccessor"
  member    = each.value.member
}

output "secret_ids" {
  description = "Secret name => secret id, for Cloud Run secret references."
  value       = { for name, secret in google_secret_manager_secret.this : name => secret.secret_id }
}
