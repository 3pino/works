# 共通のルール

最終更新: v0.29.6

3pino Works の各アプリ共通のルール

## コードの言語

- 識別子・コメント・ログ・例外・CLI のエラー・テスト名、コミットメッセージは、英語
- 利用者に見える文言（画面・通知など）は、日本語。
- 前からある日本語のコメント・ログ・テスト名は、そのコードを直すときに英語にする（翻訳のみの変更はしない）

## 文書ファイル

### 置き場所

- 直下の `README.md` には利用者向けの概要を、`CONTRIBUTING.md` には開発・確認・リリースの基本手順を書く。
- アプリの `docs/` には利用者向けの手順や仕様を書く。Disnans のプラグインの使い方・作り方も含む。
- 共通パッケージ（tauri-kit・ui-kit-web・app-kit-web・viewer-kit-web・design-system）では原則 `docs/` を使わない。使い方は `README.md` から案内する。
- 設計・構成・開発手順など、開発者向けの詳細は `development/` に置く。全リポジトリ共通のルールは従来どおり works の `docs/` に置き、各リポジトリから参照する。
- 開発計画と残作業は、実行中のものもリポジトリに置かない。`~/orca/projects/3pino-works/plans/plan-<リポジトリ名>-<主題>.md` に保存する。移すときは既存の計画を上書きせず、内容をコピーして確認してから元を削除する。実装済みの設計は計画と分けて `development/` に残す。
- 文書を移すときは、README・他のリポジトリ・コード・ワークフローのリンクと参照も更新する。公開文書からローカルの計画にはリンクしない。

### 確認した版

- 手書きの Markdown には、先頭のタイトル直後に空行で区切って `最終更新: v1.2.3` と書く。front matter があれば先頭に残す。対象外は `AGENTS.md`・ライセンス・自動生成文書・CHANGELOG。外部からそのまま取り込んだ文書も書き換えない。
- 版は、既定ブランチに取り込まれた最新の公開リリース（ベータ版を含む）。タグで配るリポジトリでは公開した版タグを使う。公開版がまだない場合は `最終更新: 未リリース` と書く。いずれも文書を実装と照合し、古い説明を直してから記す。版の一括更新はしない。

### ローカルの作業用ファイル

- AI への指示は `AGENTS.md` に書き、 .gitignore に登録する（git に入れない）。AI の道具の設定・スキル（`.pi/`）も同じ

### ユーザーからの指摘

- ユーザーからの指摘は、非公開のリポジトリの Issue に書く。書き方と状態の規則は、そのリポジトリの README に従う。
- 公開する文書・PR・commit に、その Issue のリンクや内容をそのまま書かない。
- 計画の詳細は、親フォルダの `plans/` にまとめる。

