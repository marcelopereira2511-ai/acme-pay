output "service_urls" {
  description = "The run.app URL of each service."
  value       = { for name, service in module.service : name => service.url }
}

output "registry" {
  description = "Where the pipeline pushes images."
  value       = local.registry
}

output "workload_identity_provider" {
  description = "Value for the workload_identity_provider input of google-github-actions/auth."
  value       = module.ci_identity.provider_name
}

output "deployer_service_account" {
  description = "Service account the pipeline impersonates."
  value       = module.ci_identity.deployer_email
}
