# 3pino Works

3pino のアプリの一族（**3pino Works**）を作って出すための、共通の入口です。
アプリや部品そのものではなく、**どれが何で、どう作り、どう出すか**の決まりと道具を置きます。

## アプリ

| アプリ | 役目 |
| --- | --- |
| [disnans](https://github.com/3pino/disnans) | Discord 代替の SNS（Tailscale の中だけで動く） |
| [fixplor](https://github.com/3pino/fixplor) | ファイルエクスプローラー |
| [offsave](https://github.com/3pino/offsave) | 友達どうしで、お互いのスクリーンタイムを見守るアプリ |

## 共通パッケージ

[@3pino/design-system](https://github.com/3pino/design-system)・[@3pino/ui-kit-web](https://github.com/3pino/ui-kit-web)・[@3pino/app-kit-web](https://github.com/3pino/app-kit-web)・[@3pino/viewer-kit-web](https://github.com/3pino/viewer-kit-web)。
何を持ち、何に頼るか、新しい物をどこに置くかは [docs/packages.md](docs/packages.md)。

## 文書

- [docs/packages.md](docs/packages.md): 共通パッケージの早見表と、どこに置くか
- [docs/release.md](docs/release.md): GitHub Releases で出す手順と決まり
- [docs/conventions.md](docs/conventions.md): そのほかの共通の決まり

## 道具

| 道具 | 使い方 |
| --- | --- |
| [scripts/release-latest-json.sh](scripts/release-latest-json.sh) | リリースの `.sig` から Tauri の `latest.json` を作る |

これらは今、各アプリのリポジトリにコピーがあります。ここを正とし、アプリ側は順にここへ寄せます（[docs/conventions.md](docs/conventions.md) の「移行」）。

## 入れないもの

- 署名の鍵・パスワード・トークン（各アプリのリポジトリの Secrets に置く）
- 特定のアプリの言葉・仕組み（アプリ側に置く）

## ライセンス

MIT
