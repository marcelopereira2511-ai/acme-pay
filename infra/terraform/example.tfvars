# Placeholder values so `terraform plan` can run before a Google Cloud account
# exists. Copy to a git-ignored *.tfvars file and replace them before applying.
project_id               = "acme-pay-example"
project_number           = "000000000000"
billing_account          = "000000-000000-000000"
github_repository        = "example-owner/acme-pay"
github_repository_id     = "000000000"
alert_email              = "alerts@example.com"
auth_issuer              = "https://example-ref.supabase.co/auth/v1"
supabase_url             = "https://example-ref.supabase.co"
supabase_publishable_key = "sb_publishable_example"
vertex_model             = "gemini-example-model"
