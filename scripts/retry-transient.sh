#!/usr/bin/env bash
# Usage: retry-transient.sh <command> [args...]
#
# Runs the command and retries only when it failed with a known transient error (see PATTERNS).
# Any other failure (compile error, failing test, ...) is not retried and fails as is.
# Android builds, for example, sometimes fail with 429 when Gradle fetches from Maven Central.
#
# TRIES      max attempts (default 4)
# WAIT_BASE  seconds to wait before the nth retry: WAIT_BASE * n (default 30)
#
# To retry another kind of transient failure, add its pattern to PATTERNS.
set -uo pipefail

PATTERNS=(
  'status code 429'
  'Too Many Requests'
  'HTTP 429'
)

tries="${TRIES:-4}"
wait_base="${WAIT_BASE:-30}"
log="$(mktemp)"
trap 'rm -f "$log"' EXIT

pattern="$(IFS='|'; echo "${PATTERNS[*]}")"

for ((n = 1; n <= tries; n++)); do
  "$@" 2>&1 | tee "$log"
  code="${PIPESTATUS[0]}"
  if [ "$code" -eq 0 ]; then
    exit 0
  fi
  if ! grep -qE "$pattern" "$log"; then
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
