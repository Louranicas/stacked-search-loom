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
ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || ROOT=""
[ -z "$ROOT" ] && ROOT="$PWD"
cd "$ROOT" || exit 1
SHA="$(git rev-parse --short "$SHA_IN")" || exit 1
# THE GATE'S OWN IDENTITY IS PART OF THE DECLARATION.
#
# CMD1 has twice had to explain that dc0aa32's verifypoint reads PASS/below-floor=0 while the live gate
# returns FAIL/below-floor=1/map-drift=3 — because it was declared under the OLD gate and retroactively
# failed by a later hardening. That is not a dishonest declaration, but a reader cannot tell: the record
# says PASS and says nothing about WHICH gate said so. A verdict is only meaningful relative to the
# standard that issued it, and a standard that can change while the verdict is silent is the
# habitat's artifact-staleness class — true when written, never re-checked.
#
# The gate that WOULD run for a sha is the one INSIDE that commit, because gate-from-sha.sh extracts the
# commit and runs the extraction's own script. So the identity is derivable, and recording it makes each
# declaration self-contained AND detects the other case: a declaration produced by a dirty working-tree
# gate script that differs from the committed one.
# Same empty-hash trap as in audit-verifypoints.sh: a failed `git show` piped into sha256sum yields
# e3b0c442…, so `[ -z ]` never fired and ABSENT-IN-COMMIT was unreachable. Check the producer first.
# Same M3 reasoning as audit-verifypoints.sh: history via GIT_DIR when the caller supplies it, so this
# works from an extraction with no worktree.
GITH() { if [ -n "${SSL2_GIT_DIR:-}" ]; then git --git-dir "$SSL2_GIT_DIR" "$@"; else git "$@"; fi; }
if GITH cat-file -e "${SHA}:test/gate-from-sha.sh" 2>/dev/null; then
  GATE_SHA="$(GITH show "${SHA}:test/gate-from-sha.sh" 2>/dev/null | sha256sum | cut -c1-16)"
else
  GATE_SHA="ABSENT-IN-COMMIT"
fi
GATE_SHA_LIVE="$(sha256sum ./test/gate-from-sha.sh 2>/dev/null | cut -c1-16)"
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
VALUE="VERIFYPOINT-DERIVED|cmd2|${SESSION}|$(date -u +%FT%TZ)|commit=${SHA}|gate_rc=${GATE_RC}|tests=${TOTAL}|suites=${SUITES}|failing=${FAILING}|expected_red=${RED}|below_floor=${FLOOR}|gate_sha=${GATE_SHA}|gate_sha_live=${GATE_SHA_LIVE}|verdict=${VERDICT}|scope=${SCOPE}|NOTE=every number above was PARSED from gate-from-sha output for this exact sha, not typed — R25(1) scar: a declared count that can drift from the gate is not a declaration. gate_sha SCOPES this verdict to the standard that issued it: a later gate hardening does not make this record dishonest, it makes it SCOPED — run test/audit-verifypoints.sh to see which declarations predate the current gate|"
atuin kv set --key "$KEY" "$VALUE" || exit 1
BACK="$(atuin kv get "$KEY")"
case "$BACK" in
  *"tests=${TOTAL}|"*) echo "DECLARED $KEY  tests=${TOTAL} suites=${SUITES} failing=${FAILING} rc=${GATE_RC}" ;;
  *) echo "READ-BACK MISMATCH for $KEY" >&2; exit 1 ;;
esac
