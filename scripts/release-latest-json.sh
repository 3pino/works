#!/usr/bin/env bash
# Usage: release-latest-json.sh <TAG> <VERSION> <REPO> <APP>  -> writes ./latest.json
#   e.g. release-latest-json.sh v0.3.0 0.3.0 3pino/fixplor fixplor
# Builds the updater manifest (latest.json) from the release's .sig files (Tauri signatures made
# with the private key at build time). Same shape as what tauri-action produces. The app
# (tauri-plugin-updater) reads https://github.com/<REPO>/releases/latest/download/latest.json and
# verifies the .sig next to each file with the public key in tauri.conf.json before replacing itself.
# Builds run in parallel per OS, so no job writes latest.json; it is built here once, before publishing.
# Requires: gh (GH_TOKEN), jq
set -euo pipefail
TAG=${1:?TAG (e.g. v0.3.0)}; VERSION=${2:?VERSION (e.g. 0.3.0)}; REPO=${3:?REPO (e.g. 3pino/fixplor)}; APP=${4:?APP (e.g. fixplor)}
dir=$(mktemp -d)
gh release download "$TAG" --repo "$REPO" --dir "$dir" --pattern '*.sig'
# Pin the URLs to this release (tag), so the URL/signature pairs never change when a newer version is published.
base="https://github.com/$REPO/releases/download/$TAG"
APPIMAGE="${APP}_${VERSION}_amd64.AppImage"
DEB="${APP}_${VERSION}_amd64.deb"
NSIS="${APP}_${VERSION}_x64-setup.exe"
for f in "$APPIMAGE" "$DEB" "$NSIS"; do
  test -s "$dir/$f.sig" || { echo "::error::$f.sig is missing"; exit 1; }
done
jq -n --arg v "$VERSION" --arg date "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" \
  --arg ai "$base/$APPIMAGE" --rawfile ais "$dir/$APPIMAGE.sig" \
  --arg deb "$base/$DEB" --rawfile debs "$dir/$DEB.sig" \
  --arg ns "$base/$NSIS" --rawfile nss "$dir/$NSIS.sig" \
  '{version:$v, notes:"", pub_date:$date, platforms:{
     "linux-x86_64":{signature:$ais,url:$ai},
     "linux-x86_64-appimage":{signature:$ais,url:$ai},
     "linux-x86_64-deb":{signature:$debs,url:$deb},
     "windows-x86_64":{signature:$nss,url:$ns},
     "windows-x86_64-nsis":{signature:$nss,url:$ns}}}' > latest.json
