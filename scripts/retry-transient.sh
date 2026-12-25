#!/usr/bin/env bash
# Usage: retry-transient.sh <command> [args...]
#
# Runs the command and retries only when it failed with a known transient error (see PATTERNS).
# Any other failure (compile error, failing test, ...) is not retried and fails as is.
# Android builds, for example, sometimes fail with 429 when Gradle fetches from Maven Central.
#
# TRIES      max attempts (default 5)
# WAIT_BASE  seconds to wait before the nth retry: WAIT_BASE * n (default 60; with 5 attempts the waits are
#            60 + 120 + 180 + 240 = 10 minutes. 4 attempts at 30 seconds (3 minutes in all) was not enough
#            for a 429 from Maven Central that lasted longer)
#
# To retry another kind of transient failure, add its pattern to PATTERNS.
#
# Gradle says `could not resolve plugin artifact` both for a version that does not exist and when a repository did not
# answer, so the artifact is looked up: it is retried unless every repository says it is not there (404).
# MAVEN_REPOS  the repositories asked (default: Maven Central, the Gradle Plugin Portal and Google, which alone has
#              the Android Gradle plugin)
set -uo pipefail

PATTERNS=(
  'status code 429'
  'Too Many Requests'
  'HTTP 429'
  'status code 50[0234]'
)
repos="${MAVEN_REPOS:-https://repo.maven.apache.org/maven2 https://plugins.gradle.org/m2 https://dl.google.com/dl/android/maven2}"

# True when a plugin artifact named in the log may only be out of reach for now
plugin_unreachable() {
  local coordinate group name version path repo status
  for coordinate in $(sed -n "s/.*could not resolve plugin artifact '\([^']*\)'.*/\1/p" "$log" | sort -u); do
    IFS=: read -r group name version <<<"$coordinate"
    path="${group//.//}/$name/$version/$name-$version.pom"
    for repo in $repos; do
      status="$(curl -sS -o /dev/null -w '%{http_code}' -L --head --max-time 30 "$repo/$path" 2>/dev/null)"
      [ "$status" != 404 ] && return 0
    done
  done
  return 1
}

tries="${TRIES:-5}"
wait_base="${WAIT_BASE:-60}"
log="$(mktemp)"
trap 'rm -f "$log"' EXIT

pattern="$(IFS='|'; echo "${PATTERNS[*]}")"

for ((n = 1; n <= tries; n++)); do
  "$@" 2>&1 | tee "$log"
  code="${PIPESTATUS[0]}"
  if [ "$code" -eq 0 ]; then
    exit 0
  fi
  if ! grep -qE "$pattern" "$log" && ! plugin_unreachable; then
    exit "$code"
  fi
  if [ "$n" -lt "$tries" ]; then
    wait=$((wait_base * n))
    echo "::warning::transient failure; retrying in ${wait}s (attempt ${n}/${tries})"
    sleep "$wait"
  fi
done
echo "::error::transient failure persisted; giving up after ${tries} attempts"
exit "$code"