## 日本語の表現
- 「端末」ではなく「デバイス」（CLI/TUI の terminal の意味なら「ターミナル」）を使う <!-- check-typos:ignore -->
- 比喩ではなく、直接の語を使う。「穴」ではなく、未対応・未整備・未実装・対応範囲外・制約など（何がどうなっているかを、そのまま言う）。`check-typos` が見つける <!-- check-typos:ignore -->
- 「口」（入口・受け口・窓口・差し込み口・「同期の口」など）も比喩。何を指すかを、インターフェース・API・関数・受け取る側・エントリーポイントのように、そのまま言う。人口・口座・蛇口など、本当の語は使える。`check-typos` が見つける <!-- check-typos:ignore -->
- 話し言葉の言い回しをみだりに使わない。「確かめる」ではなく「確認する」、「ほか」ではなく「他」、「知らせる」ではなく「通知する」（OS の通知と紛らわしい所は、「表示する」「伝える」「返す」のように、実際にすることを書く）。見つけるのは一覧（`scripts/typos.tsv`）にある語のみなので、見つけたら一覧に足す <!-- check-typos:ignore -->
- 動詞の形をそのまま名詞にしない。「直し」は「修正」（「直しを入れる」は「修正する」、「直し方」は「修正方法」）、「選び」は「選択」、「撮り」は「撮影」、「見張り」は「監視」、「使い回し」は「再利用」、「落とし先」は「ドロップ先」、「決め打ち」は「固定」。動詞（「直して」「直した」）と、「やり直し」「見直し」「書き直し」などは使える <!-- check-typos:ignore -->
- 「読み直し」は「再読み込み」。作り直し・送り直し・つなぎ直し・選び直し・撮り直し・入れ直しも、「再作成」「再送」などの語にする。「開き直す」は名詞（開き直し）に限らず動詞の形も使わず、開くものに合わせて「再起動」「再表示」「再読み込み」「もう一度開く」にする。「送り元」「送り先」「送り主」「送り手」は「送信元」「送信先」「送信者」「送信側」、「突き合わせ」は「照合」、「写し」は「コピー」。「待ち」は「待機」「待ち時間」（「順番待ち」などは使える）、「答え」は「応答」「結果」「回答」など、「決まり」は「ルール」「規則」「仕様」「制約」など <!-- check-typos:ignore -->
- 上の語は `check-typos` が見つける。名詞の形のみを見つける語は、一覧に `noun:語` で足す（単独の名詞のみなら `alone:語`）
- 語末の「ー」は、語ごとに統一する。「ー」を付けない: フォルダ・メモリ・コンピュータ・スキャナ・エディタ・プロバイダ・ブラウザ・アダプタ・バッファ・パラメータ・エンコーダ・デコーダ。「ー」を付ける: サーバー・ユーザー・ドライバー・インストーラー・アンインストーラー。見つけるのは、表記が分かれる語すべてではなく、一覧（`scripts/typos.tsv`）の語のみ。新しい語は一覧に足す（「ー」の無い語はその語を、「ー」のある語は `re:語(?!ー)` を登録する） <!-- check-typos:ignore -->
- 画面に出る文字（コードの文字列、Svelte のマークアップ、Android の `.xml`）は、動作・接続・停止・入力・必要のような、操作の画面の語にそろえる（「動いています」ではなく「動作しています」、「つながりません」ではなく「接続できません」、「だけ」ではなく「のみ」）。「消す」「選ぶ」「中身」「出す」「届く」「やり直す」「始める」「取る」「直す」「読み直す」は、1 語に置き換えず、操作に合う語（削除・ミュート・表示・受信・開始・起動など）を選ぶ（候補は `scripts/typos.tsv`）。`scripts/typos.tsv` の種類 `ui` の語を、`check-typos` がコードの文字列とマークアップのみから見つける（コメント・識別子・文書は見ない）。アプリにしか無い言い換えは、アプリの `scripts/typos.tsv` に `ui` で足す <!-- check-typos:ignore -->

## アプリの名前

- 正式名称は、先頭のみ大文字: Pinohub・Disnans・Fixplor・Hastrok・Kakiume・Offsave・Widfull（Pinohub を先頭に、あとはアルファベット順。一覧の順は `apps.json` と同じ）。全体の名前は 3pino Works（p は小文字、Works は大文字）。`check-typos` が `3Pino Works` を見つける <!-- check-typos:ignore -->
- 利用者に見えるところ（画面・通知・ウィンドウの題・Android のアプリ名・エラー）は、正式名称で書く
- 正式名称にしないもの: リポジトリ名・パッケージ名・識別子・URL・CLI のコマンド（`disnans messages` など）・設定のキー。インストール先が変わるので、`productName` も変えない

## ナビバー

- ナビバーの文字は英語で、1 語にする（例: Offsave は Home・Rules・Alert・Settings）
- 同じ役割の画面は、どのアプリでも同じ語にする:
  - Home: 最初の画面
  - Settings: 設定
  - Search: 検索
  - Alert: 通知の一覧
  - Chat・Call・Clip・Apps・Rules・Lockscreen など: そのアプリにしか無い画面は、中身を 1 語で言う
