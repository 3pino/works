# 3pino Works

最終更新: v0.29.6

**3pino Works** の一覧。

## アプリ

一覧の元は [apps.json](apps.json)（正式名称・説明・リポジトリ・色味・ロゴの線画・識別子・作る OS・署名の鍵）。他のリポジトリは、タグで固定して読むか、`check-app` で照らし合わせる。

| アプリ | 概要 |
| --- | --- |
| [Pinohub](https://github.com/3pino/pinohub) | 統合ハブ |
| [Disnans](https://github.com/3pino/disnans) | Discord の代わりの SNS |
| [Fixplor](https://github.com/3pino/fixplor) | ファイルエクスプローラー |
| [Hastrok](https://github.com/3pino/hastrok) | 手書きのクイックメモ |
| [Kakiume](https://github.com/3pino/kakiume) | 日本語 IME（fcitx5, Windows） |
| [Offsave](https://github.com/3pino/offsave) | 相互監視型スクリーンタイム |
| [Widfull](https://github.com/3pino/widfull) | ロック画面のカスタム (Android) |

## サーバー

| サーバー | 役目                                                                                 |
| --- | ---------------------------------------------------------------------------------- |
| [pino-works-server](https://github.com/3pino/pino-works-server) | 3pino Works Server。Pinohub・Disnans・Offsave のサーバー(`/pinohub`・`/disnans`・`/offsave`) |

## 共通パッケージ

- [@3pino/design-system](https://github.com/3pino/design-system)
- [@3pino/ui-kit-web](https://github.com/3pino/ui-kit-web)
- [@3pino/app-kit-web](https://github.com/3pino/app-kit-web)
- [@3pino/viewer-kit-web](https://github.com/3pino/viewer-kit-web)

## 共通の Tauri プラグイン（Rust・Kotlin）

- [3pino/tauri-kit](https://github.com/3pino/tauri-kit): `lib.rs` の定型の `tauri-kit` と、`apk-updater`・`haptics`・`shizuku`・`pinohub`・診断ログ（`diag`）・開発者 CLI（`dev`）・更新のときの終了と復元（`update-restart`）。Tauri を使わない CLI 向けの `pinohub-link` もここに置く

## アクション（GitHub Actions）

リリースの共通の手順。詳しくは [docs/release.md](docs/release.md)。`3pino/works/.github/actions/<名前>@<タグ>` で呼ぶ。

| アクション | 役目 |
| --- | --- |
| [release-create](.github/actions/release-create/action.yml) | 版の照合と、下書きのリリース |
| [tauri-build](.github/actions/tauri-build/action.yml) | Tauri のアプリを作る（デスクトップ・Android、リリース・CI の確認） |
| [release-publish](.github/actions/release-publish/action.yml) | `latest.json` を作って（作らないこともできる）、下書きを公開する |

## 文書

- [docs/packages.md](docs/packages.md): 共通パッケージの早見表と、どこに置くか
- [docs/themes.md](docs/themes.md): テーマの作り方
- [docs/release.md](docs/release.md): GitHub Releases で出す手順とルール
- [docs/conventions.md](docs/conventions.md): 文書の置き場所・確認した版の書き方など、全リポジトリ共通のルール

## ツール

| ツール | 使い方 |
| --- | --- |
| [scripts/release-version.mjs](scripts/release-version.mjs) | 版を持つファイル（アプリの `scripts/version-files.txt`）をそろえて上げる（`bump`）・タグと照合する（`check`） |
| [scripts/release-create-draft.sh](scripts/release-create-draft.sh) | 下書きのリリースを作って、ID を出す |
| [scripts/release-latest-json.sh](scripts/release-latest-json.sh) | リリースの `.sig` から Tauri の `latest.json` を作る |
| [scripts/release-android-mapping.sh](scripts/release-android-mapping.sh) | Android の APK を R8 で作ったときに、同じビルドの `mapping.txt` を圧縮する（`tauri-build` が使う） |
| [scripts/make-app-icons.mjs](scripts/make-app-icons.mjs) | 線画の `icon.svg` と `--hue` から、アプリアイコン一式とファビコンを作る（`inkscape` が要る） |
| [scripts/check-docs.mjs](scripts/check-docs.mjs) | Markdown の相対リンクとアンカーを検査する |
| [scripts/check-typos.mjs](scripts/check-typos.mjs) | 共通の [scripts/typos.tsv](scripts/typos.tsv)（誤字・言い回し・画面の言葉）と、アプリの `scripts/typos.tsv`（任意・追加分）の語を、git 管理のファイルから探す |
| [scripts/check-app.mjs](scripts/check-app.mjs) | アプリのリポジトリを [apps.json](apps.json) と照らし合わせる（`check-app <id>`: `icon.svg`・`--hue`・識別子・更新の鍵・作る OS・Linux のウィンドウのアイコン）。ui-kit-web では `check-app --brand-icons src/brandIcons.ts` |
| [scripts/check-pins.mjs](scripts/check-pins.mjs) | 3pino のリポジトリと `actions/*` の固定が最新の版か、`package-lock.json` がその版を持っているか、Android の版が [android.json](android.json) と同じかを確認する（`--fix` で書き換える）。古いだけの固定は、版を公開するとき以外と、固定がベータ版と同じ正式版では警告（[conventions.md](docs/conventions.md) の「依存の版」） |
| [scripts/check-push.mjs](scripts/check-push.mjs) | `ci.yml` の検査のうちコンパイルの要らないものと、Rust の clippy・試験（[check-rust](scripts/check-rust.mjs)）を、コミットに対して動かす（[hooks/pre-push](hooks/pre-push) が push のたびに使う。[仕様](docs/conventions.md#push-の前の検査)） |
| [scripts/retry-transient.sh](scripts/retry-transient.sh) | 一時的な失敗（429・5xx など）を待ってやり直す |
| [scripts/rollout.mjs](scripts/rollout.mjs) | 共通の部品と [apps.json](apps.json) の変更を、全リポジトリに PR で取り込む（[仕様](docs/conventions.md#変更の取り込み)） |


## ライセンス

MIT
