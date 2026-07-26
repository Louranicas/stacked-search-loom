#!/usr/bin/env bash
# Audit every declared verifypoint against the CURRENT gate. READ-ONLY: it never rewrites a declaration.
#
# WHY THIS EXISTS
# --------------
# CMD1 has twice had to explain the same thing: `cmd2.verifypoint.dc0aa32` reads `PASS`/`below_floor=0`
# while running the live gate on dc0aa32 returns `FAIL`/`below_floor=1`/`map-drift=3`. Nothing was
# dishonest — the declaration was issued under the gate as it existed then, and a later hardening (which
# I added) retroactively failed that commit. But a reader of the KEY cannot tell. The record says PASS
# and says nothing about which standard said so.
#
# That is the habitat's artifact-staleness class: true when written, never re-checked. And when a human
# has to explain a record twice, the record is the defect, not the reader.
#
# THE FIX IS NOT TO REWRITE HISTORY. A verdict issued under an older gate is still a true statement about
# that gate; erasing or amending it would destroy the audit trail and invite exactly the "adjust the
# record until it agrees" habit an anti-Goodhart discipline exists to prevent. Instead each verdict is
# SCOPED to the standard that issued it, and the mismatch is REPORTED:
#
#   CURRENT   — declared under a gate byte-identical to the one at HEAD; the verdict still applies
#   SCOPED    — declared under a DIFFERENT gate; the verdict was true then and is not a claim about now
#   DIRTY     — the declaring run used a working-tree gate script differing from the commit's
#
# The gate that WOULD run for a sha is the one INSIDE that commit, because gate-from-sha.sh extracts the
# commit and runs the extraction's own copy. So a declaration's gate identity is derivable even for
# records written before `gate_sha` was recorded — which is what makes this audit work retroactively.
#
# Usage: test/audit-verifypoints.sh <session> [--recheck]
#   --recheck  additionally RE-RUN the current gate against each SCOPED commit and report what it says
#              now. Slow (one full gate run per commit) and never rewrites the declaration.
# Exit: 0 = every declaration is CURRENT; 1 = at least one is SCOPED or DIRTY; 2 = bad usage.
# A non-zero exit is not an error condition — it is the finding. No `set -e`: grep/atuin exit non-zero
# on legitimate outcomes branched on below.

SESSION="${1:-}"
RECHECK=0
case "${2:-}" in --recheck) RECHECK=1 ;; '') : ;; *) echo "unknown flag: $2" >&2; exit 2 ;; esac
if [ -z "$SESSION" ]; then
  echo "usage: test/audit-verifypoints.sh <session> [--recheck]" >&2
  exit 2
fi

# M3 (OBS-GATE): the gate no longer hands suites a WORKING-TREE handle — it exports SSL2_GIT_DIR
# (history only) and empties SSL2_REPO. So this script must work from a `git archive` EXTRACTION, which
# has no `.git` at all and where `git rev-parse --show-toplevel` fails outright. It previously exited 1
# there, silently producing no output, and 24 assertions in declarations.test.mjs failed with "input did
# not match" — a cascade three layers from its cause.
# History is reached through GIT_DIR when supplied; the working directory is simply where we already are.
ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || ROOT=""
[ -z "$ROOT" ] && ROOT="$PWD"
cd "$ROOT" || exit 1
# git invocations that need HISTORY (not a worktree) go through this wrapper.
GITH() {
  if [ -n "${SSL2_GIT_DIR:-}" ]; then git --git-dir "$SSL2_GIT_DIR" "$@"; else git "$@"; fi
}

LIVE_GATE="$(sha256sum ./test/gate-from-sha.sh 2>/dev/null | cut -c1-16)"
if [ -z "$LIVE_GATE" ]; then
  echo "REFUSING TO AUDIT: test/gate-from-sha.sh is unreadable, so there is no current standard to compare to" >&2
  exit 1
fi

