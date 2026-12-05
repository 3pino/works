# 共通のルール

3pino Works の各リポジトリで、そろえておくルール

## コードの言語

- 識別子・コメント・ログ・例外・CLI のエラー・テスト名は、英語
- 利用者に見える文言（画面・通知など）は、日本語
- 既存の日本語のコメントは、一括では直さない。新しく書く分と、触った箇所から英語にする

## アプリアイコン

- 元は、`icon.svg`（Lucide の 24×24 の線画）。リポジトリのどこでも、上のディレクトリにあればよい
- 色は、画面の `--hue` と同じ値から決める
- 線画は、補正せずそのまま中央に置く。寄りは `icon.svg` で直す
- `package.json` の `icons` に、タグで固定して書く:

  ```json
  "icons": "npx --yes github:3pino/works#v0.5.0 --hue 144 && tauri icon src-tauri/icons/icon-manifest.json"
  ```

