# Placeholder values so `terraform plan` can run before a Google Cloud account
# exists. Copy to a git-ignored *.tfvars file and replace them before applying.
project_id        = "acme-pay-example"
project_number    = "000000000000"
billing_account   = "000000-000000-000000"
github_repository = "example-owner/acme-pay"
alert_email       = "alerts@example.com"
public_web_url    = "https://acme-pay-web-example.a.run.app"
auth_issuer       = "https://example-ref.supabase.co/auth/v1"
