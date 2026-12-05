# 共通の決まり

3pino Works の各リポジトリで、そろえておく決まり。

## アプリアイコン

- 元は、`icon.svg`（Lucide の 24×24 の線画）。リポジトリのどこでも、上のディレクトリにあればよい
- 色は、画面の `--hue` と同じ値から決める
- 線画は、補正せずそのまま中央に置く。寄りは `icon.svg` で直す
- `package.json` の `icons` に、タグで固定して書く:

  ```json
  "icons": "npx --yes github:3pino/works#v0.5.0 --hue 144 && tauri icon src-tauri/icons/icon-manifest.json"
  ```

## これから

- `bump-version.sh`・`check-typos.sh`: offsave にだけある。ほかのアプリにも要るか
