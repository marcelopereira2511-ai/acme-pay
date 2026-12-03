variable "name" {
  type = string
}

variable "project_id" {
  type = string
}

variable "project_number" {
  type = string
}

variable "github_repository" {
  description = "owner/name of the only repository allowed to deploy. Shown in names; the check uses the id."
  type        = string
}

variable "github_repository_id" {
  description = "Numeric id of that repository. A name can be renamed and taken; the id cannot."
  type        = string
}

variable "deploy_branch" {
  description = "The only branch whose workflows may deploy."
  type        = string
}

variable "registry_location" {
  type = string
}

variable "registry_name" {
  type = string
}

variable "runtime_service_accounts" {
  description = "Service accounts the deployed services and jobs run as: a fixed key => the account's full name."
  type        = map(string)
}

# GitHub Actions authenticates with a short-lived OIDC token. No service
# account key is ever created or stored.
resource "google_iam_workload_identity_pool" "github" {
  workload_identity_pool_id = "${var.name}-github"
  display_name              = "GitHub Actions"
}

resource "google_iam_workload_identity_pool_provider" "github" {
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github"
  display_name                       = "GitHub OIDC"

  attribute_mapping = {
    "google.subject"          = "assertion.sub"
    "attribute.repository"    = "assertion.repository"
    "attribute.repository_id" = "assertion.repository_id"
    "attribute.ref"           = "assertion.ref"
  }

  # Threat model F2: only this repository, named by its id, and only workflows
  # running on the deploy branch. A workflow added on any other branch gets no
  # token at all. Protect the branch on GitHub so this means something (C9).
  attribute_condition = "assertion.repository_id == \"${var.github_repository_id}\" && assertion.ref == \"refs/heads/${var.deploy_branch}\""

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_service_account" "deployer" {
  account_id   = "${var.name}-deployer"
  display_name = "Acme Pay deploy pipeline"
}

resource "google_service_account_iam_member" "github_impersonation" {
  service_account_id = google_service_account.deployer.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/projects/${var.project_number}/locations/global/workloadIdentityPools/${google_iam_workload_identity_pool.github.workload_identity_pool_id}/attribute.repository_id/${var.github_repository_id}"
}

# Deploying a Cloud Run revision needs run.developer on the project. Acting as a
# service account is granted on the runtime accounts one by one, not on the
# project, so the pipeline cannot deploy something that runs as, say, the
# scheduler or itself.
resource "google_project_iam_member" "deployer_run" {
  project = var.project_id
  role    = "roles/run.developer"
  member  = google_service_account.deployer.member
}

resource "google_service_account_iam_member" "deployer_acts_as" {
  for_each = var.runtime_service_accounts

  service_account_id = each.value
  role               = "roles/iam.serviceAccountUser"
  member             = google_service_account.deployer.member
}

# Pushes images to this project's one repository, and nowhere else.
resource "google_artifact_registry_repository_iam_member" "deployer_push" {
  location   = var.registry_location
  repository = var.registry_name
  role       = "roles/artifactregistry.writer"
  member     = google_service_account.deployer.member
}

output "provider_name" {
  value = google_iam_workload_identity_pool_provider.github.name
}

output "deployer_email" {
  value = google_service_account.deployer.email
}
