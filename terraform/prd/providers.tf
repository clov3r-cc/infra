terraform {
  required_version = ">= 1.10.0"

  cloud {
    organization = "clov3r-cc"

    workspaces {
      name = "infra-prod"
    }
  }

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "5.30.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "3.9.1"
    }
    oci = {
      source  = "oracle/oci"
      version = "9.16.0"
    }
    ansible = {
      source  = "ansible/ansible"
      version = "1.5.2"
    }
  }
}

provider "cloudflare" {
  api_token = var.cloudflare_api_token
}

provider "random" {
}

provider "oci" {
  tenancy_ocid = local.oracle_cloud_tenancy_id
  user_ocid    = var.oracle_cloud_user_id
  fingerprint  = var.oracle_cloud_api_fingerprint
  private_key  = base64decode(var.oracle_cloud_api_private_key)
  region       = "ap-osaka-1"
}
