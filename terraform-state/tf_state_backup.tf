#region State ファイルのバックアップ先となる R2 バケット

resource "cloudflare_r2_bucket" "state_backup" {
  account_id    = local.cloudflare_account_id
  name          = "clov3r-cc--terraform-state-backup"
  location      = "apac"
  storage_class = "Standard"
  force_destroy = false

  lifecycle {
    prevent_destroy = true
  }
}

// 14 日間、アップロードされた State ファイルをロックし、読み取り専用とする
resource "cloudflare_r2_bucket_lock" "state_backup" {
  account_id  = local.cloudflare_account_id
  bucket_name = cloudflare_r2_bucket.state_backup.name

  rules = [{
    id      = "terraform-state-snapshots-14-days"
    enabled = true
    prefix  = "snapshots/"
    condition = {
      type            = "Age"
      max_age_seconds = 14 * 24 * 60 * 60
    }
  }]
}

// 30 日経過した State ファイルを自動削除する
resource "cloudflare_r2_bucket_lifecycle" "state_backup" {
  account_id  = local.cloudflare_account_id
  bucket_name = cloudflare_r2_bucket.state_backup.name

  rules = [{
    id      = "delete-state-snapshots-after-30-days"
    enabled = true
    conditions = {
      prefix = "snapshots/"
    }
    delete_objects_transition = {
      condition = {
        type    = "Age"
        max_age = 30 * 24 * 60 * 60
      }
    }
  }]
}

#endregion

#region State fileのバックアップを実行する Worker

resource "cloudflare_workers_kv_namespace" "state_backup_status" {
  account_id = local.cloudflare_account_id
  title      = "clov3r-cc-terraform-state-backup-status"
}

resource "cloudflare_workers_script" "state_backup" {
  account_id         = local.cloudflare_account_id
  script_name        = "clov3r-cc-terraform-state-backup"
  content            = file("${path.module}/worker/dist/state_backup_worker.mjs")
  main_module        = "state_backup_worker.mjs"
  compatibility_date = "2026-12-22"

  bindings = [
    {
      name        = "SOURCE_BUCKET"
      type        = "r2_bucket"
      bucket_name = cloudflare_r2_bucket.state.name
    },
    {
      name        = "BACKUP_BUCKET"
      type        = "r2_bucket"
      bucket_name = cloudflare_r2_bucket.state_backup.name
    },
    {
      name         = "BACKUP_STATUS"
      type         = "kv_namespace"
      namespace_id = cloudflare_workers_kv_namespace.state_backup_status.id
    },
  ]

  observability = {
    enabled = true
    logs = {
      enabled = true
      head_sampling_rate = 1
      invocation_logs = true
      persist = true
    }
    traces = {
      enabled = false
    }
    issues = {
      enabled = true
    }
  }
}

resource "cloudflare_workers_script_subdomain" "state_backup" {
  account_id       = local.cloudflare_account_id
  script_name      = cloudflare_workers_script.state_backup.script_name
  enabled          = true
  previews_enabled = false
}

resource "cloudflare_workers_cron_trigger" "state_backup" {
  account_id  = local.cloudflare_account_id
  script_name = cloudflare_workers_script.state_backup.script_name

  schedules = [{
    # 毎日 3:00 UTC （12:00 JST）に実行する
    # https://crontab.guru/#0_3_*_*_*
    cron = "0 3 * * *"
  }]
}

#endregion
