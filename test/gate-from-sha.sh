#!/usr/bin/env bash
# Gate a COMMIT, not the working tree.
#
# S1010921 scar (found by cmd3, not by me): I declared a 512-test gate at 0910a7e while
# test/facts.test.mjs, test/stack.test.mjs and lib/stack.mjs were UNTRACKED — 249 of those tests,
# and the module under test for stacking, were not in the commit at all. The gate had been run
# against my WORKING TREE and the number reported as the commit's. The working tree is a PROXY for
# the commit; this script removes the proxy by extracting the sha and gating the extraction.
#
# Usage: test/gate-from-sha.sh [<sha>]   (default HEAD)
# Exit:  0 = every suite in the commit passes; 1 = any failure OR any expected file missing.
# No set -e: node/grep exit non-zero on legitimate outcomes we branch on ourselves.

SHA="${1:-HEAD}"
REPO_ROOT="$(git rev-parse --show-toplevel)" || exit 1
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

git -C "$REPO_ROOT" archive "$SHA" | tar -x -C "$WORK" || { echo "FAIL: cannot extract $SHA"; exit 1; }
RESOLVED="$(git -C "$REPO_ROOT" rev-parse --short "$SHA")"

echo "GATE-FROM-SHA $RESOLVED  (extracted to a temp dir; working tree NOT consulted)"
echo "--------------------------------------------------------------------------"

# Every lib module must have a declared covering suite. An untracked suite is now a HARD FAIL
# rather than a silently smaller number.
missing=0
for m in "$WORK"/lib/*.mjs; do
  [ -e "$m" ] || continue
  b="$(basename "$m" .mjs)"
  if [ ! -f "$WORK/test/$b.test.mjs" ] && ! /usr/bin/grep -q "lib/$b.mjs" "$WORK/docs/TEST_MAP.md" 2>/dev/null; then
    echo "  MISSING SUITE: lib/$b.mjs has no test/$b.test.mjs and is not declared in docs/TEST_MAP.md"
    missing=$((missing + 1))
  fi
done

total=0; failed=0; suites=0
for f in "$WORK"/test/*.test.mjs "$WORK"/test/ac.mjs; do
  [ -e "$f" ] || continue
  suites=$((suites + 1))
  out="$(cd "$WORK" && SSL2_REPO="$REPO_ROOT" node "${f#"$WORK"/}" 2>&1)"; rc=$?
  n="$(printf '%s' "$out" | /usr/bin/grep -oE 'SSL2-COUNT [0-9]+' | awk '{print $2}' | head -1)"
  if [ -z "$n" ]; then
    n="$(printf '%s' "$out" | /usr/bin/grep -oE '[0-9]+/[0-9]+ tests' | head -1 | cut -d/ -f1)"
  fi
  if [ -z "$n" ]; then
    echo "  $(basename "$f"): rc=$rc COUNT-UNREPORTED -> treated as FAIL (a suite that will not state its count cannot be gated)"
    failed=$((failed + 1))
    continue
  fi
  printf '  %-26s rc=%s tests=%s\n' "$(basename "$f")" "$rc" "$n"
  total=$((total + n))
  [ "$rc" -ne 0 ] && failed=$((failed + 1))
done

echo "--------------------------------------------------------------------------"
echo "IN-COMMIT TOTAL = $total across $suites suite(s); failing=$failed; missing-suites=$missing"
if [ "$failed" -ne 0 ] || [ "$missing" -ne 0 ]; then
  echo "GATE: FAIL at $RESOLVED"
  exit 1
fi
echo "GATE: PASS at $RESOLVED — this number IS reproducible from the sha"
