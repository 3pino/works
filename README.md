# 3pino Works

**3pino Works** の一覧。

## アプリ

| アプリ | 役目 |
| --- | --- |
| [disnans](https://github.com/3pino/disnans) | Discord代替のSNS |
| [fixplor](https://github.com/3pino/fixplor) | ファイルエクスプローラー |
| [kakiume](https://github.com/3pino/kakiume) | 日本語 IME（Windows の TSF・Linux の fcitx5）と、辞書・設定を編集するツール。Android は無い |
| [offsave](https://github.com/3pino/offsave) | 友達どうしで、お互いのスクリーンタイムを見守るアプリ |
| [pinohub](https://github.com/3pino/pinohub) | スーパーアプリ: tailnet と AdGuard の常駐、Shizuku でのアプリのインストールと更新、3pino Works Server のアドレスの管理。通知の配達・デバイスどうしのやり取りは作っているところ。GPL-3.0 |
| [widfull](https://github.com/3pino/widfull) | Android のロック画面・通知画面とクイック設定・ランチャーを、まとめてカスタマイズする。Android だけ（ベータ版） |

## サーバー

| サーバー | 役目 |
| --- | --- |
| [pino-works-server](https://github.com/3pino/pino-works-server) | 3pino Works Server。disnans・offsave・pinohub のサーバーを 1 つのプロセスに載せたもの（`/disnans`・`/offsave`・`/pinohub`） |

## 共通パッケージ

- [@3pino/design-system](https://github.com/3pino/design-system)
- [@3pino/ui-kit-web](https://github.com/3pino/ui-kit-web)
- [@3pino/app-kit-web](https://github.com/3pino/app-kit-web)
- [@3pino/viewer-kit-web](https://github.com/3pino/viewer-kit-web)

## 共通の Tauri プラグイン（Rust・Kotlin）

- [3pino/tauri-kit](https://github.com/3pino/tauri-kit): `lib.rs` の定型の `tauri-kit`（単一インスタンス・更新の登録・デバイスの事実・開発者ツール）と、`apk-updater`・`haptics`・`pinohub`（pinohub へのサーバーの問い合わせと、pinohub が渡す通知の受け口）

## アクション（GitHub Actions）

リリースの共通の手順。詳しくは [docs/release.md](docs/release.md)。`3pino/works/.github/actions/<名前>@<タグ>` で呼ぶ。

| アクション | 役目 |
| --- | --- |
| [release-create](.github/actions/release-create/action.yml) | 版の照合と、下書きのリリース |
| [android-apk](.github/actions/android-apk/action.yml) | 署名つきの APK を作って、下書きへ載せる |
| [release-publish](.github/actions/release-publish/action.yml) | `latest.json` を作って、下書きを公開する |

## 文書

- [docs/packages.md](docs/packages.md): 共通パッケージの早見表と、どこに置くか
- [docs/release.md](docs/release.md): GitHub Releases で出す手順と決まり
- [docs/conventions.md](docs/conventions.md): そのほかの共通の決まり

## ツール

| ツール | 使い方 |
| --- | --- |
| [scripts/release-version.mjs](scripts/release-version.mjs) | 版を持つファイル（アプリの `scripts/version-files.txt`）をそろえて上げる（`bump`）・タグと照合する（`check`） |
| [scripts/release-create-draft.sh](scripts/release-create-draft.sh) | 下書きのリリースを作って、ID を出す |
| [scripts/release-latest-json.sh](scripts/release-latest-json.sh) | リリースの `.sig` から Tauri の `latest.json` を作る |
| [scripts/make-app-icons.mjs](scripts/make-app-icons.mjs) | 線画の `icon.svg` と `--hue` から、アプリアイコン一式とファビコンを作る（`inkscape` が要る） |
| [scripts/check-docs.mjs](scripts/check-docs.mjs) | Markdown の相対リンクとアンカーを検査する |
| [scripts/check-typos.mjs](scripts/check-typos.mjs) | 共通の [scripts/typos.tsv](scripts/typos.tsv)（誤字）と、アプリの `scripts/typos.tsv`（任意・追加分）の語を、git 管理のファイルから探す |
| [scripts/check-pins.mjs](scripts/check-pins.mjs) | 3pino のリポジトリと `actions/*` の固定が最新の版か、`package-lock.json` がその版を持っているかを確かめる（`--fix` で書き換える） |
| [scripts/retry-transient.sh](scripts/retry-transient.sh) | 一時的な失敗（429）を待ってやり直す |


## ライセンス

MIT
