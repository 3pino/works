# 共通のルール

3pino Works の各アプリ共通のルール

## コードの言語

- 識別子・コメント・ログ・例外・CLI のエラー・テスト名、コミットメッセージは、英語
- 利用者に見える文言（画面・通知など）は、日本語。

## 文書ファイル
- AI への指示は `AGENTS.md` に書き、 .gitignore に登録する（git に入れない）。
- ユーザーからの指摘は `FEEDBACKS.md` に書き、 .gitignore に登録する（git に入れない）。ほかの文書から、リンクで指さない（クローンしたリポジトリに無いので、リンク切れになる）。
- 開発・リリースの基本は、リポジトリ直下の `CONTRIBUTING.md`（動かす・確かめる・リリースの要点）。利用者向けの説明は `README.md`。
- 詳細（設計・構成・リリースの細かい手順など）は `docs/` の `.md` に書き、`CONTRIBUTING.md` からリンクする。
- 3 アプリ共通の決まり（リリースの形など）は works の `docs/` に書き、アプリ側は固有の手順だけにする。

## 日本語の表現
- 「端末」ではなく「デバイス」を使う

## アプリアイコン

- 元は、`icon.svg`（24×24 の線画）。リポジトリのどこでも、上のディレクトリにあればよい
- 色は、画面の `--hue` と同じ値から決める
- 線画は、補正せずそのまま中央に置く。寄りは `icon.svg` で直す
- `package.json` の `icons` に、タグで固定して書く:

  ```json
  "icons": "npx --yes -p github:3pino/works#v0.6.0 make-app-icons --hue 144 && tauri icon src-tauri/icons/icon-manifest.json"
  ```

## ツールの呼び方

- `works` のタグで固定する。`npx --yes -p github:3pino/works#<タグ> <コマンド>`（コマンド: `make-app-icons`・`check-docs`）
- シェルスクリプト（`release-latest-json.sh`・`retry-transient.sh`）は、`curl` で同じタグから取って `bash` で動かす

## アプリ

- 拡張性、つまりユーザーが自由に決められるような環境の整備を充実させるのが大原則。
- devtoolsは開けるようにする。

