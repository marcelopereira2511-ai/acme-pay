variable "project_id" {
  description = "Google Cloud project id."
  type        = string
}

variable "project_number" {
  description = "Google Cloud project number. Passed in, not looked up, so that planning needs no API call."
  type        = string
}

variable "billing_account" {
  description = "Billing account id the budget alert is attached to."
  type        = string
}

variable "region" {
  description = "Region for every resource. Data stays in the EU."
  type        = string
  default     = "europe-west4"
}

variable "name" {
  description = "Prefix for resource names."
  type        = string
  default     = "acme-pay"
}

variable "image_tag" {
  description = "Container image tag deployed on first apply. Later deploys are done by the pipeline."
  type        = string
  default     = "latest"
}

variable "github_repository" {
  description = "owner/name of the GitHub repository allowed to deploy."
  type        = string
}

variable "github_repository_id" {
  description = "Numeric id of that repository (gh api repos/<owner>/<name> --jq .id). The deploy identity trusts the id, which cannot be renamed or reused."
  type        = string
}

variable "deploy_branch" {
  description = "The only branch whose workflows may deploy (threat model F2)."
  type        = string
  default     = "main"
}

variable "auth_issuer" {
  description = "Supabase Auth issuer, https://<project-ref>.supabase.co/auth/v1. Public value; the API only verifies tokens."
  type        = string
}

variable "supabase_url" {
  description = "Supabase project address, https://<project-ref>.supabase.co. Public value."
  type        = string
}

variable "supabase_publishable_key" {
  description = "Supabase publishable key (sb_publishable_...). Public by design: row-level security protects the data, not this key."
  type        = string
}

variable "auth_admin_key_enabled" {
  description = "Give the API the Supabase secret key (secret auth-admin-key) so account erasure works. Off: erasure answers 503 (ADR 0017)."
  type        = bool
  default     = false
}

variable "vertex_model" {
  description = "The Gemini model on Vertex AI the agents use (ADR 0024). Check Vertex AI's current model list before applying; the evals record which one ran."
  type        = string
}

variable "session_max_age_seconds" {
  description = "The longest a sign-in may last, counted from when it began (ADR 0047). The API refuses to start in the cloud without it. 900 (15 minutes) to 2592000 (30 days)."
  type        = number
  default     = 43200

  validation {
    condition     = var.session_max_age_seconds >= 900 && var.session_max_age_seconds <= 2592000 && floor(var.session_max_age_seconds) == var.session_max_age_seconds
    error_message = "session_max_age_seconds must be a whole number of seconds from 900 to 2592000."
  }
}

variable "vertex_region" {
  description = "Region of the Vertex AI endpoint. Not the same as `region`: the Gemini 3.x models are not offered in europe-west4, and the global endpoint would take the data out of the EU. Checked on 2026-12-04: gemini-3.5-flash answers in europe-west3."
  type        = string
  default     = "europe-west3"

  validation {
    # The same list as EU_REGIONS in services/agents/src/agents/main.py (London and Zurich are not in the EU).
    condition = contains([
      "europe-west1", "europe-west3", "europe-west4", "europe-west8", "europe-west9", "europe-west10",
      "europe-west12", "europe-north1", "europe-north2", "europe-southwest1", "europe-central2",
    ], var.vertex_region)
    error_message = "vertex_region must be a region in the EU: the data stays in the EU (ADR 0027)."
  }
}

variable "trust_proxy_hops" {
  description = "Proxies in front of the backend services. Cloud Run's front end is one. Measure it once deployed and record the value (threat model F9)."
  type        = number
  default     = 1
}

variable "alert_email" {
  description = "Address that receives monitoring and budget alerts."
  type        = string
}

variable "budget_usd" {
  description = "Monthly budget that triggers alerts. An alert, not a hard cap."
  type        = number
  default     = 50
}

variable "budget_currency" {
  description = "Currency of the billing account (the budget API refuses any other)."
  type        = string
  default     = "USD"
}

variable "max_instances" {
  description = "Upper bound of instances per Cloud Run service. A cost brake."
  type        = number
  default     = 2
}

variable "min_instances" {
  description = "Lower bound of instances per Cloud Run service. Zero outside demos and load tests."
  type        = number
  default     = 0
}

variable "warm_services" {
  description = "Services that keep one instance running, so the first visit after a pause does not pay a cold start. Empty by default (zero cost): an idle instance of 1 vCPU and 512 MiB costs a few dollars a month, so name only what a demo needs, normally web and api."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for name in var.warm_services : contains(["api", "web", "webhooks", "worker", "agents"], name)])
    error_message = "warm_services may only hold api, web, webhooks, worker and agents."
  }
}

variable "memory_by_service" {
  description = "Memory limit of a service when it needs more than the default of 512Mi, for example { api = \"1Gi\" }."
  type        = map(string)
  default     = {}

  validation {
    condition     = alltrue([for name in keys(var.memory_by_service) : contains(["api", "web", "webhooks", "worker", "agents"], name)])
    error_message = "memory_by_service may only name api, web, webhooks, worker and agents; a misspelt name would be ignored."
  }
}

variable "sql_tier" {
  description = "Cloud SQL machine tier. Raise it for the load test and record the value used."
  type        = string
  default     = "db-f1-micro"
}

variable "sql_deletion_protection" {
  description = "Blocks accidental deletion of the database instance."
  type        = bool
  default     = true
}