echo "VERIFYPOINT AUDIT — session $SESSION"
echo "current gate (working tree): $LIVE_GATE"
echo "--------------------------------------------------------------------------"

# Enumerate declaration keys for this session. `kv list` is the only enumeration surface; a missing key
# is indistinguishable from an unwritten one (no TTL in atuin), so an empty list is reported as such
# rather than as "all clear".
# KV SOURCE IS INJECTABLE, so testing this logic never writes to the durable bus.
#
# atuin KV has NO TTL: every key written is permanent. Testing the classification by writing fixture
# declarations would therefore leave junk in the coordination substrate forever — the substrate the whole
# circle depends on surviving service death. A test that must pollute shared durable state to run is a
# design problem in the thing being tested, not an acceptable cost.
#
# `SSL2_KV_FIXTURE` points at a file of `key<TAB>value` lines and replaces the atuin reads entirely. It
# is a READ seam only: there is no write path here to redirect, because this script never writes.
kv_list() {
  if [ -n "${SSL2_KV_FIXTURE:-}" ]; then
    /usr/bin/grep -oE '^[^	]+' "$SSL2_KV_FIXTURE" 2>/dev/null
  else
    atuin kv list -n default 2>/dev/null
  fi
}
kv_get() {
  if [ -n "${SSL2_KV_FIXTURE:-}" ]; then
    /usr/bin/grep -F "$1	" "$SSL2_KV_FIXTURE" 2>/dev/null | head -1 | cut -f2-
  else
    atuin kv get "$1" 2>/dev/null
  fi
}

KEYS="$(kv_list | /usr/bin/grep -E "^cmd2\.verifypoint\.[0-9a-f]+\.${SESSION}$" | sort)"
if [ -z "$KEYS" ]; then
  echo "  NO DECLARATIONS FOUND for session $SESSION."
  echo "  That is NOT a pass: an empty read means never-written or wrong-key, never expiry (atuin has no TTL)."
  exit 1
fi

