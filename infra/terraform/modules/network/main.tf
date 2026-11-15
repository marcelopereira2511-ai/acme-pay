variable "name" {
  type = string
}

variable "region" {
  type = string
}

variable "subnet_cidr" {
  description = "Range Cloud Run uses for Direct VPC egress."
  type        = string
  default     = "10.10.0.0/24"
}

resource "google_compute_network" "main" {
  name                    = "${var.name}-vpc"
  auto_create_subnetworks = false
}

# Cloud Run reaches the database through Direct VPC egress on this subnet.
# No serverless VPC connector: it is billed per instance-hour.
resource "google_compute_subnetwork" "run" {
  name                     = "${var.name}-run"
  region                   = var.region
  network                  = google_compute_network.main.id
  ip_cidr_range            = var.subnet_cidr
  private_ip_google_access = true
}

# Private services access: gives Cloud SQL a private IP inside the VPC.
resource "google_compute_global_address" "private_services" {
  name          = "${var.name}-private-services"
  purpose       = "VPC_PEERING"
  address_type  = "INTERNAL"
  prefix_length = 20
  network       = google_compute_network.main.id
}

resource "google_service_networking_connection" "private_services" {
  network                 = google_compute_network.main.id
  service                 = "servicenetworking.googleapis.com"
  reserved_peering_ranges = [google_compute_global_address.private_services.name]
}

output "network_id" {
  value = google_compute_network.main.id
}

output "subnetwork_id" {
  value = google_compute_subnetwork.run.id
}
