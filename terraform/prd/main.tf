# NOTE: account_id、zone_id は非シークレット
# https://github.com/cloudflare/wrangler-legacy/issues/209#issuecomment-541654484

#region Cloudflare

data "cloudflare_account" "me" {
  account_id = "fff06038a70892193e0fa1e9e270436a"
}

data "cloudflare_zone" "clov3r-cc" {
  zone_id = "b52fd73ec52e35fea1807a173e33e93a"
}

#endregion

#region Oracle Cloud

# ap-osaka-1 has only one availability domain
data "oci_identity_availability_domain" "ad" {
  compartment_id = local.oracle_cloud_tenancy_id
  ad_number      = 1
}

#endregion


locals {
  #region Oracle Cloud

  oracle_cloud_tenancy_id = "ocid1.tenancy.oc1..aaaaaaaa3vcsovo36fpa7kf42sljmsypxgwrp37lowwl27g5n7pgy765krba"
  # Oracle-Linux-10.1-aarch64-2026.05.28-0
  oracle_cloud_vm_image_id = "ocid1.image.oc1.ap-osaka-1.aaaaaaaaqy46tkhf54avftir3d3vk54vzcrd5rl43s6wrzhuuu67yngenuka"

  #endregion
}
