# 共通の決まり

3pino Works の各リポジトリで、そろえておく決まり。見つけたら足す。

## 出し方

[docs/release.md](release.md)。

## アプリアイコン

- 元は、リポジトリ直下の `icon.svg`（Lucide の 24×24 の線画）
- 色は、画面の `--hue` と同じ値から決める
- 位置は、線画をそのまま中央に置く。アイコンごとの縦横の補正は持たない（見た目の寄りは、`icon.svg` 側の線画で直す）
- `scripts/make-app-icons.mjs --hue <値> --icon icon.svg --out <icons のディレクトリ>` で一式を作り、`tauri icon <out>/icon-manifest.json` で各 OS 向けにする

## 公開のとき

- 署名の鍵・パスワード・トークンを、コード・文書・ログに入れない
- ライセンスは MIT

## 移行

ここにツールを置いた分だけ、各アプリのコピーを減らす。順番:

1. `release-latest-json.sh`: 済み（disnans・fixplor・offsave は、`release.yml` でここのタグ版を取って使う）
2. `bump-version.sh`・`check-typos.sh`: offsave にだけある。ほかのアプリにも要るか、様子を見る
3. `make-app-icons.mjs`: ここに置いた。offsave の `make-icons.mjs` が元で、offsave の hue 144 で同じ出力になることを確かめた。
   disnans は、hue 248 で今のアイコンとほぼ同じ（`app-icon` の倍率の桁数だけ違う）。
   fixplor は、今のアイコンが縦に少しずらしてあるので、導入すると中央に動く（補正はしない決まり）。
   offsave の置き換え、disnans・fixplor への導入はこれから