- 新しい画面の語は、まずこの一覧から選び、無ければ足す

## 設定の行と画面の遷移

- 設定の行（`SettingRow`）は、左からアイコン（任意）・文字列（名前と説明）・右側の操作の順に並べる。押して小項目などへ移る行（`onclick`）は、右端に Lucide の `chevron-right` を出す（`SettingRow` が自動で付ける）
- 画面の切り替えには `@3pino/ui-kit-web` のスライド遷移（`watchTabSlide`・`watchSubSlide`）を使う:
  - ナビバーの切り替えは、下の横並び（モバイル）では横、左の縦並び（`.nav-bar-side`）では縦にスライドする
  - 設定の小項目や詳細画面への移動・戻りは横にスライドする。上端の見出し（`PanelBar`）はスライドさせず、中身のみを動かす

## アプリアイコン

- 元は、`icon.svg`（24×24 の線画）。リポジトリのどこでも、上のディレクトリにあればよい
- 色は、画面の `--hue` と同じ値から決める
- 線画は、補正せずそのまま中央に置く。寄りは `icon.svg` で直す
- `package.json` の `icons` に、タグで固定して書く:

  ```json
  "icons": "npx --yes -p github:3pino/works#v0.29.7 make-app-icons --hue 144 && tauri icon src-tauri/icons/icon-manifest.json"
  ```

- アプリのアイコンとファビコン（`public/icon.svg`）は、`make-app-icons` の色のままにする（アプリごとに明るさを変えない）
- それ以外のアイコン（Kakiume の IME の状態表示など）は、アプリのスクリプトで作り、`icons` の後ろにつなぐ
- Android の通知アイコンは、線画をコピーせず、`make-app-icons` の `--notification <XML のパス>` で作る

## GitHub Actions

- Ubuntu は `ubuntu-26.04`（2027 年度末まで）。`ubuntu-latest` は使わない。サーバー（pino-works-server）のみ `ubuntu-22.04`（[release.md](release.md) の「ルール」）
- Windows は `windows-latest`。Linux と違い、配布物が動く OS の版は、ビルドした環境の版で変わらない（glibc のような縛りが無い）。版の入れ替わりで壊れたときに固定する
- どのリポジトリも、CI で `check-docs`・`check-typos`・`check-pins` を動かす。works の定期ワークフロー（`pins.yml`）でも全リポジトリの固定を確認する。版を持つリポジトリ（アプリ・サーバー）は、タグを付けない `release-version check` も（一覧のファイルどうしの版のずれを、リリースの前に見つける）
- アプリのリポジトリは、CI で `check-app <id>` も動かす（[apps.json](../apps.json) の色味・ロゴ・識別子・更新の鍵・作る OS と、リポジトリが一致するか。Linux 版のあるアプリは、ウィンドウの app_id と同じ名前の `.desktop` が `.deb` に入るか）。アプリを足すとき、色味やロゴを変えるときは、先に apps.json を変えて works をリリースする

## ツールの呼び方

- `works` のタグで固定する。`npx --yes -p github:3pino/works#<タグ> <コマンド>`（コマンド: `make-app-icons`・`check-app`・`check-docs`・`check-typos`・`check-pins`・`check-push`・`release-version`・`rollout`）
- シェルスクリプト（`retry-transient.sh` など）は、`curl` で同じタグから取って `bash` で動かす。リリースの手順は、アクション（[release.md](release.md)）を呼ぶ

## SVG

SVG はスクリプトを含められる。次のように、「描く側」と「配る側」に分けて扱う。

