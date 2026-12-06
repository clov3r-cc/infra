#region Cloudflare

variable "cloudflare_api_token" {
  description = "An API token for Cloudflare."
  type        = string
  sensitive   = true
  ephemeral   = true
}

#endregion

#region Oracle Cloud

variable "oracle_cloud_api_fingerprint" {
  description = "Fingerprint of OCI API private key for Tenancy"
  type        = string
  sensitive   = true
}

variable "oracle_cloud_api_private_key" {
  description = "base64 encoded OCI API private key used for Tenancy"
  type        = string
  sensitive   = true
}

variable "oracle_cloud_user_id" {
  description = "User ID that Terraform will use to create resources for Tenancy"
  type        = string
  sensitive   = true
}

#endregion
