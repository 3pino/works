# アプリを GitHub Releases で出す

最終更新: v0.29.6

3pino Works のアプリ（デスクトップ・Android）は、GitHub Releases で配る。ストアには出さない。デスクトップの配布物は、Linux が `.deb`、Windows がインストーラー。出す OS はアプリごとに違う（Kakiume は Android が無く、Widfull は Android のみ）。
共通の手順は、このリポジトリの**アクション**と**ツール**にまとめてある。アプリの `release.yml` は、それを呼ぶ形にして、アプリ固有の部分（ビルドの設定・同梱物の確認・サーバーなど）のみを持つ。
アプリ固有の手順は、各アプリの `CONTRIBUTING.md` にまとめ、詳しい手順は `development/` に置く。

## 流れ

タグ `vX.Y.Z` を push すると、`release.yml` が次を行う。公開は**最後の 1 回のみ**。

1. **版の照合と、下書きのリリース**（アクション `release-create`）: タグと、`scripts/version-files.txt` に並べた各ファイルの版がそろっているか。違えば止める。タグのときは、古い固定が無いか（`check-pins --strict`。[確認したベータ版から正式版を出す](#確認したベータ版から正式版を出す)ときは警告）も確認する。問題が無ければ、下書きのリリースを作る（作成時のレスポンスから ID を受け取る。下書きはタグで検索できないことがあるため）
2. **ビルド**（Linux・Windows・Android など。並列）: 署名つきで作り、下書きへ載せる（アクション `tauri-build`）
3. **公開**（アクション `release-publish`）: アプリが出す形式（`bundles`）の `.sig` から `latest.json` を作って添付し、下書きを外して「最新（latest）」にする

デスクトップの更新に使う `latest.json` は公開前に添付する。手で動かした（タグではない）ときは、版の照合とビルドのみを行い、リリースは作らない。

## 版を上げる

アプリの `scripts/version-files.txt` に、版を持つファイルを 1 行に 1 つ並べる（リポジトリの根からの相対パス。`#` で始まる行はコメント）。`*.json`（最上位の `version`。`package-lock.json` は、根のパッケージの `packages[""].version` も）と `Cargo.toml`（最初の `version = "…"`）を使える。`bump` は、一覧の `Cargo.toml` の近くの `Cargo.lock` も更新する。`Cargo.toml` は一覧に無いが、版を記録している `Cargo.lock` があるときは、`lock <ディレクトリ>` の行で足す。`package.json` を並べたら、隣の `package-lock.json` も並べる（`bump` が `package.json` のみを書くと、lock に古い版が残る）。

```text
# The files that hold the app's version (see 3pino/works docs/release.md)
app/src-tauri/tauri.conf.json
app/package.json
app/package-lock.json
Cargo.toml
lock app/src-tauri
```

```sh
npx --yes -p github:3pino/works#v0.29.6 release-version bump 0.3.0   # すべてのファイルを 0.3.0 にして、Cargo.lock も更新する
git commit -am "v0.3.0" && git push
git tag -a v0.3.0 -m "..." && git push origin v0.3.0                  # ここから release.yml が動く
```

同じ一覧を、`release-create`（版の照合）と `release-version bump` が使うので、「上げ忘れ」と「照合の対象の違い」が起きない。`release-version check [vX.Y.Z]` で、手元でも照合できる。タグを付けない `release-version check` は、一覧のファイルどうしの版がそろっているかを確認する。版を持つリポジトリは、これを CI で動かす（[conventions.md](conventions.md) の「GitHub Actions」）。

## ベータ版

版を `X.Y.Z-beta.N`（例 `0.3.0-beta.1`）にすると、ベータ版として出る。手順は同じ（`release-version bump 0.3.0-beta.1`、タグ `v0.3.0-beta.1`）。

- 下書きも公開も**プレリリース**になり、「最新」にはならない。`releases/latest`（とその `latest.json`）は、前の正式版から変わらない。なので、各アプリの更新確認には出ない
- 入れるのは Pinohub から（「アプリ」→「ベータ版」をオン。`releases.atom` でプレリリースを見つける）
- 版の並びは semver: `0.3.0-beta.1` < `0.3.0-beta.2` < `0.3.0`。ベータ版を入れた人にも、正式版 `0.3.0` が更新として出る
- Android の versionCode は `-beta.N` を見ない（ベータ版と正式版で同じ）。上書きのインストールはできる
- `beta` 以外（`rc`・`alpha`）や、`+` のビルド情報は使わない

## 確認したベータ版から正式版を出す

ベータ版のタグからブランチを作り、版のみを上げる。固定は上げず、`rollout` もしない。

```sh
git switch -c release/vX.Y.Z vX.Y.Z-beta.N
npx --yes -p github:3pino/works#v0.29.6 release-version bump X.Y.Z
```

あとは「版を上げる」と同じ。固定がそのベータ版と同じなら、新しいタグが出ていても `check-pins` は警告になる（[conventions.md](conventions.md) の「依存の版」）。

## アクション

どれも `3pino/works/.github/actions/<名前>@<タグ>` で呼ぶ。**タグ（版）で固定**し、`main` を直に読まない。

| アクション | 役目 | 主な入力 |
| --- | --- | --- |
| `release-create` | 版と固定の確認と、下書きのリリース。`checkout` のあとに置く | `app`、`body`（任意）。出力 `version`・`release-id` |
| `tauri-build` | Tauri のアプリを作る。Node・Rust（Android は Java も）の用意、`npm ci`、ビルドまでを 1 つで行う。`checkout` と、アプリ独自の準備（ネイティブのライブラリの取得など）のあとに置く。`job` で何を作るか選ぶ（下の表）。CI の確認のビルドにも使う | `job`、`app`、`version`、`release-id`、`project-path`、`linux-packages`、署名の鍵（Secrets）。他の入力は下表の後に記載 |
| `release-publish` | `latest.json` を作って添付し、下書きを外して公開する（ベータ版はプレリリースとして）。`needs` に全ビルドを入れる。`checkout` は要らない | `app`、`version`、`latest-json`（`false` で作らない）、`release-id`（下書きを ID で公開する） |

`tauri-build` の `job`:

| `job` | 作るもの | 使う場所 |
| --- | --- | --- |
| `desktop-release` | 署名つきの配布物（`tauri-action`）。タグのときは `release-id` の下書きへ載せる。`latest.json` は書かない。手動実行ではビルドのみ（`upload-artifact: true` で成果物として 14 日残す） | `release.yml`（Linux・Windows） |
| `desktop-check` | `tauri build --no-bundle`（鍵は要らない） | `ci.yml` |
| `android-release` | 署名つきの APK（aarch64）と、R8 の [`mapping.txt`](#android-のスタックを復元する)。タグのときは下書きへ載せる | `release.yml` |
| `android-debug` | デバッグの APK と、Kotlin の単体テスト（`gradle-tests`） | `ci.yml` |

他の入力: `rust-workspaces`・`cache-key`（Rust のキャッシュ。タグのときは保存しない。他のタグから読めないため）、`rust-components`（`clippy` など）、`updater-artifacts`（タグのときのみ `createUpdaterArtifacts` を `true` にする。鍵の無いビルドを通すため）、`sdk-packages`、`android-target`、`ndk-version`・`java-version`（既定は [android.json](../android.json) と同じ）。

Android の Gradle の依存はキャッシュする（Maven Central の 429 は、同じ runner では待っても続くことがあるため）。キーはジョブによらず同じなので、`main` の CI（`android-debug`）が保存したものを、タグの実行が使う。

再利用ワークフロー（`workflow_call`）にしなかったのは、呼ばれた側から自分の版（タグ）が分からず、works のアクションを同じ版で呼べないため（`github.job_workflow_sha` が空になることを確認した）。アプリごとの違い（Disnans のコマンドラインの確認、Pinohub のネイティブのライブラリの取得など）は、`tauri-build` の前後のステップとしてアプリの `release.yml` に書く。

```yaml
jobs:
  create-release:
    runs-on: ubuntu-26.04
    outputs:
      release_id: ${{ steps.create.outputs.release-id }}
      version: ${{ steps.create.outputs.version }}
    steps:
      - uses: actions/checkout@v7
      - id: create
        uses: 3pino/works/.github/actions/release-create@v0.29.6
        with:
          app: fixplor

  desktop:
    needs: create-release
    strategy:
      fail-fast: false
      matrix:
        os: [ubuntu-26.04, windows-latest]
    runs-on: ${{ matrix.os }}
    steps:
      - uses: actions/checkout@v7
      - uses: 3pino/works/.github/actions/tauri-build@v0.29.6
        with:
          job: desktop-release
          app: fixplor
          version: ${{ needs.create-release.outputs.version }}
          release-id: ${{ needs.create-release.outputs.release_id }}
          tauri-signing-private-key: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}
          tauri-signing-private-key-password: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}

  android:
    needs: create-release
    runs-on: ubuntu-26.04
    steps:
      - uses: actions/checkout@v7
      - uses: 3pino/works/.github/actions/tauri-build@v0.29.6
        with:
          job: android-release
          app: fixplor
          version: ${{ needs.create-release.outputs.version }}
          keystore-base64: ${{ secrets.ANDROID_KEYSTORE_BASE64 }}
          keystore-password: ${{ secrets.ANDROID_KEYSTORE_PASSWORD }}
          key-alias: ${{ secrets.ANDROID_KEY_ALIAS }}

  publish:
    needs: [create-release, desktop, android]
    if: startsWith(github.ref, 'refs/tags/v')
    runs-on: ubuntu-26.04
    steps:
      - uses: 3pino/works/.github/actions/release-publish@v0.29.6
        with:
          app: fixplor
          version: ${{ needs.create-release.outputs.version }}
```

`tauri-build` を使わず、自分でビルドして載せてもよい（Kakiume: IME 本体の C++・Rust と、ツールの Tauri を合わせて 1 つの `.deb`・インストーラーにする）。そのときも、配布物と `.sig` を下の「名前」で下書きへ載せれば（`gh release upload <タグ> <ファイル>`）、`release-publish` がそのまま使える。

### 出す形式

`release-publish` の `bundles` に、アプリが出す形式を並べる（`deb`・`nsis`。既定は両方）。並べた形式の `.sig` が無ければ、公開を止める。

| `bundles` | `latest.json` の platform |
| --- | --- |
| `deb` | `linux-x86_64-deb` |
| `nsis` | `windows-x86_64`・`windows-x86_64-nsis` |

デスクトップの配布物が無いアプリ（Widfull は Android のみ）と、Tauri ではないもの（pino-works-server）は、`latest-json: false` にする。`release-create` を使わずに下書きを作ったときは、その ID を `release-id` に渡す（下書きはタグで検索できないことがあるため）。

```yaml
      - uses: 3pino/works/.github/actions/release-publish@v0.29.6
        with:
          app: widfull
          version: ${{ needs.create-release.outputs.version }}
          latest-json: false
```

## ルール

- **版**: 1.2.3 の形（ベータ版は 1.2.3-beta.1）。`version-files.txt` の全ファイルで同じ値にする。タグは先頭に `v`
- **名前**: 配布物は `<app>_<版>_amd64.deb`・`<app>_<版>_x64-setup.exe`・`<app>_<版>_android-arm64.apk`。`latest.json` を作るツールと、アプリの更新（`apk-updater`）がこの名前を前提にする
- **更新の署名**: Tauri の更新用の鍵（minisign）。公開鍵は `tauri.conf.json` の `plugins.updater.pubkey`。秘密鍵は Secrets `TAURI_SIGNING_PRIVATE_KEY`・`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
- **鍵をなくす・変えると、配った利用者へ更新を届けられない**。控えをリポジトリの外の安全な場所に持つ
- **各ビルドのジョブは `latest.json` を書かない**（`uploadUpdaterJson: false`）。`release-publish` で 1 回のみ作る
- **「最新」はアプリの正式リリースのみ**。プラグインなど別のリリースは `--latest=false` で作る。`releases/latest/download/latest.json` が見つからなくなるため
- **Android**: 署名つきの APK を載せる。同じ鍵でないとアップデートとして入らない。鍵は Secrets（`ANDROID_KEYSTORE_BASE64`・`ANDROID_KEYSTORE_PASSWORD`、別名を変えるなら `ANDROID_KEY_ALIAS`）。アプリの `gen/android/app/build.gradle.kts` は、`<APP>_KEYSTORE`・`<APP>_KEYSTORE_PASSWORD`・`<APP>_KEY_ALIAS`（`APP` は大文字のアプリ名）の環境変数から署名の設定を読む。`tauri-build`（`android-release`）が、この環境変数を設定する
- **Windows のコード署名はしていない**（SmartScreen の警告が出る）。更新の署名とは別
- **Ubuntu の版**: GitHub Actions の Ubuntu は、アプリのビルド・CI とも `ubuntu-26.04`（2027 年度末まで）。`ubuntu-latest` は使わない（版がずれる）。Linux の配布物は Ubuntu 26.04 以降向けになる（ビルドした環境の glibc より古い環境では動かない）。サーバー（pino-works-server）のみ例外で、`ubuntu-22.04`
- **GitHub Actions の版**: `checkout`・`setup-node`・`setup-java` などは、最新の版にそろえる（アプリごとにずらさない）。[conventions.md](conventions.md) の `check-pins` で確認する。版を上げる前に `check-pins --strict` を実行する（版を公開するときは、古い固定は失敗になる）。`release-create` を使わないタグのワークフロー（プラグインなど）は、手順に `check-pins` を足す

## ツール

- [`scripts/release-version.mjs`](../scripts/release-version.mjs)（`release-version bump <X.Y.Z>`・`release-version check [<vX.Y.Z>]`）: 上の「版を上げる」
- [`scripts/release-create-draft.sh`](../scripts/release-create-draft.sh) `<TAG> <NAME> <REPO> [BODY]`: 下書きを作って、ID を出す
- [`scripts/release-latest-json.sh`](../scripts/release-latest-json.sh) `<TAG> <VERSION> <REPO> <APP> [BUNDLES]`: 下書きの `.sig` から `latest.json` を作る（`BUNDLES` は「出す形式」の `bundles`）
- [`scripts/release-android-mapping.sh`](../scripts/release-android-mapping.sh) `<APK> <MAPPING> <OUT>`: R8 が作った APK なら、同じビルドの `mapping.txt` かを確認して圧縮する（`tauri-build` が使う）
- [`scripts/retry-transient.sh`](../scripts/retry-transient.sh) `<command> [args...]`: Maven の 429・5xx や、Gradle のプラグインを取得できないときなど、一時的な失敗のときのみ、待ってやり直す（既定は 5 回・合計約 10 分。どのリポジトリにも無いプラグインの版は、やり直さない）（`tauri-build` が使う）

## 出したあとの確認

```sh
curl -sL https://github.com/3pino/<app>/releases/latest/download/latest.json | jq '.version, (.platforms | keys)'
```

期待する版と、アプリが出す形式の platform（既定の 2 つなら 3 つ）が出れば、アプリはこの版を見つけられる。

## Android のスタックを復元する

R8 を使うアプリの APK では、`crash.log`・`native.log` のスタックの行番号が、ソースの行と違う（一部のクラス名と関数名も短くなる）。`tauri-build`（`android-release`）は、公開する APK と同じビルドの `mapping.txt` を、`<app>_<版>_android-arm64-mapping.txt.gz` としてリリースに添付する。R8 を使うのに `mapping.txt` が無いときは、リリースを失敗にする。

1. 版を確認する（`crash.log` は項目の `version:`、`native.log` はレポートの版）
2. その版の `mapping.txt` を取り、`# pg_map_id` がスタックの `r8-map-id-` の後ろと同じことを確認する。`retrace` は照合せず、別の版のファイルでは誤った行に復元する

   ```sh
   gh release download v<版> -R 3pino/<app> -p '*-mapping.txt.gz'
   gunzip <app>_<版>_android-arm64-mapping.txt.gz
   grep -m1 pg_map_id <app>_<版>_android-arm64-mapping.txt
   ```

3. `crash.log`・`native.log` のスタックをファイルにし、`retrace`（Android SDK の command-line tools）を動かす。ログの他の行は、そのまま出る

   ```sh
   "$ANDROID_HOME/cmdline-tools/latest/bin/retrace" <app>_<版>_android-arm64-mapping.txt stack.txt
   ```
