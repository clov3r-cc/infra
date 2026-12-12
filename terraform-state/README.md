# terraform-state

OpenTofu 自身の state を保存する Cloudflare R2 バケットを管理する。

## state の保存パス

R2 バケット `clov3r-cc--terraform-state` に、bootstrap と通常の Terraform 用で別々の state を保存する。

| 管理対象 | 作業ディレクトリ | R2 内の state object key | lock object key |
| --- | --- | --- | --- |
| Bootstrap | `terraform-state/` | `bootstrap/terraform.tfstate` | `bootstrap/terraform.tfstate.tflock` |
| 通常の Terraform | `../terraform/` | `terraform/terraform.tfstate` | `terraform/terraform.tfstate.tflock` |

lock object は `use_lockfile = true` により、OpenTofu の実行中に作成される。

## state の保護

- バケット名は `clov3r-cc--terraform-state`。
- バケット削除を OpenTofu で実行できないよう `prevent_destroy` を設定している。
- R2 の S3 API は条件付き書き込みに対応しているため、`backend.tf` で OpenTofu の lock file を有効にしている。
- R2 は S3 の `PutBucketVersioning` に対応していないため、state の履歴は別バケットへの定期バックアップで保管する。
- R2 バケットは既定で非公開であり、この構成では公開アクセスを設定しない。

## state のバックアップ

- `clov3r-cc--terraform-state-backup` に、Worker Cron が毎日 03:00 UTC にスナップショットを保存する。
- Worker の TypeScript source は `worker/src/state_backup_worker.ts` に置き、build した `worker/dist/state_backup_worker.mjs` を OpenTofu でアップロードする。`mise run worker:build` は `worker/wrangler.jsonc` から runtime・binding 型を生成してからコンパイルする。Wrangler 設定は型生成用で、binding 名・Cron・compatibility date を OpenTofu 設定と同期させる。Worker の配備設定は OpenTofu が管理する。
- 初回は `mise run worker:install` で package-lock に固定した依存関係を導入する。`mise run worker:test` は Cloudflare Workers Vitest integration で、Worker runtime上のR2/KV bindingを使ってテストする。Lintとformatは `worker:lint-check` / `worker:lint-fix`、`worker:format-check` / `worker:format-fix` の対で実行できる。`tf:*` mise tasks はOpenTofuを実行する前にWorkerをbuildする。
- source bucket を一覧取得し、key が `terraform.tfstate` で終わる object を全てバックアップする。`bootstrap/terraform.tfstate` は必須とし、他のstate keyは存在するものを対象にする。
- スナップショットは `snapshots/<元のstate key>/<UTC timestamp>-<uuid>` に保存する。`.tflock` を含むstate以外のobjectは除外し、除外数は `/healthz` の `skipped_objects` に記録する。
- `snapshots/` 以下の object は14日間ロックし、30日後に lifecycle rule で削除する。
- Worker の実行状態は別の Workers KV namespace に保存し、Worker の `GET /healthz` endpoint から状態だけを返す。state 本文とエラー詳細は endpoint に含めない。
- `/healthz` は `last_attempt_at`、`last_attempt_status`、`last_success_at`、コピー・スキップ・失敗 object 数を返す。timestamp は Unix epoch 秒。
- バックアップ失敗は status に記録され、Worker invocation も失敗として扱われる。Zabbix HTTP agent は `last_attempt_status = "failed"`、`running` が1時間以上継続、または `last_success_at` が30時間以上古い場合を検知する想定。
- Zabbix から Discord への通知は、Zabbix 側の Discord webhook media type と action で行う。Discord webhook URL は Zabbix 側に置き、この repository や Worker には保存しない。
- この repository では Worker endpoint まで管理し、Zabbix の item・trigger・media type は管理しない。Zabbix server または proxy から endpoint への HTTPS 接続が必要。`workers.dev` を使う場合、HTTP agent の User-Agent に識別可能な値を設定する。
- バックアップバケットは元バケットと同じ Cloudflare アカウントにあるため、アカウント侵害に対する別系統の保護ではない。

バックアップから復元する場合は、まず OpenTofu の実行を止める。Cloudflare Dashboard の R2 で必要な snapshot object をダウンロードし、元バケットの対応する state key にアップロードする。その後 `mise run tf:exec state list` で state を確認してから OpenTofu の実行を再開する。復元用のローカルファイルには state と同じ秘密情報が含まれるため、復元後に削除する。

## credentials

認証情報は用途ごとに分け、SOPS と age で暗号化して保存する。

- ルートの `secrets.sops.yaml`: `AWS_ACCESS_KEY_ID` と `AWS_SECRET_ACCESS_KEY`。両方の R2 backend が使う。
- `terraform-state/secrets.sops.yaml`: `TF_VAR_cloudflare_api_token`。このディレクトリの Cloudflare provider が使う。

