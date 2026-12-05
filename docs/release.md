# アプリを GitHub Releases で出す

3pino Works のデスクトップ・Android アプリは、GitHub Releases で配る。ストアには出さない。
実際の手順は各アプリの `docs/release.md` と `.github/workflows/release.yml` に書き、ここには**共通の形**だけを書く。

## 流れ

タグ `vX.Y.Z` を push すると、`release.yml` が次を行う。公開は**最後の 1 回だけ**。

1. **版の照合**: タグと、各設定ファイル（`tauri.conf.json`・`package.json`・`Cargo.toml`）の版がそろっているか。違えば止める
2. **下書きのリリースを作る**: 作成時のレスポンスから ID を受け取る（下書きはタグで検索できないことがあるため）
3. **ビルド**（Linux・Windows・Android など。並列）: 署名つきで作り、下書きへ載せる
4. **公開**（`publish`）: 各 `.sig` から `latest.json` を作って添付し、下書きを外して「最新（latest）」にする

`latest.json` の無いリリースを、利用者が見ることはない。

## 決まり

- **版**: 1.2.3 の形。すべての設定ファイルで同じ値にする。タグは先頭に `v`
- **名前**: 配布物は `<app>_<版>_amd64.deb`・`<app>_<版>_amd64.AppImage`・`<app>_<版>_x64-setup.exe`。`latest.json` を作るツールがこの名前を前提にする
- **更新の署名**: Tauri の更新用の鍵（minisign）。公開鍵は `tauri.conf.json` の `plugins.updater.pubkey`。秘密鍵は Secrets `TAURI_SIGNING_PRIVATE_KEY`・`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
- **鍵をなくす・変えると、配った利用者へ更新を届けられない**。控えをリポジトリの外の安全な場所に持つ
- **各ビルドのジョブは `latest.json` を書かない**（`uploadUpdaterJson: false`）。`publish` で 1 回だけ作る
- **「最新」はアプリのリリースだけ**。プラグインなど別のリリースは `--latest=false` で作る。`releases/latest/download/latest.json` が見つからなくなるため
- **Android**: 署名つきの APK を載せる。同じ鍵でないとアップデートとして入らない。鍵は Secrets（`ANDROID_KEYSTORE_BASE64`・`ANDROID_KEYSTORE_PASSWORD`）
- **Windows のコード署名はしていない**（SmartScreen の警告が出る）。更新の署名とは別
- **古い glibc でも動かす**: Linux は古めの Ubuntu（`ubuntu-22.04`）でビルドする

## ツール

- [`scripts/release-latest-json.sh`](../scripts/release-latest-json.sh) `<TAG> <VERSION> <REPO> <APP>`

  ```yaml
  - run: |
      set -euo pipefail
      curl -fsSL https://raw.githubusercontent.com/3pino/works/v0.1.1/scripts/release-latest-json.sh -o "$RUNNER_TEMP/release-latest-json.sh"
      bash "$RUNNER_TEMP/release-latest-json.sh" "$TAG" "$VERSION" "${{ github.repository }}" fixplor
      jq -e --arg v "$VERSION" '.version == $v and (.platforms | length) == 5' latest.json
      gh release upload "$TAG" latest.json --clobber --repo ${{ github.repository }}
  ```

  取り込むときは、**タグ（版）で固定**する。`main` を直に読まない。

## 出したあとの確認

```sh
curl -sL https://github.com/3pino/<app>/releases/latest/download/latest.json | jq '.version, (.platforms | keys)'
```

期待する版と 5 つの platform が出れば、アプリはこの版を見つけられる。
