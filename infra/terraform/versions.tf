terraform {
  required_version = ">= 1.9"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }

  # The bucket is passed at init time: terraform init -backend-config="bucket=<name>"
  # Create it by hand once, with object versioning on, before the first init.
  backend "gcs" {
    prefix = "acme-pay"
  }
}

provider "google" {
  project = var.project_id
  region  = var.region

  # Needed by the billing budget API.
  user_project_override = true
  billing_project       = var.project_id
}
