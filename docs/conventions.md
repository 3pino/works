# 共通の決まり

3pino Works の各リポジトリで、そろえておく決まり。見つけたら足す。

## 出し方

[docs/release.md](release.md)。

## 公開のとき

- 署名の鍵・パスワード・トークンを、コード・文書・ログに入れない
- ライセンスは MIT

## 移行

ここにツールを置いた分だけ、各アプリのコピーを減らす。順番:

1. `release-latest-json.sh`: disnans・fixplor・offsave に、アプリ名を直書きしたコピーがある。ここの `<APP>` 引数の版に置き換える
2. `bump-version.sh`・`check-typos.sh`: offsave にだけある。ほかのアプリにも要るか、様子を見る
3. アプリアイコンを線画から作るツール: 新しく作る（disnans・fixplor の `icon.svg` と `tauri:icon` を入力にする）
