#!/usr/bin/env bash
# Usage: release-latest-json.sh <TAG> <VERSION> <REPO> <APP> [BUNDLES]  -> writes ./latest.json
#   e.g. release-latest-json.sh v0.3.0 0.3.0 3pino/fixplor fixplor
#        release-latest-json.sh v0.11.0 0.11.0 3pino/kakiume kakiume "deb nsis"
# BUNDLES: the bundles the app ships, space separated, from appimage, deb and nsis (default: all three).
#   Each one must have its .sig in the release; a missing one is an error.
# Builds the updater manifest (latest.json) from the release's .sig files (Tauri signatures made
# with the private key at build time). Same shape as what tauri-action produces. The app
# (tauri-plugin-updater) reads https://github.com/<REPO>/releases/latest/download/latest.json and
# verifies the .sig next to each file with the public key in tauri.conf.json before replacing itself.
# Builds run in parallel per OS, so no job writes latest.json; it is built here once, before publishing.
# Requires: gh (GH_TOKEN), jq
set -euo pipefail
TAG=${1:?TAG (e.g. v0.3.0)}; VERSION=${2:?VERSION (e.g. 0.3.0)}; REPO=${3:?REPO (e.g. 3pino/fixplor)}; APP=${4:?APP (e.g. fixplor)}
BUNDLES=${5:-appimage deb nsis}
dir=$(mktemp -d)
gh release download "$TAG" --repo "$REPO" --dir "$dir" --pattern '*.sig'
# Pin the URLs to this release (tag), so the URL/signature pairs never change when a newer version is published.
base="https://github.com/$REPO/releases/download/$TAG"
platforms='{}'
for bundle in $BUNDLES; do
  # The updater of a .deb install looks for linux-x86_64-deb first, then linux-x86_64 (the AppImage)
  case $bundle in
    appimage) file="${APP}_${VERSION}_amd64.AppImage"; keys="linux-x86_64 linux-x86_64-appimage" ;;
    deb) file="${APP}_${VERSION}_amd64.deb"; keys="linux-x86_64-deb" ;;
    nsis) file="${APP}_${VERSION}_x64-setup.exe"; keys="windows-x86_64 windows-x86_64-nsis" ;;
    *) echo "::error::Unknown bundle: $bundle (expected appimage, deb or nsis)"; exit 1 ;;
  esac
  test -s "$dir/$file.sig" || { echo "::error::$file.sig is missing"; exit 1; }
  for key in $keys; do
    platforms=$(jq --arg k "$key" --arg url "$base/$file" --rawfile sig "$dir/$file.sig" \
      '.[$k] = {signature:$sig, url:$url}' <<< "$platforms")
  done
done
test "$platforms" != '{}' || { echo "::error::No bundle given"; exit 1; }
jq -n --arg v "$VERSION" --arg date "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" --argjson platforms "$platforms" \
  '{version:$v, notes:"", pub_date:$date, platforms:$platforms}' > latest.json