ルートの `.sops.yaml` には age の公開鍵だけを置く。age 秘密鍵は Doppler の `personal-secrets/prd` に `SOPS_AGE_KEY` として保存し、SOPS 実行時に Doppler 経由で渡す。

```sh
# repository root: R2 backend credentials
mise run doppler:run sops secrets.sops.yaml

# terraform-state/: Cloudflare provider token
cd terraform-state
mise run doppler:run sops secrets.sops.yaml
```

初期値は空なので、初回の plan 前に各ファイルへ計三つの実値を入力して保存する。

ルートの `mise.toml` に `doppler:run` と共通の `tf:exec` テンプレートを定義する。`tf:init/plan/apply` は各ディレクトリに置き、それぞれの `tf:exec` を呼ぶ。`terraform-state/` の `tf:exec` は Worker を build してから、ルートの R2 backend credentials とこのディレクトリの Cloudflare token を OpenTofu に渡す。`terraform/` の `tf:exec` はルートの R2 backend credentials だけを渡す。

```sh
mise run tf:plan
```

`mise` タスクからも実行できる。任意のサブコマンドと引数は `tf:exec` に渡す。

```sh
mise run tf:exec state list
```

### R2 バケット自体を作成・管理するために使用するトークン

1. Cloudflare ダッシュボードの **設定 > アカウント設定 > Access 管理 > アカウント API トークン** を開き、**トークンを作成** を選ぶ。
2. **最初から作成** を選び、アカウントポリシーに次の権限を追加する。対象アカウントだけに絞る。
   - `Workers R2 Storage`: `Write`
   - `Workers スクリプト`: `Write`
   - `Workers KV Storage`: `Write`
3. 有効期限を **1年** とする。
4. **概要に進む** を選ぶ。
5. **トークンを作成する** を選ぶ。
6. 表示されたトークンをコピーする。トークンの値は作成時に一度だけ表示される。
7. `mise run doppler:run sops secrets.sops.yaml` を実行し、`TF_VAR_cloudflare_api_token` にトークンを設定する。

### R2 バケットに state を格納・更新するために使用するトークン

1. ダッシュボードの **ストレージとデータベース > R2 オブジェクトストレージ > 概要** を開き、**アカウント詳細** のところにある **API トークンを管理** を選ぶ。
2. **Account API トークンを作成** を選ぶ。
3. アクセス許可を **オブジェクト読み取りと書き込み**、バケットの指定を **特定のバケットにのみ適用** にして `clov3r-cc--terraform-state` を選ぶ。
4. TTL を **1年** にする。
5. **Account API トークンを作成する** を選ぶ。
6. アクセス キー ID と、シークレット アクセス キーをコピーする。シークレット アクセス キーは再表示できない。
7. repository root で `mise run doppler:run sops secrets.sops.yaml` を実行し、値を `AWS_ACCESS_KEY_ID` と `AWS_SECRET_ACCESS_KEY` に設定する。

## 初回作成

R2 バケットを作成する。初回 apply はローカル state で行う。

```sh
cat > backend_override.tf <<'EOF'
terraform {
  backend "local" {}
}
EOF

mise run tf:exec init -reconfigure
mise run tf:plan
mise run tf:apply
```

次に、ローカル state から、作成した R2 バケットの中に state を移行する。

```sh
rm backend_override.tf
mise run doppler:run sops secrets.sops.yaml

mise run tf:exec init -migrate-state
```

移行が成功したら、R2 backend から state を読めることを確認し、不要になったローカル state とバックアップを削除する。

```sh
mise run tf:exec state list
rm -f terraform.tfstate terraform.tfstate.backup
```

以降は、R2 backend 用の S3 API credentials と、Cloudflare provider 用の API token の両方が必要になる。

backend は S3 API credentials で state を読み書きし、provider は API token で R2 バケットの状態を確認・管理する。

```sh
mise run tf:plan
```

plan の内容を確認し、反映する場合は apply を実行する。

```sh
mise run tf:apply
```

ローカル state と `.terraform/` は Git に追加しない。

## 参考

- [OpenTofu S3 backend](https://opentofu.org/docs/language/settings/backends/s3/)
- [Cloudflare API token の作成](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/)
- [Cloudflare R2 API token と権限](https://developers.cloudflare.com/r2/api/tokens/)
- [Cloudflare R2 の条件付き操作](https://developers.cloudflare.com/r2/api/s3/conditional-operations/)
- [Cloudflare R2 の S3 API 対応状況](https://developers.cloudflare.com/r2/api/s3/api/)
- [Cloudflare R2 bucket locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/)
- [Cloudflare Workers Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
- [Zabbix HTTP agent](https://www.zabbix.com/documentation/current/en/manual/config/items/itemtypes/http)
- [Zabbix Discord webhook](https://www.zabbix.com/integrations/discord)
