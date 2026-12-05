# 3pino の共通パッケージ早見表

「どれに何を足すか」「どれが何に頼るか」を 1 か所で確認するための表です。
各パッケージの詳しい説明は、それぞれの README を見てください。

## 一覧

| パッケージ | 役目 | 中身 |
| --- | --- | --- |
| [`@3pino/design-system`](https://github.com/3pino/design-system) | **見た目**（CSS） | トークン（色・余白・角丸）・リセット・`.btn` `.menu` `.modal` などのクラス |
| [`@3pino/ui-kit-web`](https://github.com/3pino/ui-kit-web) | **小さな部品**（Svelte） | `Button` `Modal` `Menu` `Toggle` など。アイコンの登録簿。並べ替え・ジェスチャー・振動 |
| [`@3pino/app-kit-web`](https://github.com/3pino/app-kit-web) | **アプリの土台**（TS＋Svelte） | プラットフォーム判定・ストレージ・Tauri 呼び出し・トースト・確認・戻る操作・更新・設定画面 |
| [`@3pino/viewer-kit-web`](https://github.com/3pino/viewer-kit-web) | **拡大表示**（Svelte） | 写真・PDF・ライブ映像の全画面（前後移動・スワイプ・ピンチ） |

このリポジトリ（`works`）は、パッケージではなく、アプリの作り方・出し方の決まりと道具の置き場です（[release.md](release.md)・[conventions.md](conventions.md)）。

ファイルエクスプローラーの部品 `@3pino/explorer-kit` は、fixplor だけが使うので、この一覧には入れません。fixplor の中のパッケージ（[`packages/explorer-kit`](https://github.com/3pino/fixplor/tree/main/packages/explorer-kit)）で、単独のリポジトリはありません。

## 依存の向き

```mermaid
graph LR
  disnans --> viewer[viewer-kit-web]
  disnans --> app[app-kit-web]
  disnans --> ui[ui-kit-web]
  disnans --> ds[design-system]

  fixplor --> explorer["explorer-kit<br/>(packages/explorer-kit)"]
  fixplor --> viewer
  fixplor --> app
  fixplor --> ui
  fixplor --> ds

  offsave --> app
  offsave --> ui
  offsave --> ds

  explorer --> app
  explorer --> ui
  viewer --> app
  viewer --> ui
  app --> ui
  app --> ds
  ui -.->|クラス名だけ使う| ds
```

- `design-system` は、何にも頼らない（CSS だけ）
- `ui-kit-web` は CSS を持たず、`design-system` のクラス名だけを使う（点線）
- `app-kit-web` は `ui-kit-web` と `design-system` に頼る
- `viewer-kit-web` は `app-kit-web`（`core/zoom` など）と `ui-kit-web` に頼る
- `explorer-kit` は `app-kit-web` と `ui-kit-web` に頼る

## どこに置くか

迷ったら上から順に当てはめます。

1. **色・余白・クラスの見た目** → `design-system`（`ui-kit-web` の `<style>` には書かない。`src/noStyle.test.ts` が確かめる）
2. **アプリの言葉も画面の状態も持たない、小さな部品** → `ui-kit-web`
3. **画面に依らない処理、アプリ全体の状態（トースト・戻る操作など）** → `app-kit-web`
4. **写真・PDF の全画面表示** → `viewer-kit-web`
5. **特定のアプリの言葉・仕組み**（fixplor のファイルエクスプローラーの画面を含む） → どれにも入れず、アプリ側

## 取り込むときの共通の決まり

- どれも **ソースのまま**配る（ビルド済みの JS は無い）。取り込む側の Vite が変換する
- 取り込む側の `vite.config.ts` で `optimizeDeps.exclude` に入れる
- 依存は peer。アプリが使うものを、直接 `package.json` に書く（上の表のとおり）
- 開発中は隣のリポジトリを `file:` で指してよいが、公開のときは**タグの版**に戻す
- 変えたらバージョンを上げて `git tag vX.Y.Z`