current=0; scoped=0; dirty=0; unresolved=0
for key in $KEYS; do
  val="$(kv_get "$key")"
  sha="$(printf '%s' "$key" | sed -E "s/^cmd2\.verifypoint\.([0-9a-f]+)\.${SESSION}$/\1/")"
  tests="$(printf '%s' "$val" | /usr/bin/grep -oE 'tests=[0-9]+' | head -1 | cut -d= -f2)"
  verdict="$(printf '%s' "$val" | /usr/bin/grep -oE 'verdict=GATE: [A-Z-]+' | head -1 | cut -d' ' -f2-)"
  recorded_gate="$(printf '%s' "$val" | /usr/bin/grep -oE 'gate_sha=[0-9a-fA-F]+|gate_sha=ABSENT-IN-COMMIT' | head -1 | cut -d= -f2)"
  recorded_live="$(printf '%s' "$val" | /usr/bin/grep -oE 'gate_sha_live=[0-9a-f]+' | head -1 | cut -d= -f2)"

  # DERIVED, so this works on records written before gate_sha existed.
  # NEVER PIPE A FALLIBLE PRODUCER STRAIGHT INTO A HASHER.
  #
  # This was `git show ... | sha256sum`. When git FAILS — unknown commit, missing path — it writes
  # nothing, sha256sum happily hashes EMPTY INPUT, and the pipeline returns e3b0c442…: a well-formed
  # 16-hex value that looks exactly like a gate identity and is a digest of nothing. The `-z` guard below
  # could therefore never fire, and an unresolvable commit was classified SCOPED (or CURRENT, had the
  # live gate also been absent) instead of UNRESOLVED.
  #
  # Third appearance of the empty-hash class this session: zen.27(d) had every over-budget file recorded
  # under the same e3b0c442 digest, and the rule generalises — a hasher always succeeds, so it will
  # manufacture a plausible digest from a failure unless the producer's exit status is checked FIRST.
  # EXISTENCE IS CHECKED SEPARATELY, AND THE BYTES ARE NEVER ROUND-TRIPPED THROUGH A VARIABLE.
  # My first fix captured the blob into `$gate_blob` and hashed that — but command substitution STRIPS
  # TRAILING NEWLINES, so `printf '%s' "$blob" | sha256sum` hashes different bytes than
  # `sha256sum <file>`. Every derived hash silently changed and stopped matching LIVE_GATE, turning eight
  # passing tests red. Fixing one trap by introducing a byte-fidelity bug is not a fix.
  # `git cat-file -e` answers "does this blob exist" with an exit status and no output, so existence and
  # hashing stay separate concerns and the hash pipeline keeps the file's exact bytes.
  if GITH cat-file -e "${sha}:test/gate-from-sha.sh" 2>/dev/null; then
    derived_gate="$(GITH show "${sha}:test/gate-from-sha.sh" 2>/dev/null | sha256sum | cut -c1-16)"
  else
    derived_gate=""
  fi
  if [ -z "$derived_gate" ]; then
    printf '  %-10s UNRESOLVED — commit not in this repo (or no gate script in it)\n' "$sha"
    unresolved=$((unresolved + 1))
    continue
  fi

  state="CURRENT"
  if [ "$derived_gate" != "$LIVE_GATE" ]; then state="SCOPED"; fi
  # A declaration whose declaring-run gate differed from the commit's own gate was produced against a
  # dirty tree — the same working-tree-as-proxy defect gate-from-sha was written to remove.
  if [ -n "$recorded_live" ] && [ -n "$recorded_gate" ] && [ "$recorded_live" != "$recorded_gate" ]; then
    state="DIRTY"
  fi

  printf '  %-10s %-8s tests=%-5s verdict=%-6s gate=%s' "$sha" "$state" "${tests:-?}" "${verdict:-?}" "$derived_gate"
  [ -z "$recorded_gate" ] && printf ' (gate_sha not recorded — derived)'
  printf '\n'

  case "$state" in
    CURRENT) current=$((current + 1)) ;;
    SCOPED)
      scoped=$((scoped + 1))
      echo "             ^ declared under a DIFFERENT gate than HEAD. The verdict was true for that"
      echo "               standard; it is NOT a claim about the current one. Advance the sentinel rather"
      echo "               than amending this record."
      if [ "$RECHECK" -eq 1 ]; then
        out="$(./test/gate-from-sha.sh "$sha" 2>&1)"
        now="$(printf '%s' "$out" | /usr/bin/grep -E '^GATE:' | head -1)"
        line="$(printf '%s' "$out" | /usr/bin/grep -E '^IN-COMMIT TOTAL' | head -1)"
        echo "               UNDER THE CURRENT GATE: ${now:-<no verdict line>}"
        echo "               ${line:-<no totals line>}"
      fi
      ;;
    DIRTY)
      dirty=$((dirty + 1))
      echo "             ^ the declaring run used a working-tree gate ($recorded_live) that differed from"
      echo "               the commit's own ($recorded_gate). The working tree is a PROXY for the commit."
      ;;
  esac
done

echo "--------------------------------------------------------------------------"
echo "AUDIT: current=$current scoped=$scoped dirty=$dirty unresolved=$unresolved"
if [ "$dirty" -ne 0 ]; then
  echo "RESULT: DIRTY DECLARATION(S) — a verdict was issued against a tree, not a commit."
  exit 1
fi
if [ "$scoped" -ne 0 ] || [ "$unresolved" -ne 0 ]; then
  echo "RESULT: SCOPED — $scoped declaration(s) predate the current gate. Not dishonest, not current."
  echo "        The live sentinel is the newest CURRENT declaration; older ones stay as audit trail."
  exit 1
fi
echo "RESULT: ALL CURRENT — every declaration was issued under the gate at HEAD."
exit 0