- **描く側（クライアント）**: SVG は画像として扱うが、必ず `<img>` で描く（アドレス・data URL・Blob URL）。`<img>` ではスクリプトが動かず、外のものも読まない。DOM に直接入れない（`{@html}`・`innerHTML`・`<object>`・`<embed>`・`<iframe>`）。透けるので、サムネイルもプレビューも、市松模様の上に置く。ピクセルにするとき（コピーなど）は、`<img>` から canvas に描く。SVG は自分の大きさが小さいことがあるので、長辺 1024 px まで拡大してからにする
  - 例外はアイコン: DOM に入れるのは、ui-kit-web の `registerIcon` を通したもののみ（`<script>`・イベント属性・`javascript:` のリンクを取り除く）
- **配る側（サーバー）**: SVG・HTML・XHTML・XML・JS・CSS は、ブラウザが文書として開ける形では返さない。`Content-Disposition: attachment` と `X-Content-Type-Options: nosniff` を付ける（`<img>` は `Content-Disposition` を見ないので、これでも描ける）。拡張子から型を推測する表にも、これらは入れない（`application/octet-stream` に任せる）
- **型の信じ方**: 送信側が指定する型を、そのままアドレスに入れない。画像の `data:` アドレスに使う型は、`image/<英数字・.・+・->` の形のみを受け付ける
- **現状**: Fixplor（一覧・プレビューで `<img>`、市松模様）と Pinohub（履歴とコピー）は、この形。pino-works-server は、Disnans のファイルと Pinohub のクリップを `attachment`（どちらも `nosniff`）で返し、Disnans は拡張子から SVG の型を付けない。そのため Disnans の添付の SVG は、いまはファイルとして出る（画像として出すなら、この形に従う）

## 誤字

- 誤字を見つけたら、文書やコードを直し、works の `scripts/typos.tsv` に `typo<TAB>誤り<TAB>正しい語` を足す（アプリにしか無い語や表現の規則は、そのアプリの `scripts/typos.tsv`）。`check-typos` が、CI で同じ誤字を見つける。commit の前にも、pre-commit のフックで動かす。works の [hooks/pre-commit](../hooks/pre-commit) をリポジトリの `.githooks/pre-commit` に写し、各自が初回に `git config core.hooksPath .githooks` を実行する（CONTRIBUTING.md に書く）。フックは `check-typos --staged`（ステージした内容のみを見る）を動かす
- `check-typos` は git 管理のファイルのみを探す。git 管理していないメモ（`plans/` など）は見ないので、書いたあと自分で読む

## push の前の検査

- works の [hooks/pre-push](../hooks/pre-push) をリポジトリの `.githooks/pre-push` に写し、各自が初回に `git config core.hooksPath .githooks` を実行する。
- push のたびに、`.github/workflows/ci.yml` の検査のうちコンパイルの要らないものと、Linux の Rust の clippy・試験（[check-push](../scripts/check-push.mjs)）を、push するコミットに対して動かす。`v*` のタグを push するときは、`check-pins --strict` を動かす。失敗すると push は止まる。急ぐときは `git push --no-verify`。
- 手で動かすときは `npx --yes -p github:3pino/works#<タグ> check-push`。対象の検査は `check-push --list` で見る。
- 対象になるのは、works のツール・`npm test`・`npm run check`（`check:*`）・`npx svelte-check`・`npx vitest run`・`node --test`・`node <ファイル>.mjs --check`・`bash -n`。`env`・`if` のある手順は対象外。検査を足すときは、この形で 1 つの手順に書く。

### Rust の検査

[check-rust](../scripts/check-rust.mjs) が、Linux の PC で動かす。CI の中では動かさない。

