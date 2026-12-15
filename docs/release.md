# アプリを GitHub Releases で出す

3pino Works のアプリ（デスクトップ・Android）は、GitHub Releases で配る。ストアには出さない。出す OS・形式はアプリごとに違う（Kakiume は Android も AppImage も無い）。
共通の手順は、このリポジトリの**アクション**と**ツール**にまとめてある。アプリの `release.yml` は、それを呼ぶ形にして、アプリ固有の部分（ビルドの設定・同梱物の確認・サーバーなど）だけを持つ。
アプリ固有の手順は、各アプリの `CONTRIBUTING.md` と `docs/release.md` に書く。

## 流れ

タグ `vX.Y.Z` を push すると、`release.yml` が次を行う。公開は**最後の 1 回だけ**。

1. **版の照合と、下書きのリリース**（アクション `release-create`）: タグと、`scripts/version-files.txt` に並べた各ファイルの版がそろっているか。違えば止める。そろっていれば、下書きのリリースを作る（作成時のレスポンスから ID を受け取る。下書きはタグで検索できないことがあるため）
2. **ビルド**（Linux・Windows・Android など。並列）: 署名つきで作り、下書きへ載せる。Android があるアプリは、アクション `android-apk`
3. **公開**（アクション `release-publish`）: アプリが出す形式（`bundles`）の `.sig` から `latest.json` を作って添付し、下書きを外して「最新（latest）」にする

`latest.json` の無いリリースを、利用者が見ることはない。手で動かした（タグではない）ときは、版の照合とビルドだけをして、リリースは作らない。

## 版を上げる

アプリの `scripts/version-files.txt` に、版を持つファイルを 1 行に 1 つ並べる（リポジトリの根からの相対パス。`#` で始まる行はコメント）。`*.json`（最上位の `version`。`package-lock.json` は、根のパッケージの `packages[""].version` も）と `Cargo.toml`（最初の `version = "…"`）を使える。`bump` は、一覧の `Cargo.toml` の近くの `Cargo.lock` も更新する。`Cargo.toml` は一覧に無いが、版を記録している `Cargo.lock` があるときは、`lock <ディレクトリ>` の行で足す。`package.json` を並べたら、隣の `package-lock.json` も並べる（`bump` が `package.json` だけを書くと、lock に古い版が残る）。

```text
# The files that hold the app's version (see 3pino/works docs/release.md)
app/src-tauri/tauri.conf.json
app/package.json
app/package-lock.json
Cargo.toml
lock app/src-tauri
```

```sh
npx --yes -p github:3pino/works#v0.17.3 release-version bump 0.3.0   # すべてのファイルを 0.3.0 にして、Cargo.lock も更新する
git commit -am "v0.3.0" && git push
git tag -a v0.3.0 -m "..." && git push origin v0.3.0                  # ここから release.yml が動く
```

同じ一覧を、`release-create`（版の照合）と `release-version bump` が使うので、「上げ忘れ」と「照合の対象の違い」が起きない。`release-version check [vX.Y.Z]` で、手元でも照合できる。タグを付けない `release-version check` は、一覧のファイルどうしの版がそろっているかを確かめる。版を持つリポジトリは、これを CI で動かす（[conventions.md](conventions.md) の「GitHub Actions」）。

## ベータ版

版を `X.Y.Z-beta.N`（例 `0.3.0-beta.1`）にすると、ベータ版として出る。手順は同じ（`release-version bump 0.3.0-beta.1`、タグ `v0.3.0-beta.1`）。

- 下書きも公開も**プレリリース**になり、「最新」にはならない。`releases/latest`（とその `latest.json`）は、前の正式版から変わらない。なので、各アプリの更新確認には出ない
- 入れるのは Pinohub から（「アプリ」→「ベータ版」をオン。`releases.atom` でプレリリースを見つける）
- 版の並びは semver: `0.3.0-beta.1` < `0.3.0-beta.2` < `0.3.0`。ベータ版を入れた人にも、正式版 `0.3.0` が更新として出る
- Android の versionCode は `-beta.N` を見ない（ベータ版と正式版で同じ）。上書きのインストールはできる
- `beta` 以外（`rc`・`alpha`）や、`+` のビルド情報は使わない

## アクション

どれも `3pino/works/.github/actions/<名前>@<タグ>` で呼ぶ。**タグ（版）で固定**し、`main` を直に読まない。

| アクション | 役目 | 主な入力 |
| --- | --- | --- |
| `release-create` | 版の照合と、下書きのリリース。`checkout` のあとに置く | `app`、`body`（任意）。出力 `version`・`release-id` |
| `android-apk` | 署名つきの APK を作り、タグのときは下書きへ載せる。Gradle の依存はキャッシュする（Maven Central の 429 は、同じ runner では待っても続くことがあるため。キーの頭 `gradle-<OS>-` はアプリの `ci.yml` の Gradle のキャッシュと同じにする。`main` の CI が保存したものを、タグの実行が使う）。`checkout`・Node・Java 21・Rust（`aarch64-linux-android`）・`npm ci` のあとに置く | `app`、`version`、`keystore-base64`・`keystore-password`（Secrets）、`key-alias`、`project-path`、`sdk-packages`、`upload-artifact` |
| `release-publish` | `latest.json` を作って添付し、下書きを外して公開する（ベータ版はプレリリースとして）。`needs` に全ビルドを入れる。`checkout` は要らない | `app`、`version` |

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
        uses: 3pino/works/.github/actions/release-create@v0.17.3
        with:
          app: fixplor

  android:
    needs: create-release
    runs-on: ubuntu-26.04
    steps:
      # checkout, setup-node, setup-java, rust-toolchain, npm ci ...
      - uses: 3pino/works/.github/actions/android-apk@v0.17.3
        with:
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
      - uses: 3pino/works/.github/actions/release-publish@v0.17.3
        with:
          app: fixplor
          version: ${{ needs.create-release.outputs.version }}
