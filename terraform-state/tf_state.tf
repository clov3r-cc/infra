resource "cloudflare_r2_bucket" "state" {
  account_id    = local.cloudflare_account_id
  name          = "clov3r-cc--terraform-state"
  location      = "apac"
  storage_class = "Standard"
  force_destroy = false

  lifecycle {
    prevent_destroy = true
  }
}
