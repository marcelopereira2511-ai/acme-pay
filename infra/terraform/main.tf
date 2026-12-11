locals {
  registry      = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.containers.repository_id}"
  backend_image = "${local.registry}/backend:${var.image_tag}"

  # Cloud Run's deterministic address for a service, known before it exists, so
  # services can name each other (and the scheduler the worker) in one apply.
  service_names = ["api", "webhooks", "worker", "web", "agents"]
  run_url       = { for name in local.service_names : name => "https://${var.name}-${name}-${var.project_number}.${var.region}.run.app" }

  # Every backend service in the cloud: the checks that only make sense there,
  # and how many proxies stand in front (Cloud Run's front end appends the
  # caller to X-Forwarded-For). Measure it once deployed (threat model F9).
  cloud_env = {
    RUNTIME          = "cloud"
    TRUST_PROXY_HOPS = tostring(var.trust_proxy_hops)
  }

  # One database secret per role (threat model F1): the API, the receiver and
  # the worker connect as three different roles, so a secret one service reads
  # opens only that service's role. The admin key is optional (erasure answers
  # 503 without it, ADR 0017).
  services = {
    api = {
      image  = local.backend_image
      args   = ["node", "dist/api/main.js"]
      port   = 8080
      public = true
      secret_env = merge(
        {
          DATABASE_URL      = "database-url-app"
          REDIS_URL         = "redis-url-api"
          STRIPE_SECRET_KEY = "stripe-secret-key"
          # The key an endpoint's signing secret is derived from, shown once when it is made (ADR 0041).
          WEBHOOK_SIGNING_KEY = "webhook-signing-key"
        },
        var.auth_admin_key_enabled ? { AUTH_ADMIN_KEY = "auth-admin-key" } : {},
      )
      env = merge(local.cloud_env, {
        AUTH_ISSUER    = var.auth_issuer
        AUTH_JWKS_URL  = "${var.auth_issuer}/.well-known/jwks.json"
        PUBLIC_WEB_URL = local.run_url.web
        # How long a sign-in may last (ADR 0047). The API refuses to start in the cloud without it.
        SESSION_MAX_AGE_SECONDS = tostring(var.session_max_age_seconds)
        # The support assistant, reached with the API's own identity (ADR 0024).
        AGENTS_URL = local.run_url.agents
      })
    }
    webhooks = {
      image  = local.backend_image
      args   = ["node", "dist/webhooks/main.js"]
      port   = 8080
      public = true
      secret_env = {
        DATABASE_URL          = "database-url-webhook"
        REDIS_URL             = "redis-url-webhooks"
        STRIPE_WEBHOOK_SECRET = "stripe-webhook-secret"
      }
      env = local.cloud_env
    }
    worker = {
      image  = local.backend_image
      args   = ["node", "dist/worker/main.js"]
      port   = 8080
      public = false
      secret_env = {
        DATABASE_URL        = "database-url-system"
        STRIPE_SECRET_KEY   = "stripe-secret-key"
        WEBHOOK_SIGNING_KEY = "webhook-signing-key"
      }
      # Tasks are authorised by the scheduler's identity token, checked twice:
      # by Cloud Run (invoker) and by the worker (audience and account).
      env = merge(local.cloud_env, {
        PUBSUB_PROJECT_ID  = var.project_id
        PUBSUB_TOPIC       = module.pubsub.topic_name
        TASK_OIDC_AUDIENCE = local.run_url.worker
        TASK_OIDC_EMAIL    = google_service_account.scheduler.email
      })
    }
    web = {
      image  = "${local.registry}/web:${var.image_tag}"
      args   = []
      port   = 3000
      public = true
      secret_env = {
        ALTCHA_HMAC_SECRET = "altcha-hmac-secret"
        REDIS_URL          = "redis-url-web"
      }
      # The Supabase address and publishable key are public values: the
      # dashboard's server signs people in, and row-level security protects data.
      env = {
        RUNTIME                              = "cloud"
        API_URL                              = local.run_url.api
        SITE_URL                             = local.run_url.web
        NEXT_PUBLIC_SUPABASE_URL             = var.supabase_url
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = var.supabase_publishable_key
      }
    }
    # Reads payments through the API with the asker's own token: no secret and no
    # database access of its own. Only the API may invoke it.
    agents = {
      image      = "${local.registry}/agents:${var.image_tag}"
      args       = []
      port       = 8090
      public     = false
      secret_env = {}
      env        = local.agent_env
    }
  }

  # Run once per release, before the new revisions take traffic. The migrator
  # owns the schema; the three role passwords it sets are the ones inside the
  # three database-url secrets, so each pair must hold the same value.
  jobs = {
    migrate = {
      image = local.backend_image
      args  = ["node", "dist/db/migrate.js"]
      env   = {}
      secret_env = {
        MIGRATION_DATABASE_URL    = "database-url-migrator"
        APP_DATABASE_PASSWORD     = "database-password-app"
        WEBHOOK_DATABASE_PASSWORD = "database-password-webhook"
        SYSTEM_DATABASE_PASSWORD  = "database-password-system"
        EVALS_DATABASE_PASSWORD   = "database-password-evals"
      }
    }
    # Runs the agents' test sets against the real model and stores the scores the
    # evals screen shows (ADR 0024). Started by hand after a deploy.
    evals = {
      image      = "${local.registry}/agents:${var.image_tag}"
      args       = ["python", "-m", "agents.evals.run"]
      secret_env = { EVALS_DATABASE_URL = "database-url-evals" }
      env        = local.agent_env
    }
    # Builds the warehouse's models in BigQuery from what the subscription wrote
    # (phase 7, ADR 0023). No secret: it authenticates as its own account.
    dbt = {
      image      = "${local.registry}/warehouse:${var.image_tag}"
      args       = []
      secret_env = {}
      env = {
        DBT_TARGET     = "bigquery"
        GCP_PROJECT_ID = var.project_id
        RAW_SCHEMA     = module.bigquery.dataset_id
        DBT_DATASET    = module.bigquery.marts_dataset_id
      }
    }
  }

  # Which identities may read each secret, derived from the two maps above.
  secret_readers = merge(
    { for name, service in local.services : "service-${name}" => values(service.secret_env) },
    { for name, job in local.jobs : "job-${name}" => values(job.secret_env) },
  )
  secret_names = toset(flatten(values(local.secret_readers)))
  secret_accessors = {
    for secret in local.secret_names : secret => [
      for reader, secrets in local.secret_readers : reader if contains(secrets, secret)
    ]
  }
  reader_members = merge(
    { for name, account in google_service_account.service : "service-${name}" => account.member },
    { for name, account in google_service_account.job : "job-${name}" => account.member },
  )

  # What an agent needs to reach the API and its model.
  agent_env = {
    RUNTIME        = "cloud"
    API_URL        = local.run_url.api
    VERTEX_PROJECT = var.project_id
    VERTEX_REGION  = var.vertex_region
    VERTEX_MODEL   = var.vertex_model
  }

  # Who may invoke each private service.
  invokers = {
    worker = [google_service_account.scheduler.member]
    agents = [google_service_account.service["api"].member]
  }

  # The worker's routes and how often the scheduler calls each. A run of deliveries stops starting
  # sends after WEBHOOK_RUN_BUDGET_MS (25 s by default), inside the 60 s the scheduler waits.
  worker_tasks = {
    inbox      = "* * * * *"
    outbox     = "* * * * *"
    deliveries = "* * * * *"
    emails     = "* * * * *"
    reconcile  = "*/5 * * * *"
    retention  = "17 * * * *"
  }
}