```

デスクトップのビルド（`tauri-apps/tauri-action`）は、アプリごとに設定（作業場所・依存ライブラリ・キャッシュ）が違うので、アプリの `release.yml` に書く。`releaseId` には `release-create` の出力を渡す。

`tauri-action` を使わず、自分でビルドして載せてもよい（Kakiume: IME 本体の C++・Rust と、ツールの Tauri を合わせて 1 つの `.deb`・インストーラーにする）。そのときも、配布物と `.sig` を下の「名前」で下書きへ載せれば（`gh release upload <タグ> <ファイル>`）、`release-publish` がそのまま使える。

### 出す形式が違うアプリ

`release-publish` の `bundles` に、アプリが出す形式を並べる（`appimage`・`deb`・`nsis`。既定は 3 つとも）。並べた形式の `.sig` が無ければ、公開を止める。

| `bundles` | `latest.json` の platform |
| --- | --- |
| `appimage` | `linux-x86_64`・`linux-x86_64-appimage` |
| `deb` | `linux-x86_64-deb` |
| `nsis` | `windows-x86_64`・`windows-x86_64-nsis` |

```yaml
      - uses: 3pino/works/.github/actions/release-publish@v0.17.3
        with:
          app: kakiume
          version: ${{ needs.create-release.outputs.version }}
          bundles: deb nsis   # IME はシステムへ入れるので、AppImage は出さない
```

## 決まり

- **版**: 1.2.3 の形（ベータ版は 1.2.3-beta.1）。`version-files.txt` の全ファイルで同じ値にする。タグは先頭に `v`
- **名前**: 配布物は `<app>_<版>_amd64.deb`・`<app>_<版>_amd64.AppImage`・`<app>_<版>_x64-setup.exe`・`<app>_<版>_android-arm64.apk`。`latest.json` を作るツールと、アプリの更新（`apk-updater`）がこの名前を前提にする
- **更新の署名**: Tauri の更新用の鍵（minisign）。公開鍵は `tauri.conf.json` の `plugins.updater.pubkey`。秘密鍵は Secrets `TAURI_SIGNING_PRIVATE_KEY`・`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
- **鍵をなくす・変えると、配った利用者へ更新を届けられない**。控えをリポジトリの外の安全な場所に持つ
- **各ビルドのジョブは `latest.json` を書かない**（`uploadUpdaterJson: false`）。`release-publish` で 1 回だけ作る
- **「最新」はアプリのリリースだけ**。プラグインなど別のリリースは `--latest=false` で作る。`releases/latest/download/latest.json` が見つからなくなるため
- **Android**: 署名つきの APK を載せる。同じ鍵でないとアップデートとして入らない。鍵は Secrets（`ANDROID_KEYSTORE_BASE64`・`ANDROID_KEYSTORE_PASSWORD`、別名を変えるなら `ANDROID_KEY_ALIAS`）。アプリの `gen/android/app/build.gradle.kts` は、`<APP>_KEYSTORE`・`<APP>_KEYSTORE_PASSWORD`・`<APP>_KEY_ALIAS`（`APP` は大文字のアプリ名）の環境変数から署名の設定を読む。`android-apk` が、この環境変数を設定する
- **Windows のコード署名はしていない**（SmartScreen の警告が出る）。更新の署名とは別
- **Ubuntu の版**: GitHub Actions の Ubuntu は、アプリのビルド・CI とも `ubuntu-26.04`（2027 年度末まで）。`ubuntu-latest` は使わない（版がずれる）。Linux の配布物は Ubuntu 26.04 以降向けになる（ビルドした環境の glibc より古い環境では動かない）。サーバー（pino-works-server）だけは例外で、`ubuntu-22.04`
- **GitHub Actions の版**: `checkout`・`setup-node`・`setup-java` などは、最新の版にそろえる（アプリごとにずらさない）。[conventions.md](conventions.md) の `check-pins` で確かめる。リリースする前にも実行する

## ツール

- [`scripts/release-version.mjs`](../scripts/release-version.mjs)（`release-version bump <X.Y.Z>`・`release-version check [<vX.Y.Z>]`）: 上の「版を上げる」
- [`scripts/release-create-draft.sh`](../scripts/release-create-draft.sh) `<TAG> <NAME> <REPO> [BODY]`: 下書きを作って、ID を出す
- [`scripts/release-latest-json.sh`](../scripts/release-latest-json.sh) `<TAG> <VERSION> <REPO> <APP> [BUNDLES]`: 下書きの `.sig` から `latest.json` を作る（`BUNDLES` は「出す形式が違うアプリ」の `bundles`）
- [`scripts/retry-transient.sh`](../scripts/retry-transient.sh) `<command> [args...]`: Maven の 429 など一時的な失敗のときだけ、待ってやり直す（既定は 5 回・合計約 10 分）（`android-apk` が使う）

## 出したあとの確認

```sh
curl -sL https://github.com/3pino/<app>/releases/latest/download/latest.json | jq '.version, (.platforms | keys)'
```

期待する版と、アプリが出す形式の platform（既定の 3 つなら 5 つ）が出れば、アプリはこの版を見つけられる。
