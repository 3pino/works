#!/usr/bin/env bash
# Usage: release-android-mapping.sh <APK> <MAPPING> <OUT>
#   e.g. release-android-mapping.sh fixplor_0.3.0_android-arm64.apk \
#          src-tauri/gen/android/app/build/outputs/mapping/universalRelease/mapping.txt \
#          fixplor_0.3.0_android-arm64-mapping.txt.gz
# R8 rewrites the line numbers (and shortens names) in the stack traces of a release APK. Only the
# mapping.txt of the same build restores them (docs/release.md). When R8 built the APK, writes <OUT>
# (the gzip of <MAPPING>); otherwise writes nothing. R8 records itself and the id of its mapping in the
# dex files (~~R8{..."pg-map-id":"<id>"...}) and writes "# pg_map_id: <id>" at the top of mapping.txt.
# Fails when R8 built the APK but <MAPPING> is missing or is the mapping of another build (another id).
# Requires: unzip, gzip
set -euo pipefail
APK=${1:?APK}; MAPPING=${2:?MAPPING}; OUT=${3:?OUT}
# unzip fails the script (pipefail) on a broken APK; grep finds nothing without R8 (D8 writes ~~D8{...})
markers=$(unzip -p "$APK" 'classes*.dex' | { grep -ao '~~R8{[^}]*}' || true; })
if [ -z "$markers" ]; then
  echo "R8 did not build $APK: there is no mapping.txt to keep"
  exit 0
fi
if [ ! -s "$MAPPING" ]; then
  echo "::error::R8 built $APK, but $MAPPING is missing"
  exit 1
fi
apk_id=$(sed -n 's/.*"pg-map-id":"\([^"]*\)".*/\1/p' <<< "$markers" | sort -u)
mapping_id=$(sed -n '/^# pg_map_id: /{s///p;q}' "$MAPPING")
if [ -z "$apk_id" ] || [ "$apk_id" != "$mapping_id" ]; then
  echo "::error::$MAPPING is not the mapping.txt of $APK (pg_map_id ${mapping_id:-none}, in the APK ${apk_id:-none})"
  exit 1
fi
gzip -9 -n -c "$MAPPING" > "$OUT"
echo "R8's mapping.txt (pg_map_id $apk_id) -> $OUT"
