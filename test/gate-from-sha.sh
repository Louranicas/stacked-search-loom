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

# docs/TEST_MAP.md IS THE SSOT FOR WHAT GETS HELD TO THE FLOOR (R35), so an unreadable map is not a
# missing nicety — it is the absence of the standard itself. Deriving from a file that is not there
# yields ZERO rows and therefore zero checks, which reads as "everything passed". Refuse instead.
if [ ! -r "$WORK/docs/TEST_MAP.md" ]; then
  echo "GATE: CONFIGURATION REFUSED — docs/TEST_MAP.md is absent or unreadable in $RESOLVED"
  echo "      It is the SSOT for the floor-scan module set. Deriving from an absent file yields zero"
  echo "      rows and zero checks, which is indistinguishable from a clean run."
  exit 3
fi
echo "--------------------------------------------------------------------------"

# Every lib module must have a declared covering suite. An untracked suite is now a HARD FAIL
# rather than a silently smaller number.
# bin/ IS WALKED TOO. It was not, so `bin/ssl2-run.mjs` — the file `just run-offline` and
# `just stack-demo` actually invoke — sat outside every standard this gate enforces and shipped with
# zero tests. The hole was one layer out from the defect the CLI was written to fix: lib/run.mjs existed
# and nothing called it; then the CLI was called and nothing tested it. A directory the gate never walks
# cannot be held to any floor, so "which directories count" is itself part of the standard.
missing=0
for m in "$WORK"/lib/*.mjs "$WORK"/bin/*.mjs; do
  [ -e "$m" ] || continue
  d="$(basename "$(dirname "$m")")"
  b="$(basename "$m" .mjs)"
  if [ ! -f "$WORK/test/$b.test.mjs" ] && ! /usr/bin/grep -q "$d/$b.mjs" "$WORK/docs/TEST_MAP.md" 2>/dev/null; then
    echo "  MISSING SUITE: $d/$b.mjs has no test/$b.test.mjs and is not declared in docs/TEST_MAP.md"
    missing=$((missing + 1))
  fi
done

# R11 carve-out, ratified: an ADVERSE PROBE may sit RED while its defects are open, provided it is
# declared here and still BLOCKS THE MERGE. It is reported separately so a real regression in a
# normal suite can never hide inside an expected-RED line — and so "expected-RED" can never quietly
# become a place to park failures. The count of open defects is printed every run.
EXPECTED_RED="adverse.test.mjs adverse-relevance.test.mjs adverse-root.test.mjs adverse-receipt.test.mjs adverse-stack.test.mjs adverse-relbound.test.mjs adverse-wiring.test.mjs adverse-voidq.test.mjs adverse-laundering.test.mjs adverse-binding.test.mjs adverse-ledger.test.mjs"

# ── SSL2_TEST_MIN IS VALIDATED BEFORE ANY SUITE RUNS, AND AN INVALID VALUE REFUSES THE GATE ──────
#
# ZEN finding.39, CMD1-confirmed. This block used to sit AFTER the suite loop and, for every invalid
# class, print a NOTE, fall back to the floor, and let the run EXIT 0. So
# `SSL2_TEST_MIN=<400 digits>` executed the entire gate and reported PASS at floor 50 — a caller who
# asked for a TIGHTER bar got a green run at the loosest one. R8.5 threshold-lowering family, in a new
# guise: the silent downgrade was not in the threshold arithmetic, it was in the FALLBACK.
#
# THE COMMENT BELOW ALREADY STATED THE RIGHT RULE — "a threshold we cannot evaluate must never become a
# threshold we do not enforce" — and the code did the opposite three lines later. Writing the rule is not
# implementing it, and a NOTE is not a gate: an automated consumer reads the exit code, not the prose.
#
# Now: the three INVALID classes refuse with rc=3 before a single suite runs (fail fast, and never spend
# a full gate run on a configuration that cannot be honoured). BELOW-FLOOR still CLAMPS UP, because that
# is a caller asking for something looser than the binding standard and the standard simply wins — a
# legitimate outcome, not an uninterpretable one. Unset means floor, as always.
#
# rc=3 is distinct from rc=1 (FAIL) and rc=2 (PASS-WITH-BLOCKERS) on purpose: a configuration refusal is
# not a verdict about the commit at all, and collapsing it into either would misreport what happened.
FLOOR=50
CEILING=100000   # a per-module count above this is not a standard, it is a typo or an attack
RAW="${SSL2_TEST_MIN:-$FLOOR}"
RAW="${RAW#+}"
refuse_config() {
  echo "GATE: CONFIGURATION REFUSED — $1"
  echo "      SSL2_TEST_MIN=${SSL2_TEST_MIN:-<unset>}"
  echo "      A threshold that cannot be evaluated must never become a threshold that is not enforced."
  echo "      Falling back to the floor and passing would report a GREEN gate at the LOOSEST bar to a"
  echo "      caller who asked for a tighter one (Zen finding.39). No suites were run."
  exit 3
}
case "$RAW" in
  ''|*[!0-9]*) refuse_config "not a plain decimal" ;;
esac
# LENGTH-BOUNDED BEFORE ARITHMETIC (Zen b081432). The digit filter admitted values beyond Bash's
# signed-64 range, so `$((10#$RAW))` SILENTLY OVERFLOWED — 99999999999999999999 became
# 7766279631452241919 and only the ceiling check caught it. A grammar that can overflow is not a
# grammar. 6 digits is far above any real per-module count.
if [ "${#RAW}" -gt 6 ]; then
  refuse_config "${#RAW} digits — beyond a representable threshold"
fi
RAW=$((10#$RAW))   # normalises 050 -> 50; safe now that RAW is digits-only AND length-bounded
if [ "$RAW" -gt "$CEILING" ]; then
  refuse_config "$RAW exceeds the sane ceiling $CEILING"
fi
if [ "$RAW" -lt "$FLOOR" ]; then
  # NOT a refusal: the caller asked for something looser than the binding standard, so the standard wins.
  echo "  NOTE: SSL2_TEST_MIN=$RAW is below the binding floor $FLOOR; CLAMPED UP (R8.5)."
  MIN="$FLOOR"
else
  MIN="$RAW"
fi

total=0; failed=0; suites=0; expected_red=0; contradict=0; red_detail=""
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
  base="$(basename "$f")"
  # EXACT-TOKEN MATCH, not substring. `grep -qF "$base"` against the whitespace-joined list matched any
  # SUBSTRING of a listed name: I verified `dverse.test.mjs` matches `adverse.test.mjs`. A probe with such
  # a name that FAILED would be silently reclassified as expected-red — merge-blocking but not FAILING —
  # so an unlisted red probe could ride in on a listed one's name. The carve-out that exists so a known
  # defect can sit red must never widen by accident; a fuzzy match on an allowlist is a fail-open.
  red_listed=0
  for _er in $EXPECTED_RED; do [ "$_er" = "$base" ] && red_listed=1 && break; done
  if [ "$rc" -ne 0 ] && [ "$red_listed" -eq 1 ]; then
    d="$(printf '%s' "$out" | /usr/bin/grep -oE 'DEFECTS=[0-9]+' | head -1)"
    printf '  %-26s rc=%s rows=%s  EXPECTED-RED (%s) — MERGE-BLOCKING\n' "$base" "$rc" "$n" "${d:-defects}"
    expected_red=$((expected_red + 1))
    red_detail="$red_detail $base:${d:-open}"
    total=$((total + n))
    continue
  fi
  printf '  %-26s rc=%s tests=%s\n' "$base" "$rc" "$n"
  total=$((total + n))
  [ "$rc" -ne 0 ] && failed=$((failed + 1))
  # ── A PROBE'S PRINTED COUNT MUST AGREE WITH ITS OWN EXIT CODE ──────────────────────────────────
  # adverse-relevance.test.mjs printed `DEFECTS=5` while exiting 0 for the entire session. Its rows
  # carry `defect:` and no `pass:`, so the summary line's `!r.pass` was always true and the counter
  # STRUCTURALLY COULD NOT REPORT ZERO. The gate read the right number; a human read the wrong one and
  # had no way to tell which. Nobody noticed because both numbers were printed side by side and the
  # green one was believed.
  # A count that disagrees with the verdict beside it is worse than no count, so the gate now refuses
  # the contradiction in either direction — a probe claiming defects while passing, or claiming none
  # while failing. This is the R25(1) declared-vs-measured rule applied to the probes themselves.
  pd="$(printf '%s' "$out" | /usr/bin/grep -oE 'DEFECTS=[0-9]+' | head -1 | cut -d= -f2)"
  if [ -n "$pd" ]; then
    if [ "$pd" -gt 0 ] && [ "$rc" -eq 0 ]; then
      echo "      COUNTER CONTRADICTION: $base prints DEFECTS=$pd but EXITED 0 — the printed count is not the gating count"
      contradict=$((contradict + 1))
    elif [ "$pd" -eq 0 ] && [ "$rc" -ne 0 ]; then
      echo "      COUNTER CONTRADICTION: $base prints DEFECTS=0 but EXITED $rc — it failed for a reason its own counter denies"
      contradict=$((contradict + 1))
    fi
  fi
done

echo "--------------------------------------------------------------------------"
# ---------------------------------------------------------------------------
# C1-3: THE BINDING GATE MUST CARRY THE BINDING STANDARD.
#
# The >=50-tests-per-module rule lived only in the repo-local justfile, which is a convenience front
# door — not the gate CMD1 ratified as binding. So the authoritative gate could pass a commit that
# violated the operator standard, and the only enforcement sat somewhere a reviewer might never run.
# A standard enforced solely by the optional path is not enforced.
#
# Floor is 50 and the environment may only RAISE it (R8.5) — the same clamp as the justfile, so the
# two front doors cannot disagree about the standard they share.
echo "--------------------------------------------------------------------------"
echo "T50 FLOOR — per-module test count (>= $MIN) + TEST_MAP declaration check"
below=0
drift=0
# ── THE FLOOR SET IS DERIVED FROM docs/TEST_MAP.md, NOT FROM A HARDCODED GLOB (R35 root fix) ─────
#
# It used to be `lib/*.mjs bin/*.mjs`. Zen finding.41: I added a TEST_MAP row for
# `test/gate-from-sha.sh` declaring 33 tests — below the floor of 50 — and the gate reported
# below-floor=0 PASS, because a path outside those two directories was invisible to the scan. The map
# had become a place a sub-floor count could sit and pass: declared, and structurally unenforceable.
#
# I first fixed that by ADDING a second loop over the declared rows. CMD1 called that a patch and was
# right: two sources for one question is how they diverge, and the next directory added to the repo would
# reopen the identical hole. WIDENING WHAT IS DECLARED WITHOUT WIDENING WHAT IS SCANNED CREATES A BYPASS,
# and the bypass looks like coverage — so the answer is one source, and it must be the SSOT.
#
# The glob does not disappear, it changes job: the MISSING-SUITE walk above still asserts that every
# lib/ and bin/ module IS declared here, so a module cannot escape the floor by being left out of the
# map. Declaration decides WHAT is held; the glob decides that nothing may go undeclared.
MODULE_ROWS="$(/usr/bin/grep -E '^\| *`' "$WORK/docs/TEST_MAP.md" | /usr/bin/grep -E '`[^`]+\.(mjs|js|sh)`')"
if [ -z "$MODULE_ROWS" ]; then
  echo "  TEST_MAP declares NO modules — the floor set would be empty, which is not a pass"
  below=$((below + 1))
fi
while IFS= read -r row; do
  [ -z "$row" ] && continue
  m="$(printf '%s' "$row" | /usr/bin/grep -oE '`[^`]+`' | head -1 | tr -d '`')"
  [ -z "$m" ] && continue
  d="$(dirname "$m")"
  b="$(basename "$m")"; b="${b%.mjs}"; b="${b%.js}"; b="${b%.sh}"
  # THE ROW'S DECLARED SUITE IS AUTHORITATIVE WHEN IT NAMES ONE.
  # This used to compute `test/<module>.test.mjs` by CONVENTION and consult the declaration only when that
  # file was absent — so a row naming `test/ghost.test.mjs` was silently ignored whenever the conventional
  # suite happened to exist. The map said one thing and the gate did another: another declared-but-ignored
  # value, the same class as MAX_FACTS, the unchecked counts, and the floor set itself. Found by my own
  # E05 while covering the gate's refusal paths.
  declared="$(printf '%s' "$row" | /usr/bin/grep -oE 'test/[A-Za-z0-9_.-]+\.mjs' | head -1)"
  if [ -n "$declared" ]; then
    suite="$WORK/$declared"
  else
    suite="$WORK/test/$b.test.mjs"
  fi
  if [ ! -f "$suite" ]; then
    # Shared coverage is legitimate but must be DECLARED in docs/TEST_MAP.md (R8 "no padding").
    # An undeclared module with no suite is already a hard FAIL above; here we resolve the declared
    # covering suite so a shared-coverage module is still held to the floor.
    # Resolve the DECLARED covering suite from docs/TEST_MAP.md: find the row naming this module,
    # then take the first test/... token on it. Plain fixed-string match on the module path, so no
    # regex escaping is involved (my first attempt mangled backticks through a heredoc and silently
    # resolved nothing — which then FAILED the gate closed, correctly, but for the wrong reason).
    declared="$(printf '%s' "$row" | /usr/bin/grep -oE 'test/[A-Za-z0-9_.-]+\.mjs' | head -1)"
    [ -n "$declared" ] && suite="$WORK/$declared"
  fi
  if [ ! -f "$suite" ]; then
    echo "  $m -> NO RESOLVABLE SUITE — cannot be held to the floor"
    below=$((below + 1)); continue
  fi
  sout="$(cd "$WORK" && SSL2_REPO="$REPO_ROOT" node "${suite#"$WORK"/}" 2>&1)"
  sn="$(printf '%s' "$sout" | /usr/bin/grep -oE 'SSL2-COUNT [0-9]+' | awk '{print $2}' | head -1)"
  if [ -z "$sn" ]; then
    echo "  $m -> $(basename "$suite") COUNT-UNREPORTED — cannot be held to the floor"
    below=$((below + 1)); continue
  fi
  if [ "$sn" -lt "$MIN" ]; then
    echo "  $m -> $(basename "$suite") has $sn tests, standard is $MIN  **BELOW FLOOR**"
    below=$((below + 1))
  else
    printf '  %-24s -> %-26s %s tests\n' "$m" "$(basename "$suite")" "$sn"
  fi
  # ── DECLARED COUNT MUST EQUAL THE MEASURED COUNT ────────────────────────────────────────────────
  # docs/TEST_MAP.md carries a test count per module and NOTHING CHECKED IT. Three rows had drifted
  # (143/160, 68/93) and `run.mjs` declared 75 against an actual 85 — stale BEFORE this session touched
  # it. That is the same defect as declaring a verifypoint of 793 against a gate of 796 (R25(1)): a
  # number typed once and never re-derived. An unchecked declaration is decoration, and decoration in a
  # document whose job is coverage reads as coverage. So the map is now held to the suite it describes.
  row="$row"  # the row IS the iteration subject now — no second lookup to drift from
  if [ -z "$row" ]; then
    echo "      TEST_MAP: no row for $m — a module absent from the map is undeclared coverage"
    drift=$((drift + 1))
  else
    dn="$(printf '%s' "$row" | awk -F'|' '{gsub(/[^0-9]/,"",$4); print $4}')"
    if [ -z "$dn" ]; then
      # Fail CLOSED: a row whose count field is not a plain integer cannot be compared, and treating
      # "unparseable" as "fine" is how a check becomes advisory.
      echo "      TEST_MAP: row for $m has no parseable count — cannot be held to its declaration"
      drift=$((drift + 1))
    elif [ "$dn" -ne "$sn" ]; then
      echo "      TEST_MAP DRIFT: $m declares $dn tests, $(basename "$suite") reports $sn"
      drift=$((drift + 1))
    fi
  fi
done <<MAPROWS
$MODULE_ROWS
MAPROWS

echo "--------------------------------------------------------------------------"
echo "IN-COMMIT TOTAL = $total across $suites suite(s); failing=$failed; missing-suites=$missing; expected-red=$expected_red; below-floor=$below; map-drift=$drift; counter-contradictions=$contradict"
if [ "$failed" -ne 0 ] || [ "$missing" -ne 0 ] || [ "$below" -ne 0 ] || [ "$drift" -ne 0 ] || [ "$contradict" -ne 0 ]; then
  echo "GATE: FAIL at $RESOLVED"
  exit 1
fi
if [ "$expected_red" -ne 0 ]; then
  echo "GATE: PASS-WITH-BLOCKERS at $RESOLVED — all normal suites green, but$red_detail"
  echo "      MERGE IS BLOCKED until the adverse defects are closed (R16). This is NOT a green gate."
  exit 2
fi
echo "GATE: PASS at $RESOLVED — this number IS reproducible from the sha"
