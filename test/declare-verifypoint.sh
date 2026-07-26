#!/usr/bin/env bash
# Declare a verifypoint whose numbers are DERIVED FROM THE GATE, never typed.
#
# R25(1): I declared e621631 as "793 tests" while gate-from-sha reported 796. I had typed the count from
# an earlier reading instead of reading it back from the gate for THAT commit. That is the same
# declared-vs-observable gap this whole sprint has been closing, committed in the very artifact whose job
# is to be accurate about it — and a declaration that can drift from the gate is not a declaration.
#
# This script runs the gate and parses its own output, so the declared number cannot disagree with it.
# Usage: test/declare-verifypoint.sh <sha> <session> [scope text]
set -o pipefail
SHA_IN="${1:-HEAD}"; SESSION="${2:?session required}"; SCOPE="${3:-}"
ROOT="$(git rev-parse --show-toplevel)" || exit 1
cd "$ROOT" || exit 1
SHA="$(git rev-parse --short "$SHA_IN")" || exit 1
OUT="$(./test/gate-from-sha.sh "$SHA" 2>&1)"; GATE_RC=$?
LINE="$(printf '%s' "$OUT" | /usr/bin/grep -E '^IN-COMMIT TOTAL' | head -1)"
VERDICT="$(printf '%s' "$OUT" | /usr/bin/grep -E '^GATE:' | head -1)"
if [ -z "$LINE" ]; then
  echo "REFUSING TO DECLARE: the gate produced no IN-COMMIT TOTAL line for $SHA" >&2
  exit 1
fi
TOTAL="$(printf '%s' "$LINE" | /usr/bin/grep -oE 'TOTAL = [0-9]+' | /usr/bin/grep -oE '[0-9]+')"
SUITES="$(printf '%s' "$LINE" | /usr/bin/grep -oE 'across [0-9]+' | /usr/bin/grep -oE '[0-9]+')"
FAILING="$(printf '%s' "$LINE" | /usr/bin/grep -oE 'failing=[0-9]+' | /usr/bin/grep -oE '[0-9]+')"
RED="$(printf '%s' "$LINE" | /usr/bin/grep -oE 'expected-red=[0-9]+' | /usr/bin/grep -oE '[0-9]+')"
FLOOR="$(printf '%s' "$LINE" | /usr/bin/grep -oE 'below-floor=[0-9]+' | /usr/bin/grep -oE '[0-9]+')"
KEY="cmd2.verifypoint.${SHA}.${SESSION}"
VALUE="VERIFYPOINT-DERIVED|cmd2|${SESSION}|$(date -u +%FT%TZ)|commit=${SHA}|gate_rc=${GATE_RC}|tests=${TOTAL}|suites=${SUITES}|failing=${FAILING}|expected_red=${RED}|below_floor=${FLOOR}|verdict=${VERDICT}|scope=${SCOPE}|NOTE=every number above was PARSED from gate-from-sha output for this exact sha, not typed — R25(1) scar: a declared count that can drift from the gate is not a declaration|"
atuin kv set --key "$KEY" "$VALUE" || exit 1
BACK="$(atuin kv get "$KEY")"
case "$BACK" in
  *"tests=${TOTAL}|"*) echo "DECLARED $KEY  tests=${TOTAL} suites=${SUITES} failing=${FAILING} rc=${GATE_RC}" ;;
  *) echo "READ-BACK MISMATCH for $KEY" >&2; exit 1 ;;
esac
