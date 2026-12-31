# 3pino の共通パッケージ早見表

最終更新: v0.29.3

「どれに何を足すか」「どれが何に頼るか」を 1 か所で確認するための表です。
各パッケージの詳しい説明は、それぞれの README を見てください。

## 一覧

| パッケージ | 役目 | 中身 |
| --- | --- | --- |
| [`@3pino/design-system`](https://github.com/3pino/design-system) | **見た目**（CSS） | トークン（色・余白・角丸）・リセット・`.btn` `.menu` `.modal` などのクラス |
| [`@3pino/ui-kit-web`](https://github.com/3pino/ui-kit-web) | **小さな部品**（Svelte） | `Button` `Modal` `Menu` `Toggle` など。アイコンの登録簿。並べ替え・ジェスチャー・振動・スライド遷移 |
| [`@3pino/app-kit-web`](https://github.com/3pino/app-kit-web) | **アプリの土台**（TS＋Svelte） | プラットフォーム判定・ストレージ・Tauri 呼び出し・トースト・確認・戻る操作・更新・設定画面・Android の権限・診断ログ・Pinohub の状態 |
| [`@3pino/viewer-kit-web`](https://github.com/3pino/viewer-kit-web) | **拡大表示**（Svelte） | 写真・PDF・テキスト・動画・ライブ映像の全画面（前後移動・スワイプ・ピンチ） |

このリポジトリ（`works`）は、パッケージではなく、アプリの作り方・出し方のルールとツールの置き場です（[release.md](release.md)・[conventions.md](conventions.md)）。

ファイルエクスプローラーの部品 `@3pino/explorer-kit` は、Fixplor のみが使うので、この一覧には入れません。fixplor の中のパッケージ（[`packages/explorer-kit`](https://github.com/3pino/fixplor/tree/main/packages/explorer-kit)）で、単独のリポジトリはありません。

## 依存の向き

```mermaid
graph LR
  d([disnans]) --> viewer[viewer-kit-web]
  d --> app[app-kit-web]
  d --> ui[ui-kit-web]
  d --> ds[design-system]

  f([fixplor]) --> explorer["explorer-kit<br/>(packages/explorer-kit)"]
  f --> viewer
  f --> app
  f --> ui
  f --> ds

  o([offsave]) --> app
  o --> ui
  o --> ds

  p([pinohub]) --> app
  p --> ui
  p --> ds

  k([kakiume]) --> app
  k --> ui
  k --> ds

  w([widfull]) --> app
  w --> ui
  w --> ds

  h([hastrok]) --> app
  h --> ui
  h --> ds

  explorer --> app
  explorer --> ui
  explorer --> viewer
  viewer --> app
  viewer --> ui
  viewer --> ds
  app --> ui
  app --> ds
  ui -.->|クラス名を使う| ds
```

- `ui-kit-web` は CSS を持たず、`design-system` のクラス名を使う（点線）

## どこに置くか

1. **色・余白・クラスの見た目** → `design-system`（`ui-kit-web` の `<style>` には書かない。`src/noStyle.test.ts` が確認する）
2. **アプリの言葉も画面の状態も持たない、小さな部品** → `ui-kit-web`（設定の行 `SettingRow` と、スライド遷移 `watchTabSlide`・`watchSubSlide`・`watchDirSlide` もここ）
3. **画面に依らない処理、アプリ全体の状態（トースト・戻る操作など）** → `app-kit-web`
4. **写真・PDF・動画などの全画面表示** → `viewer-kit-web`
5. **特定のアプリの言葉・仕組み** → どれにも入れず、アプリ側

## 取り込むときの共通のルール

- どれも **ソースのまま**配る（ビルド済みの JS は無い）。取り込む側の Vite が変換する
- 取り込む側の `vite.config.ts` で `optimizeDeps.exclude` に入れる
- 依存は peer。アプリが使うものを、直接 `package.json` に書く（上の表のとおり）
- 開発中は隣のリポジトリを `file:` で指してよいが、公開のときは**タグの版**に戻す
- 変えたらバージョンを上げて `git tag vX.Y.Z`

## Tauri のプラグイン（Rust・Kotlin）

上の npm パッケージとは別に、Tauri のプラグインは [`3pino/tauri-kit`](https://github.com/3pino/tauri-kit) に置く。

| クレート | 役目 | 使うアプリ |
| --- | --- | --- |
| `tauri-kit` | アプリの `lib.rs` の定型（`BuilderExt` の `with_single_instance`（2 つ目の起動の引数を受けるなら `with_single_instance_args`）・`with_updater`・`with_platform`、コマンド `commands::open_devtools`） | すべて |
| `tauri-plugin-apk-updater` | Android で、GitHub Releases の APK を取って、インストーラーを開く | Kakiume 以外（Kakiume は Android が無い） |
| `tauri-plugin-haptics` | Android で、操作の合図の短い振動。アプリの設定・サイレント・集中モードで止める。Web 側は `@3pino/app-kit-web/core/haptics` の `createHaptics` | Disnans・Fixplor・Widfull |
| `tauri-plugin-shizuku` | Android の権限や設定を確認・修正する | Android 対応の全アプリ |
| `tauri-plugin-pinohub` | Pinohub との連携: 3pino Works Server のアドレスと状態を尋ねる（Android は Pinohub に、PC は起動している Pinohub。停止中は設定ファイル）。Android では、Pinohub が渡す通知を受ける（`PinohubHandler`）。画面は `@3pino/app-kit-web/pinohub` | Disnans・Fixplor・Hastrok・Kakiume・Offsave |
| `pinohub-link` | Tauri を使わない CLI 向けに、サーバーのアドレスと Pinohub の状態を読む（`tauri-plugin-pinohub` の中身） | 直接使うアプリはまだ無い |
| `tauri-plugin-diag` | 診断ログの記録・プレビュー・保存・共有・削除・サーバー送信。Tauri に依存しない部分は `diag-log`。画面は `@3pino/app-kit-web/diag` | すべて |
| `tauri-plugin-dev` | 開発者 CLI の要求（`screenshot`・`mobile`・`dom`・`eval`）を、デスクトップで受ける。通信は `dev-ipc`。画面は `@3pino/app-kit-web/dev` | Fixplor・Kakiume・Offsave・Pinohub |
| `tauri-plugin-update-restart` | 更新のためにアプリを保存して終了（Android は中断）し、新しい版で元の状態に戻す。Pinohub からも依頼できる。画面は `@3pino/app-kit-web/core/updateRestart` | すべて |
| `tauri-plugin-theme` | 全アプリ共通の[テーマ](themes.md)（CSS ファイル）。画面は `@3pino/app-kit-web/theme` | Disnans・Fixplor・Hastrok・Kakiume・Offsave・Pinohub・Widfull |

- crates.io には出さない。`Cargo.toml` に **git の依存（タグ指定）**で書く: `{ git = "https://github.com/3pino/tauri-kit", tag = "vX.Y.Z" }`
- `tauri-kit` の `with_platform(名前, &情報)` は、`window.<名前>` に OS の事実を入れる（Web 側は `configurePlatform({ globalName })`）。名前を `platform::DEFAULT_GLOBAL_NAME`（`__APP_PLATFORM__`）にすれば、Web 側の指定は要らない
- `tauri-plugin-updater`・`tauri-plugin-process` は、`with_updater()` が登録するが、アプリの `Cargo.toml` にも直接の依存として残す（`tauri-build` は、直接の依存からしか権限を見つけない）
- `apk-updater` は、`tauri.conf.json` の `plugins.apk-updater.repo`（`owner/name`）に、リリースを置くリポジトリを書く。APK の取得と最新のリリースの確認は、そのリポジトリに限る
- JS 側からは `plugin:apk-updater|…` で呼ぶ。権限は `apk-updater:default`
- `haptics` は、`.plugin(tauri_plugin_haptics::init())`（Android のみ）と権限 `haptics:default`。鳴らすのは、アプリの設定がオン・着信音がサイレントでない・集中モードが「すべて許可」の場合のみ。JS からは `plugin:haptics|vibrate`・`plugin:haptics|set_enabled`
- Kotlin の試験は、tauri-kit の CI が動かす（`android-check/`。Rust や APK なしに、各プラグインの Kotlin をコンパイルして試験する）。取り込むアプリの Android プロジェクトでも、`./gradlew :tauri-plugin-apk-updater:testDebugUnitTest` のように動かせる
- 1 つのアプリにしか要らない Android の処理は、共通にせず、アプリの `plugins/` に置く
- 変えたらバージョンを上げて `git tag vX.Y.Z`。取り込む側は、`Cargo.toml` の `tag` を上げて、`cargo update -p <クレート名>` で `Cargo.lock` を直す

### tauri-kit に足すときの注意

1. プラグインの識別子と権限の名前は、共有の名前にする。あとで変えると、インストール済みの版の呼び出しが変わる（破壊的）
2. リポジトリ名・署名などアプリごとのものは、`tauri.conf.json` の `plugins.<識別子>` で渡す（`apk-updater` の `repo` が例）
3. Linux・Windows の差は cfg で閉じる
4. tauri-kit の CI は、GStreamer などアプリ固有のシステムライブラリを入れない。それを要るものは移さないか、依存を feature で切り離す
5. Kotlin の試験を持つプラグインは、`android-check/settings.gradle.kts` と CI のタスクに足す

