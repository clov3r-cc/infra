terraform {
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5"
    }
  }
}

variable "cloudflare_api_token" {
  description = "Cloudflare API token used to manage R2 buckets, Workers, and Workers KV."
  type        = string
  sensitive   = true
}

provider "cloudflare" {
  api_token = var.cloudflare_api_token
}

locals {
  cloudflare_account_id = "fff06038a70892193e0fa1e9e270436a"
}