- 対象: Ubuntu の job の `cargo clippy` と `cargo test`。`cargo` の手順が無い crate の `tauri build --no-bundle`（tauri-build の `desktop-check`）は `cargo check` にする。手順の `env` は渡さない。`runner.os == 'Linux'` 以外の `if` がある手順と、知らない引数のあるコマンドは動かさない
- Rust は自動では入れない（`RUSTUP_AUTO_INSTALL=0`）
- 範囲: push する変更が届く workspace のみを、CI と同じコマンドで検査する。届かない push は、他の検査を待たない
- 出力: `/dev/shm/check-push-rust-<uid>`（tmpfs）のみに置く。tmpfs でなければ動かさない。1 つのリポジトリが 8 GiB を超えたら作り直し、合計が 24 GiB を超えたら、使っていない期間が長いリポジトリから削除する。空きメモリが 16 GiB 未満なら古い出力を削除し、それでも足りなければ動かさない。ディスクに増えるのは、足りない依存 crate のソース（`CARGO_HOME`）
- 隔離: build script と試験は bwrap の中で動かす。ファイルは読み取り専用で、ホーム・`/run`・`/tmp` は空（それぞれ 4 GiB まで）、ネットワークは無い。出力のうち書けるのは、取り出したファイル（`.git` は除く）と `target` のみ。隔離の外は、置き場所のリンクをたどらず、git を fsmonitor と hook なしで動かす。オーナーのデータ・D-Bus・画面・動作中のアプリには届かない
- 重さ: 同時に 1 つのみ（他の Rust の検査は 15 分まで待つ）。1 コマンドは 10 分まで。低い優先度で、並列数は 6 まで
- 版: CI と同じ最新の stable が、clippy つきで入っていれば使う。無ければ、入っている中で最も新しい版を使い、結果に CI の版を出す
- tauri の `frontendDist` と `externalBin` は空の置き場所にする（`npm run build` はしない）
- コンパイルエラー・clippy・試験の失敗は push を止める。ライブラリ不足、時間切れ、CI と違う版による E0658 と知らない lint など、コードと関係の無い理由では止めず、`some Rust not checked` と出す
- 止めるときは `CHECK_PUSH_RUST=0 git push`
- Windows・Android 向けのコード（`cfg`）は検査されない

## 依存の版

- 3pino の共通のリポジトリ（works・app-kit-web・ui-kit-web・viewer-kit-web・design-system・tauri-kit）と、GitHub Actions（`actions/*`）は、**どのアプリ・リポジトリも最新の版**にする。タグで固定して書く（`main` を直に読まない）
- アプリとサーバーのあいだの固定（pino-works-server が読む disnans・offsave の共有の crate、Disnans の CLI の試験が読む pino-works-server）も、同じく最新の正式版にする。ベータ版のタグは、`check-pins` の「最新」に数えない
- `npx --yes -p github:3pino/works#<タグ> check-pins` で、遅れている固定を見つける。pino-works-server の最新は、公開済みのリリースで、公開前の版への固定は失敗になる。`--fix` でファイルを書き換える（そのあと、出力された `npm install "<名前>@<指定>"` と `cargo update -p <crate>` でロックファイルを更新する。ただの `npm install` は、git の依存を lock のコミットのままにする）。共通のリポジトリをリリースしたときと、アプリをリリースする前に実行する
- 古い固定は、普段の push と PR では**警告**（成功。Actions の実行にも注記が出る）。他のリポジトリの公開で、変えていないリポジトリの CI が失敗しないようにする。次の**版を公開するとき**は失敗にする
  - 版を上げる commit（`scripts/version-files.txt`、無ければ `package.json`・`Cargo.toml` の版のタグが、まだ無い）
  - タグの付いた commit と、タグのワークフロー（`release-create` も、下書きを作る前に確認する）
  - `v*` のタグの push（pre-push のフックと、CI）
  - `--strict` を付けたとき（works の `pins.yml` は、毎日これで全リポジトリを確認する）
