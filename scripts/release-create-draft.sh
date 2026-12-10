#!/usr/bin/env bash
# Usage: release-create-draft.sh <TAG> <NAME> <REPO> [BODY]  -> prints the id of the draft release
#   e.g. release-create-draft.sh v0.3.0 "fixplor v0.3.0" 3pino/fixplor
# Creates a draft release for the tag, with generated release notes. The draft is published once,
# at the very end, by the release-publish action (see docs/release.md).
# A beta tag (vX.Y.Z-beta.N) makes a pre-release: GitHub never shows it as the latest release.
# The id comes from the creation response, because a draft cannot always be found by its tag later.
# Requires: gh (GH_TOKEN)
set -euo pipefail
TAG=${1:?TAG (e.g. v0.3.0)}; NAME=${2:?NAME (e.g. "fixplor v0.3.0")}; REPO=${3:?REPO (e.g. 3pino/fixplor)}; BODY=${4:-}
args=(-f tag_name="$TAG" -f name="$NAME" -F draft=true -F generate_release_notes=true)
if [[ $TAG == *-* ]]; then args+=(-F prerelease=true); fi
if [ -n "$BODY" ]; then args+=(-f body="$BODY"); fi
ID=$(gh api -X POST "repos/$REPO/releases" "${args[@]}" --jq .id)
if [ -z "$ID" ]; then
  echo "::error::Failed to create the release" >&2
  exit 1
fi
echo "$ID"
