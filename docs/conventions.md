# 共通の決まり

3pino Works の各リポジトリで、そろえておく決まり。見つけたら足す。

## 出し方

[docs/release.md](release.md)。

## アプリアイコン

- 元は、リポジトリ直下の `icon.svg`（Lucide の 24×24 の線画）
- 色は、画面の `--hue` と同じ値から決める（色を直接は指定しない）
- `scripts/make-app-icons.mjs --hue <値> --icon icon.svg --out <icons のディレクトリ>` で一式を作り、`tauri icon <out>/icon-manifest.json` で各 OS 向けにする

## 公開のとき

- 署名の鍵・パスワード・トークンを、コード・文書・ログに入れない
- ライセンスは MIT

## 移行

ここにツールを置いた分だけ、各アプリのコピーを減らす。順番:

1. `release-latest-json.sh`: 済み（disnans・fixplor・offsave は、`release.yml` でここのタグ版を取って使う）
2. `bump-version.sh`・`check-typos.sh`: offsave にだけある。ほかのアプリにも要るか、様子を見る
3. `make-app-icons.mjs`: ここに置いた。offsave の `make-icons.mjs` が元で、offsave の hue 144 で同じ出力になることを確かめた。
   offsave の置き換え、disnans・fixplor への導入はこれから（両方とも今のアイコンは別の色なので、変えると見た目が変わる）
