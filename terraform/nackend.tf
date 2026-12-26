terraform {
  backend "s3" {
    bucket = "clov3r-cc--terraform-state"
    key    = "terraform/terraform.tfstate"
    region = "auto"

    endpoints = {
      # Cloudflare R2 を指定する。
      # 英数字は Cloudflare のアカウント ID で、backend ブロックでは、Local Variable を参照できないため、べた書き
      s3 = "https://fff06038a70892193e0fa1e9e270436a.r2.cloudflarestorage.com"
    }

    # R2 の S3 認証情報は AWS STS では検証できないため、AWS への資格情報検証を省略する。
    skip_credentials_validation = true

    # R2 backend ではリージョンに `auto` を使うため、AWS のリージョン一覧との照合を省略する。
    skip_region_validation = true

    # R2 は AWS のアカウント ID 取得 API を提供しないため、STS 等への問い合わせを省略する。
    skip_requesting_account_id = true

    # 実行環境の EC2 Instance Metadata Service を使った認証情報探索を省略する。
    skip_metadata_api_check = true

    # AWS SDK の checksum 処理と R2 の S3 互換 API の差異による state upload の失敗を避ける。
    skip_s3_checksum = true

    # バケット名をホスト名ではなくパスに付け、Cloudflare のアカウント単位 endpoint をそのまま使う。
    use_path_style = true

    # 複数の OpenTofu 実行による state の同時更新を防ぐ。R2 の条件付き書き込みを使ってロックする。
    use_lockfile = true
  }
}