resource "google_project_service" "enabled" {
  for_each = toset([
    "artifactregistry.googleapis.com",
    "bigquery.googleapis.com",
    "billingbudgets.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "cloudscheduler.googleapis.com",
    "compute.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "aiplatform.googleapis.com",
    "logging.googleapis.com",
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

# One service account per service and per job, so each gets only the access it needs.
resource "google_service_account" "service" {
  # Keyed by the static list, not the services map: that map names the
  # scheduler and the topic, which would make a cycle.
  for_each = toset(local.service_names)

  account_id   = "${var.name}-${each.key}"
  display_name = "Acme Pay ${each.key}"

  depends_on = [google_project_service.enabled]
}

resource "google_service_account" "job" {
  for_each = local.jobs

  account_id   = "${var.name}-job-${each.key}"
  display_name = "Acme Pay job ${each.key}"

  depends_on = [google_project_service.enabled]
}

# The scheduler's identity: the only one allowed to run the worker's tasks, and to
# start the dbt job.
resource "google_service_account" "scheduler" {
  account_id   = "${var.name}-scheduler"
  display_name = "Acme Pay scheduler"

  depends_on = [google_project_service.enabled]
}

# Only the two that talk to the model may call Vertex AI. The predefined role is broader
# than generateContent (it can manage Vertex resources); a custom role with only
# aiplatform.endpoints.predict would be narrower and is not built.
resource "google_project_iam_member" "vertex_user" {
  for_each = {
    agents = google_service_account.service["agents"].member
    evals  = google_service_account.job["evals"].member
  }

  project = var.project_id
  role    = "roles/aiplatform.user"
  member  = each.value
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
    for secret, readers in local.secret_accessors : secret => [
      for reader in readers : local.reader_members[reader]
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
  # Pub/Sub writes every event straight into the raw table: no loader runs in the cloud.
  bigquery_table = module.bigquery.raw_table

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
  invokers              = lookup(local.invokers, each.key, [])
  service_account_email = google_service_account.service[each.key].email
  network_id            = module.network.network_id
  subnetwork_id         = module.network.subnetwork_id
  min_instances         = contains(var.warm_services, each.key) ? max(1, var.min_instances) : var.min_instances
  max_instances         = var.max_instances
  memory                = lookup(var.memory_by_service, each.key, "512Mi")
  secret_env            = { for env_name, secret in each.value.secret_env : env_name => module.secrets.secret_ids[secret] }
  env                   = each.value.env
}

resource "google_cloud_run_v2_job" "this" {
  for_each = local.jobs

  name                = "${var.name}-${each.key}"
  location            = var.region
  deletion_protection = false

  template {
    task_count = 1

    template {
      service_account = google_service_account.job[each.key].email
      max_retries     = 0
      timeout         = "600s"

      vpc_access {
        egress = "PRIVATE_RANGES_ONLY"

        network_interfaces {
          network    = module.network.network_id
          subnetwork = module.network.subnetwork_id
        }
      }

      containers {
        image = each.value.image
        args  = length(each.value.args) > 0 ? each.value.args : null

        dynamic "env" {
          for_each = each.value.env
          content {
            name  = env.key
            value = env.value
          }
        }

        dynamic "env" {
          for_each = each.value.secret_env
          content {
            name = env.key
            value_source {
              secret_key_ref {
                secret  = module.secrets.secret_ids[env.value]
                version = "latest"
              }
            }
          }
        }
      }
    }
  }

  # The pipeline sets the image of each release.
  lifecycle {
    ignore_changes = [
      client,
      client_version,
      template[0].template[0].containers[0].image,
    ]
  }

  depends_on = [google_project_service.enabled]
}

# The warehouse's models, rebuilt once a day through Cloud Run's own API.
resource "google_cloud_scheduler_job" "dbt" {
  name             = "${var.name}-dbt"
  region           = var.region
  schedule         = "30 3 * * *"
  time_zone        = "Etc/UTC"
  attempt_deadline = "60s"

  http_target {
    http_method = "POST"
    uri         = "https://run.googleapis.com/v2/projects/${var.project_id}/locations/${var.region}/jobs/${google_cloud_run_v2_job.this["dbt"].name}:run"

    oauth_token {
      service_account_email = google_service_account.scheduler.email
      scope                 = "https://www.googleapis.com/auth/cloud-platform"
    }
  }

  depends_on = [google_project_service.enabled]
}

resource "google_cloud_run_v2_job_iam_member" "scheduler_runs_dbt" {
  name     = google_cloud_run_v2_job.this["dbt"].name
  location = var.region
  role     = "roles/run.invoker"
  member   = google_service_account.scheduler.member
}

resource "google_cloud_scheduler_job" "worker_task" {
  for_each = local.worker_tasks

  name             = "${var.name}-worker-${each.key}"
  region           = var.region
  schedule         = each.value
  time_zone        = "Etc/UTC"
  attempt_deadline = "60s"

  # A run that fails is simply the next run's work; the tasks are idempotent.
  retry_config {
    retry_count = 0
  }

  http_target {
    http_method = "POST"
    uri         = "${local.run_url.worker}/tasks/${each.key}"

    oidc_token {
      service_account_email = google_service_account.scheduler.email
      audience              = local.run_url.worker
    }
  }

  depends_on = [google_project_service.enabled]
}

module "bigquery" {
  source = "./modules/bigquery"

  name           = var.name
  region         = var.region
  project_number = var.project_number
  # Reads the raw events, writes the marts, runs its own queries.
  dbt_member = google_service_account.job["dbt"].member

  depends_on = [google_project_service.enabled]
}

module "monitoring" {
  source = "./modules/monitoring"

  name                     = var.name
  project_id               = var.project_id
  project_number           = var.project_number
  billing_account          = var.billing_account
  budget_usd               = var.budget_usd
  budget_currency          = var.budget_currency
  alert_email              = var.alert_email
  dead_letter_subscription = module.pubsub.dead_letter_subscription

  depends_on = [google_project_service.enabled]
}

module "ci_identity" {
  source = "./modules/ci_identity"

  name                 = var.name
  project_id           = var.project_id
  project_number       = var.project_number
  github_repository    = var.github_repository
  github_repository_id = var.github_repository_id
  deploy_branch        = var.deploy_branch
  registry_location    = google_artifact_registry_repository.containers.location
  registry_name        = google_artifact_registry_repository.containers.name
  # The pipeline deploys a revision that runs as these accounts, and no other.
  runtime_service_accounts = merge(
    { for name, account in google_service_account.service : "service-${name}" => account.name },
    { for name, account in google_service_account.job : "job-${name}" => account.name },
  )

  depends_on = [google_project_service.enabled]
}

# Threat model F1: the plan fails if two services ever read the same database
# secret, which would put two of them on one role.
resource "terraform_data" "one_database_role_per_service" {
  lifecycle {
    precondition {
      condition     = length(distinct(local.database_secrets)) == length(local.database_secrets)
      error_message = "Two services share a database secret; give each its own role (threat model F1)."
    }
  }
}

locals {
  database_secrets = [
    for service in values(local.services) : service.secret_env.DATABASE_URL
    if contains(keys(service.secret_env), "DATABASE_URL")
  ]
}
