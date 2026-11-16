locals {
  registry      = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.containers.repository_id}"
  backend_image = "${local.registry}/backend:${var.image_tag}"

  backend_secret_env = {
    DATABASE_URL = "database-url"
    REDIS_URL    = "redis-url"
  }

  # api, webhooks and worker share one image and differ by entrypoint (ADR 0002).
  services = {
    api = {
      image      = local.backend_image
      args       = ["node", "dist/api/main.js"]
      port       = 8080
      public     = true
      secret_env = merge(local.backend_secret_env, { STRIPE_SECRET_KEY = "stripe-secret-key" })
    }
    webhooks = {
      image      = local.backend_image
      args       = ["node", "dist/webhooks/main.js"]
      port       = 8080
      public     = true
      secret_env = local.backend_secret_env
    }
    worker = {
      image      = local.backend_image
      args       = ["node", "dist/worker/main.js"]
      port       = 8080
      public     = false
      secret_env = merge(local.backend_secret_env, { STRIPE_SECRET_KEY = "stripe-secret-key" })
    }
    web = {
      image      = "${local.registry}/web:${var.image_tag}"
      args       = []
      port       = 3000
      public     = true
      secret_env = {}
    }
    agents = {
      image      = "${local.registry}/agents:${var.image_tag}"
      args       = []
      port       = 8090
      public     = false
      secret_env = {}
    }
  }

  # Plain (non-secret) settings that only some services read.
  service_env = {
    api = {
      AUTH_ISSUER    = var.auth_issuer
      AUTH_JWKS_URL  = "${var.auth_issuer}/.well-known/jwks.json"
      PUBLIC_WEB_URL = var.public_web_url
    }
  }

  # Which services may read each secret, derived from the map above.
  secret_names = toset(flatten([for service in values(local.services) : values(service.secret_env)]))
  secret_accessors = {
    for secret in local.secret_names : secret => [
      for service_name, service in local.services : service_name
      if contains(values(service.secret_env), secret)
    ]
  }
}

resource "google_project_service" "enabled" {
  for_each = toset([
    "artifactregistry.googleapis.com",
    "bigquery.googleapis.com",
    "billingbudgets.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "compute.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "monitoring.googleapis.com",
    "pubsub.googleapis.com",
    "run.googleapis.com",
    "secretmanager.googleapis.com",
    "servicenetworking.googleapis.com",
    "serviceusage.googleapis.com",
    "sqladmin.googleapis.com",
  ])

  service            = each.value
  disable_on_destroy = false
}

resource "google_artifact_registry_repository" "containers" {
  repository_id = var.name
  location      = var.region
  format        = "DOCKER"
  description   = "Container images for the five services."

  depends_on = [google_project_service.enabled]
}

# One service account per service, so each gets only the access it needs.
resource "google_service_account" "service" {
  for_each = local.services

  account_id   = "${var.name}-${each.key}"
  display_name = "Acme Pay ${each.key}"

  depends_on = [google_project_service.enabled]
}

module "network" {
  source = "./modules/network"

  name   = var.name
  region = var.region

  depends_on = [google_project_service.enabled]
}

module "secrets" {
  source = "./modules/secrets"

  region = var.region
  secrets = {
    for secret, service_names in local.secret_accessors : secret => [
      for service_name in service_names : google_service_account.service[service_name].member
    ]
  }

  depends_on = [google_project_service.enabled]
}

module "cloud_sql" {
  source = "./modules/cloud_sql"

  name                = var.name
  region              = var.region
  tier                = var.sql_tier
  network_id          = module.network.network_id
  deletion_protection = var.sql_deletion_protection

  # The instance needs the private services connection to exist first.
  depends_on = [module.network]
}

module "pubsub" {
  source = "./modules/pubsub"

  name           = var.name
  project_number = var.project_number
  publishers     = [google_service_account.service["worker"].member]

  depends_on = [google_project_service.enabled]
}

module "service" {
  source   = "./modules/cloud_run"
  for_each = local.services

  name                  = "${var.name}-${each.key}"
  region                = var.region
  image                 = each.value.image
  args                  = each.value.args
  port                  = each.value.port
  public                = each.value.public
  service_account_email = google_service_account.service[each.key].email
  network_id            = module.network.network_id
  subnetwork_id         = module.network.subnetwork_id
  min_instances         = var.min_instances
  max_instances         = var.max_instances
  secret_env            = { for env_name, secret in each.value.secret_env : env_name => module.secrets.secret_ids[secret] }
  env = merge(
    { PUBSUB_PROJECT_ID = var.project_id },
    try(local.service_env[each.key], {}),
  )
}

module "bigquery" {
  source = "./modules/bigquery"

  name   = var.name
  region = var.region

  depends_on = [google_project_service.enabled]
}

module "monitoring" {
  source = "./modules/monitoring"

  name                     = var.name
  project_id               = var.project_id
  billing_account          = var.billing_account
  budget_usd               = var.budget_usd
  alert_email              = var.alert_email
  dead_letter_subscription = module.pubsub.dead_letter_subscription

  depends_on = [google_project_service.enabled]
}

module "ci_identity" {
  source = "./modules/ci_identity"

  name              = var.name
  project_id        = var.project_id
  project_number    = var.project_number
  github_repository = var.github_repository

  depends_on = [google_project_service.enabled]
}
