# 共通の決まり

3pino Works の各リポジトリで、そろえておく決まり。見つけたら足す。

## 出し方

[docs/release.md](release.md)。

## アプリアイコン

- 元は、リポジトリ直下の `icon.svg`（Lucide の 24×24 の線画）
- 色は、画面の `--hue` と同じ値から決める
- 位置は、線画をそのまま中央に置く。アイコンごとの縦横の補正は持たない（見た目の寄りは、`icon.svg` 側の線画で直す）
- 各アプリの `package.json` に `icons` スクリプトを置く。タグで固定して `npx` で呼ぶ:

  ```json
  "icons": "npx --yes github:3pino/works#v0.3.1 --hue 144 --icon icon.svg --out src-tauri/icons --favicon public/icon.svg && tauri icon src-tauri/icons/icon-manifest.json"
  ```

  `icon.svg` のパスは、`package.json` のあるディレクトリからの相対（disnans・offsave は `app/` の中なので `../icon.svg`）。`--favicon` は、小さな線画も作りたいとき
- 必要なもの: `inkscape`

## 公開のとき

- 署名の鍵・パスワード・トークンを、コード・文書・ログに入れない
- ライセンスは MIT

## 移行

ここにツールを置いた分だけ、各アプリのコピーを減らす。順番:

1. `release-latest-json.sh`: 済み（disnans・fixplor・offsave は、`release.yml` でここのタグ版を取って使う）
2. `bump-version.sh`・`check-typos.sh`: offsave にだけある。ほかのアプリにも要るか、様子を見る
3. `make-app-icons.mjs`: 済み（3 アプリとも `npm run icons`）。offsave は元の `make-icons.mjs` と同じ出力。
   disnans（hue 248）は、ほぼ同じで、ファビコンの色だけ変わった。
   fixplor（hue 104）は、今までずらしてあった縦位置が中央に動いた（補正はしない決まり）