- 版を公開している間も、版を上げた commit より後に付いた 3pino のタグに追いついていないだけの固定は、警告にする。版を上げる前に付いたタグに追いついていない固定と、版を持たないリポジトリの固定は、失敗にする
- 正式版 `vX.Y.Z` の公開では、固定が最新のベータ版のタグ `vX.Y.Z-beta.N` とすべて同じなら、古い固定は警告にする。リポジトリ自身への固定は比べない。ベータ版が無いときと、固定が違うときは、失敗にする
- 版をタグで公開するリポジトリ（works と共通パッケージ）の `ci.yml` は、`on.push` に `branches` と合わせて `tags: ['v*']` を書き、タグの push でも CI を動かす。フックを通らないタグ（フックが未設定、`--no-verify`、GitHub の画面や `gh release create` で作ったもの）も検査する。タグは止められないが、失敗として残るので、直して次の版を出す
- 版を持たないリポジトリ（tauri-kit）の、自分自身への固定（README の例）は、タグを付けた後にしか上げられないので、いつも警告にする
- 次は、いつも失敗にする: 存在しない版、公開前の版、同じリポジトリへの固定がリポジトリの中で食い違う、`package-lock.json` が `package.json` の固定と違う版を持つ（ビルドは lock の古い版を使う）、Android の版の違い
- Android の版（Android Gradle plugin・Gradle・compileSdk・targetSdk・NDK・Java）は、works の [android.json](../android.json) の表にそろえる。`check-pins` が、`build.gradle.kts`・`gradle-wrapper.properties`・ワークフローの `java-version` などを表と照らし合わせる（`--fix` で書き換える）。minSdk はアプリごとに違うので、[apps.json](../apps.json) の `androidMinSdk` に書き、`check-app` が照らす。Java は、CI も文書も 21
- `actions/*` 以外のアクション（`gradle/actions/setup-gradle`・`android-actions/setup-android`・`tauri-apps/tauri-action` など）も、`@vN`（メジャーの版）で固定しているものは、`check-pins` が最新のメジャーと比べる。`@stable`・コミットの SHA・`@vN.M` の固定は見ない。メジャーを上げるときは、変更点（破壊的な変更）を読んでからにする
- ライブラリの `peerDependencies` は、使える最小の版を範囲（`>=`）で書く。最新にそろえるのは、`devDependencies` とアプリの依存
- 置き換えているときは、`npm install "<名前>@<指定>"` で lock を更新し、型・試験・ビルドが通ることを確認してから push する

## 変更の取り込み

共通の部品や [apps.json](../apps.json) の変更を既定ブランチにマージした後、[rollout](../scripts/rollout.mjs) を実行する。

```sh
npx --yes -p github:3pino/works#v0.29.7 rollout --dry-run   # 変更内容の表示のみ
npx --yes -p github:3pino/works#v0.29.7 rollout             # 取り込み
```

- 固定・ロックファイル・ロゴ・アイコン・git のフックを最新にし、リポジトリごとの PR を CI の成功後にマージする。
- 共通の部品は、使う側に届く変更があるときに版を上げてタグを付ける。順序は依存の宣言から決まる。
- タグとアプリへのマージは、アプリの公開の実行中は待機する。アプリの公開はしない。
- 失敗したリポジトリは、表示された URL の内容を修正して、もう一度実行する。中断したときも同じ。
- rollout の PR に手で commit を追加したときは、その PR を手でマージする。
- `--only`・`--skip` で対象のリポジトリを選ぶ。`--version <リポジトリ>=X.Y.Z` で次の版を指定する（既定はパッチ版を 1 つ上げる）。
- `gh` のログインと `git`・`npm`・`cargo`・`inkscape` が必要。ビルドはしない。

## アプリ

- 拡張性、つまりユーザーが自由に決められるような環境の整備を充実させるのが大原則。
- devtoolsは開けるようにする。
- Android の利用者は、全員 [Shizuku](https://shizuku.rikka.app/) を入れている前提にする。Shizuku で付けられる権限・設定（電池の最適化の対象外、通知の許可、`WRITE_SECURE_SETTINGS` など）は、設定画面への案内ではなく、app-kit-web の `SettingChecks` を使う。「Android の権限」から項目ごとの確認を開き、不足があれば `circle-exclamation-point` と「修正」を表示する

