# 3pino Works

**3pino Works** の一覧とルール。

## アプリ

| アプリ | 役目 |
| --- | --- |
| [disnans](https://github.com/3pino/disnans) | Discord代替のSNS |
| [fixplor](https://github.com/3pino/fixplor) | ファイルエクスプローラー |
| [offsave](https://github.com/3pino/offsave) | 友達どうしで、お互いのスクリーンタイムを見守るアプリ |

## 共通パッケージ

- [@3pino/design-system](https://github.com/3pino/design-system)
- [@3pino/ui-kit-web](https://github.com/3pino/ui-kit-web)
- [@3pino/app-kit-web](https://github.com/3pino/app-kit-web)
- [@3pino/viewer-kit-web](https://github.com/3pino/viewer-kit-web)

## 共通の Tauri プラグイン（Rust・Kotlin）

- [3pino/tauri-kit](https://github.com/3pino/tauri-kit): `lib.rs` の定型の `tauri-kit`（単一インスタンス・更新の登録・デバイスの事実・開発者ツール）と、Android で APK を取ってインストーラーを開く `apk-updater`（disnans・fixplor・offsave）と、操作の合図の振動の `haptics`（disnans・fixplor）

## 文書

- [docs/packages.md](docs/packages.md): 共通パッケージの早見表と、どこに置くか
- [docs/release.md](docs/release.md): GitHub Releases で出す手順と決まり
- [docs/conventions.md](docs/conventions.md): そのほかの共通の決まり

## ツール

| ツール | 使い方 |
| --- | --- |
| [scripts/release-latest-json.sh](scripts/release-latest-json.sh) | リリースの `.sig` から Tauri の `latest.json` を作る |
| [scripts/make-app-icons.mjs](scripts/make-app-icons.mjs) | 線画の `icon.svg` と `--hue` から、アプリアイコン一式とファビコンを作る（`inkscape` が要る） |
| [scripts/check-docs.mjs](scripts/check-docs.mjs) | Markdown の相対リンクとアンカーを検査する |
| [scripts/check-typos.mjs](scripts/check-typos.mjs) | 共通の [scripts/typos.tsv](scripts/typos.tsv)（誤字）と、アプリの `scripts/typos.tsv`（任意・追加分）の語を、git 管理のファイルから探す |
| [scripts/retry-transient.sh](scripts/retry-transient.sh) | 一時的な失敗（今は 429）だけ、待ってやり直す |


## ライセンス

MIT
