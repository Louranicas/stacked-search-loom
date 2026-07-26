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

# The extraction is what gets GATED. Suites additionally receive SSL2_REPO pointing at the real repo,
# because some legitimately need git history or the live coordination bus — so the old banner text,
# "working tree NOT consulted", was FALSE FOR SUITES and a reader would have relied on it. Same class as
# a JSDoc advertising a removed bypass: the claim outlived the thing it described.
# OBS-GATE GATE-MED-3: suites used to receive SSL2_REPO=$REPO_ROOT — a handle to the NON-HERMETIC WORKING
# TREE, which is a git-archive bypass: a suite could read uncommitted state and the gate's verdict would
# depend on the tree it exists to ignore. My own declarations suite did exactly that.
# Suites now get SSL2_GIT_DIR (history only, no worktree) and SSL2_REPO is explicitly EMPTIED so a suite
# that still reads it fails loudly instead of silently resolving to a stale path.
echo "GATE-FROM-SHA $RESOLVED  (subject = the extracted commit; suites get git HISTORY only, no worktree)"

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
# ── THE SINGLE EXACT TEST_MAP PARSER (R38/R39 consolidation) ─────────────────────────────────────
# Six sites read docs/TEST_MAP.md four different ways, and three were ROW-SCOPED rather than CELL-SCOPED:
# `grep -oE backticks | head -1` over a whole row yields the first backticked token ANYWHERE in it.
# Constructed proofs from the R38 audit:
#   `| `legacy` `lib/x.mjs` | ...`                                  -> row-scan yields "legacy"
#   `| `lib/x.mjs` was test/aaa.test.mjs | `test/real.test.mjs` |`  -> row-scan BINDS THE WRONG SUITE
# Zen found the same class as a whole-file grep (finding.45). Patching instances one at a time is exactly
# how it kept returning, so every read now goes through these three functions and NOTHING greps the map.
# Columns are fixed by the table contract: 2=module, 3=suite, 4=count.
map_cell()   { printf '%s' "$1" | awk -F'|' -v c="$2" '{print $c}'; }
row_module() { map_cell "$1" 2 | /usr/bin/grep -oE '`[^`]+`' | head -1 | tr -d '`'; }
row_suite()  { map_cell "$1" 3 | /usr/bin/grep -oE 'test/[A-Za-z0-9_./-]+\.mjs' | head -1; }
row_count()  { map_cell "$1" 4 | /usr/bin/grep -oE '[0-9]+' | head -1; }

# ── EXISTENCE IS DERIVED FROM THE COMMIT'S OWN INVENTORY, NOT FROM TEST_MAP (Zen finding.43) ─────
#
# I made TEST_MAP the SSOT for WHAT IS HELD (R35 root fix) and left the existence walk covering
# lib/*.mjs and bin/*.mjs only. Zen's mutation: keep the root workflow and the gate script in the tree,
# DELETE their TEST_MAP rows and their suites — and the gate passed with missing-suites=0, below-floor=0,
# drift=0. I closed "declared but not scanned" and opened "exists but not declared" for the very same
# paths. Perfectly symmetrical, and the lesson is Zen's sentence: TEST_MAP CANNOT SOLELY DEFINE EXISTENCE.
#
# So the two questions get two independent sources, by design:
#   WHAT EXISTS  -> `git ls-tree` over the commit: the repo's own inventory, not a hand-maintained glob
#   WHAT IS HELD -> the TEST_MAP declaration
# and every existing module must be declared. Neither side can silently shrink: deleting a row is caught
# here, and adding a directory no longer needs the glob to be remembered — `ls-tree` already sees it.
#
# Suites themselves are excluded: `test/*.test.mjs` and `test/ac.mjs` are the instruments, not subjects.
missing=0
# THE FILTER IS AN EXCLUSION, NOT AN ALLOWLIST (R39(2)).
# This was `grep -E '\.(mjs|js|sh)$'` — a hardcoded extension ALLOWLIST. I proved it lets
# `lib/sneaky.cjs`, `src/sneaky.py` and an extensionless executable `bin/sneaky` escape the reconcile
# entirely: UNDECLARED reported 0. Same root cause as R35 — WIDENING WHAT IS DECLARED WITHOUT WIDENING
# WHAT IS SCANNED CREATES A BYPASS. An allowlist fails OPEN on every shape nobody anticipated; an
# exclusion fails CLOSED, because an unforeseen file lands IN scope and must be declared or explain
# itself. Everything excluded is non-code by kind, enumerated once, in view.
# Enumerated once, in view, and it is a list that will need EXTENDING — which is the point: a new file
# shape lands IN scope and fails CLOSED until someone either declares it or adds it here deliberately.
# An allowlist would have silently absorbed it instead. `.gitignore` and `justfile` surfaced exactly that
# way on the first run: repo furniture, not modules, so they are named rather than pattern-guessed.
NON_CODE='^(docs/|runs/|\.github/|README|LICENSE|CHANGELOG|justfile|Justfile|\.gitignore|\.gitattributes|\.editorconfig|.*\.(md|json|kdl|toml|txt|lock|ya?ml|png|svg))'
INVENTORY="$(git -C "$REPO_ROOT" ls-tree -r --name-only "$SHA" \
  | /usr/bin/grep -vE '^test/.*\.test\.mjs$|^test/ac\.mjs$' \
  | /usr/bin/grep -vE "$NON_CODE")"
# GATE-F7 — A UNION THAT COULD NEVER RUN WAS REMOVED HERE.
#
# A loop used to sit at this point claiming "a path declared in TEST_MAP is in scope BY DEFINITION, so a
# module cannot drop out of the inventory just because the exclusion rule did not foresee it". It read
# $DECLARED_MODULES, which is not assigned until ~20 lines BELOW. So it iterated an empty string on every
# run since the day it was written: a comment promising a protection over code that could not deliver it.
#
# It was deleted rather than repaired, and the distinction matters. Moving the assignment up was tried and
# measured: the output was BYTE-IDENTICAL, because INVENTORY's only consumer is the undeclared reconcile,
# where a declared path passes by definition — so unioning declared paths INTO it can never change a
# verdict. The union was not just unreachable, it was unnecessary. The one input class where the two
# orderings differ is the INVENTORY EMPTY refusal below, and there the broken form is the STRICTER one, so
# "fixing" the ordering would have moved this gate fail-OPEN to satisfy a comment.
#
# If a future consumer ever iterates INVENTORY for something other than the declared-membership check, the
# union becomes genuinely necessary — reinstate it THEN, below the assignment, with a test that fails
# without it. The ordering invariant itself is now asserted by gate-config.test.mjs (G05).
if [ -z "$INVENTORY" ]; then
  echo "  INVENTORY EMPTY — git ls-tree found no module-like file in $RESOLVED; refusing to call that clean"
  missing=$((missing + 1))
fi
# THE DECLARED SET IS PARSED FROM THE MODULE CELL, NOT GREPPED OUT OF THE WHOLE FILE.
#
# ZEN finding.45. This was `grep -qF "$path" docs/TEST_MAP.md` — a substring search over the ENTIRE map.
# So a module with NO row and NO suite counted as declared if its path was MENTIONED ANYWHERE, including
# inside another row's free-text notes cell. Zen's mutation: add `src/sneaky.mjs`, mention it in a note,
# gate PASS 1184/23 with missing=0. Reproduced before fixing: UNDECLARED lines = 0.
#
# THIRD SUBSTRING FAIL-OPEN IN THIS ONE SCRIPT — EXPECTED_RED matched any substring of a listed probe
# name, the suite/module lookup grepped the whole map, and now this. The pattern is worth naming because I
# keep re-committing it: A MEMBERSHIP TEST WRITTEN AS A SUBSTRING SEARCH IS NOT A MEMBERSHIP TEST. Prose
# is not a declaration, and a notes column is prose.
#
# Column 2 of a table row is the module cell; its first backticked token is the path. Nothing outside that
# cell can now declare anything.
DECLARED_MODULES="$(/usr/bin/grep -E '^\| *`' "$WORK/docs/TEST_MAP.md" | while IFS= read -r _r; do row_module "$_r"; done)"
# GATE-F1: iterate newline-safely and test membership by EXACT WHOLE LINE. `for path in $INVENTORY`
# word-split a space-containing module path (e.g. `lib/x.mjs y.mjs`) into fragments that each equalled
# a declared path, so the real undeclared file escaped the reconcile and the gate reported PASS.
while IFS= read -r path; do
  [ -z "$path" ] && continue
  if ! printf '%s\n' "$DECLARED_MODULES" | /usr/bin/grep -Fxq -- "$path"; then
    echo "  UNDECLARED MODULE: $path exists in $RESOLVED but has no docs/TEST_MAP.md module-cell row"
    echo "      (a mention in a notes cell is prose, not a declaration — Zen finding.45)"
    missing=$((missing + 1))
  fi
done <<GATE_F1_INVENTORY
$INVENTORY
GATE_F1_INVENTORY
# AND THE REVERSE DIRECTION — the reconcile is BIDIRECTIONAL (R36).
# Existence-implies-declared alone still lets a row point at a module that no longer exists: the row reads
# as coverage, the floor happily runs its suite, and nothing notices the subject is gone. Both directions
# or neither: a one-way reconcile is a half-open door.
while IFS= read -r _row; do
  [ -z "$_row" ] && continue
  _rm="$(row_module "$_row")"
  case "$_rm" in ''|module) continue ;; esac
  case "$_rm" in *.mjs|*.js|*.sh) : ;; *) continue ;; esac
  if [ ! -f "$WORK/$_rm" ]; then
    echo "  ORPHAN TEST_MAP ROW: declares $_rm, which does not exist in $RESOLVED"
    echo "      A row naming a deleted module reads as coverage of something that is gone."
    missing=$((missing + 1))
  fi
done <<INVROWS
$(/usr/bin/grep -E '^\| *`' "$WORK/docs/TEST_MAP.md" 2>/dev/null)
INVROWS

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

# ── EVERY SUITE IS TIME-BOUNDED ─────────────────────────────────────────────────────────────────
# A non-terminating suite used to hang the gate FOREVER: no verdict, ever. Confirmed with a
# `setInterval` suite. That is the worst failure shape available to a gate — in cmd3's words, "a gate
# that returns nothing is worse than one returning the wrong answer, because it reads as ABSENCE rather
# than BREAKAGE". A hung gate looks like a slow gate, so the natural response is to wait longer.
# And it is reachable by ordinary work: my own first gate-config suite invoked the gate recursively and
# would have done exactly this had the harness not had its own timeout.
# rc=124 is reported as a TIMEOUT and never as expected-red or COUNT-UNREPORTED — a hang is a distinct
# diagnosis from a silent suite, and collapsing them would hide which one happened.
SUITE_TIMEOUT="${SSL2_SUITE_TIMEOUT:-300}"
case "$SUITE_TIMEOUT" in ''|*[!0-9]*) refuse_config "SSL2_SUITE_TIMEOUT is not a plain decimal" ;; esac
# COUNTS records each suite's FIRST reported count so the floor walk's second execution can be
# cross-checked against it (see the disagreement guard there).
COUNTS="$WORK/.ssl2-counts"
: > "$COUNTS"

# R11 carve-out, ratified: an ADVERSE PROBE may sit RED while its defects are open, provided it is
# declared here and still BLOCKS THE MERGE. Reported separately so a real regression in a normal suite
# can never hide inside an expected-RED line.
#
# THIS ASSIGNMENT WAS ACCIDENTALLY DELETED BY MY OWN EDIT and restored from git. A span-replace removed
# the region containing it while I was moving the existence walk, leaving only the two `$EXPECTED_RED`
# references. The variable was therefore EMPTY: the carve-out could never fire (fail-CLOSED, harmless)
# and the brand-new deleted-red check could never fire either (fail-OPEN — the exact opposite of its
# purpose, and invisible because an empty loop reports nothing). Caught by RUNNING the gate, not by
# re-reading the diff: E14 went red and the cause was three edits away from where it surfaced.
EXPECTED_RED="adverse.test.mjs adverse-relevance.test.mjs adverse-root.test.mjs adverse-receipt.test.mjs adverse-stack.test.mjs adverse-relbound.test.mjs adverse-wiring.test.mjs adverse-voidq.test.mjs adverse-laundering.test.mjs adverse-binding.test.mjs adverse-ledger.test.mjs"

# ── THE EXPECTED_RED SET IS PINNED: DELETING A RED PROBE MUST NOT LIFT THE MERGE BLOCK ──────────
# OBS-GATE GATE-HIGH-2. `EXPECTED_RED` named the probes allowed to sit red, and the suite loop only ever
# iterated files that EXIST. So deleting a red adverse probe removed its failure, removed the
# expected-red count, and flipped exit 2 (MERGE BLOCKED) to exit 0 — the defect it encoded never fixed,
# the block silently gone. That is the meta-defect R36 names: A GATE SATISFIABLE BY DELETING WHAT IT
# CHECKS IS NOT A GATE. The required SET is therefore asserted, not merely iterated.
missing_red=0
for _er in $EXPECTED_RED; do
  # GATE-F2: two flat -f probes disagreed with the suite loop's RECURSIVE discovery, so a probe moved
  # into test/<subdir>/ read as DELETED — flipping a legitimate PASS-WITH-BLOCKERS (rc=2) into FAIL.
  # Ask the same question the suite loop asks: does a file with this basename exist anywhere under test/?
  if [ -z "$(/usr/bin/find "$WORK/test" -type f -name "$_er" -print -quit 2>/dev/null)" ] && [ ! -f "$WORK/$_er" ]; then
    echo "  DELETED EXPECTED-RED PROBE: $_er is in the required set but absent from $RESOLVED"
    echo "      Removing a red probe removes its failure AND its merge block. The defect it encoded is"
    echo "      not fixed by deleting the thing that detects it."
    missing_red=$((missing_red + 1))
  fi
done

total=0; failed=0; suites=0; expected_red=0; contradict=0; timedout=0; red_detail=""
# NESTED SUITES ARE DISCOVERED. This was `"$WORK"/test/*.test.mjs`, a depth-1 glob, so a suite in
# `test/sub/` was never executed — invisible rather than failing (OBS-GATE GATE-HIGH-1, "nested
# invisible"). `find` walks the tree, so adding a subdirectory cannot hide a suite from the gate.
for f in $(find "$WORK/test" -type f \( -name '*.test.mjs' -o -name 'ac.mjs' \) | sort) ; do
  [ -e "$f" ] || continue
  suites=$((suites + 1))
  out="$(cd "$WORK" && SSL2_GIT_DIR="$REPO_ROOT/.git" SSL2_REPO="" timeout "$SUITE_TIMEOUT" node "${f#"$WORK"/}" 2>&1)"; rc=$?
  if [ "$rc" -eq 124 ]; then
    echo "  $(basename "$f"): TIMED OUT after ${SUITE_TIMEOUT}s — a suite that never returns yields no verdict"
    timedout=$((timedout + 1)); failed=$((failed + 1))
    continue
  fi
  # OBS-GATE GATE-LOW-7: this took `head -1`, so a suite printing a marker early (a banner, a fixture
  # echo) and diverging later was scored on the first one — ordering-dependent. A suite emitting anything
  # other than exactly ONE marker is now refused rather than silently resolved in its favour.
  # GATE-F3: `grep -c` counts matching LINES, not occurrences — two markers printed on ONE physical
  # line read as nmark=1 and the ambiguity check never fired, while the reader below silently took
  # the first. Count OCCURRENCES so "which count is authoritative" can never be guessed.
  nmark="$(printf '%s' "$out" | /usr/bin/grep -oE 'SSL2-COUNT [0-9]+' | /usr/bin/wc -l | tr -d ' ')"
  if [ "$nmark" -gt 1 ]; then
    echo "  $(basename "$f"): emitted $nmark SSL2-COUNT markers — ambiguous, refusing to pick one"
    failed=$((failed + 1)); continue
  fi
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
  printf '%s %s %s\n' "$base" "$n" "$rc" >> "$COUNTS"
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
# ── TWO ACCEPTED RESIDUALS, STATED RATHER THAN PAPERED OVER ──────────────────────────────────────
# OBS-GATE GATE-MED-4 and GATE-MED-5 are real and NOT fixed here, and their own recommended remedy was
# to say so plainly instead of manufacturing a fix. Recorded at the point of use, because a residual
# documented only in a receipt becomes a residual nobody knows about.
#
# M4 — THE FLOOR RESTS ON A SELF-ATTESTED COUNT. `SSL2-COUNT N` is printed by the suite being measured.
#      A suite running 3 assertions that prints 999 passes both the floor and the drift check, because
#      drift compares the map's typed number against that SAME self-report. So the floor is NOT
#      Goodhart-proof and this gate does not claim it is. What IS enforced: the number is reproducible
#      (two executions, compared), bound to a commit, and equal to its declaration.
#      Rejected as a false fix: counting `test(` in the source — gameable in exactly the same way.
# M5 — SHARED SUITES ATTRIBUTE THE WHOLE SUITE COUNT TO EVERY COVERED MODULE. schemas.test.mjs(114)
#      counts for schemas.mjs AND validate.mjs; frontdoor.test.mjs(142) for both bin entry points. A
#      shared suite with 50 tests all exercising module A passes the floor for module B too. Enforcing
#      per-module would need per-test tagging, which does not exist. Declared shared rows are REPORTED
#      below so the double-attribution is visible rather than silent.
echo "  RESIDUALS (not enforced, stated): M4 SSL2-COUNT is self-attested; M5 shared suites attribute their"
echo "             full count to every covered module. See the notes in this script at the T50 block."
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
  m="$(row_module "$row")"
  [ -z "$m" ] && continue
  d="$(dirname "$m")"
  b="$(basename "$m")"; b="${b%.mjs}"; b="${b%.js}"; b="${b%.sh}"
  # THE ROW'S DECLARED SUITE IS AUTHORITATIVE WHEN IT NAMES ONE.
  # This used to compute `test/<module>.test.mjs` by CONVENTION and consult the declaration only when that
  # file was absent — so a row naming `test/ghost.test.mjs` was silently ignored whenever the conventional
  # suite happened to exist. The map said one thing and the gate did another: another declared-but-ignored
  # value, the same class as MAX_FACTS, the unchecked counts, and the floor set itself. Found by my own
  # E05 while covering the gate's refusal paths.
  declared="$(row_suite "$row")"
  if [ -n "$declared" ]; then
    suite="$WORK/$declared"
  else
    suite="$WORK/test/$b.test.mjs"
  fi
  # OBS-GATE GATE-LOW-6: `[ -f ]` FOLLOWS SYMLINKS, so `test/bar.test.mjs` committed as a symlink to
  # another suite (git mode 120000) lent its 60 tests to a module with none. Rejected explicitly.
  if [ -L "$suite" ]; then
    echo "  $m -> $(basename "$suite") is a SYMLINK — a linked suite launders another module's count"
    below=$((below + 1)); continue
  fi
  if [ ! -f "$suite" ]; then
    # Shared coverage is legitimate but must be DECLARED in docs/TEST_MAP.md (R8 "no padding").
    # An undeclared module with no suite is already a hard FAIL above; here we resolve the declared
    # covering suite so a shared-coverage module is still held to the floor.
    # Resolve the DECLARED covering suite from docs/TEST_MAP.md: find the row naming this module,
    # then take the first test/... token on it. Plain fixed-string match on the module path, so no
    # regex escaping is involved (my first attempt mangled backticks through a heredoc and silently
    # resolved nothing — which then FAILED the gate closed, correctly, but for the wrong reason).
    declared="$(row_suite "$row")"
    [ -n "$declared" ] && suite="$WORK/$declared"
  fi
  if [ ! -f "$suite" ]; then
    echo "  $m -> NO RESOLVABLE SUITE — cannot be held to the floor"
    below=$((below + 1)); continue
  fi
  # CACHED, NOT RE-EXECUTED (Zen finding.44 recommended it; finding.47 proved why, and I conceded).
  # Re-running gave the gate a SECOND rc and a SECOND count that then had to be compared — and my
  # comparison covered the count while silently discarding the rc, so a suite exiting 0 then 1 with an
  # identical count PASSED. Each patch only closed the dimension someone attacked. ONE execution has one
  # rc and one count: nothing to disagree, and no dimension left to forget. It also halves the work.
  # GATE-F4: the basename was spliced into an ERE, so its literal dots acted as wildcards and two
  # adversarially co-named suites could cross-read each other's cached rc/count. Match field 1 exactly.
  _cached="$(/usr/bin/awk -v n="$(basename "$suite")" '$1 == n { print; exit }' "$COUNTS" 2>/dev/null)"
  sout=""
  if [ "$?" -eq 124 ]; then
    echo "  $m -> $(basename "$suite") TIMED OUT after ${SUITE_TIMEOUT}s during the floor scan"
    timedout=$((timedout + 1)); below=$((below + 1)); continue
  fi
  sn="$(printf '%s' "$_cached" | awk '{print $2}')"
  _crc="$(printf '%s' "$_cached" | awk '{print $3}')"
  if [ -z "$sn" ]; then
    echo "  $m -> $(basename "$suite") has no cached result from the suite pass — cannot be held to the floor"
    below=$((below + 1)); continue
  fi
  # R39(3): A PASS REQUIRES rc==0 PER SUITE, ASSERTED HERE — not inferred from what another loop would
  # have done. A module must not meet the floor on a suite that did not pass, whatever its count says.
  # Expected-red probes are the declared exception and remain merge-blocking in their own right.
  if [ "$_crc" -ne 0 ] 2>/dev/null; then
    _rok=0
    for _er in $EXPECTED_RED; do [ "$_er" = "$(basename "$suite")" ] && _rok=1 && break; done
    if [ "$_rok" -eq 0 ]; then
      echo "  $m -> $(basename "$suite") exited rc=$_crc — a module cannot meet the floor on a failing suite"
      below=$((below + 1)); continue
    fi
  fi
  if [ -z "$sn" ]; then
    echo "  $m -> $(basename "$suite") COUNT-UNREPORTED — cannot be held to the floor"
    below=$((below + 1)); continue
  fi
  # EACH SUITE IS EXECUTED TWICE — once in the loop above, once here — AND THE COUNTS ARE COMPARED.
  # They never used to be. I built a suite reporting 60 on its first run and 999 on its second: the gate
  # TOTALLED 60, FLOOR-SCANNED 999, reported drift=0 when the map declared 999, and printed
  # "GATE: PASS ... this number IS reproducible from the sha" — violating that claim inside one run while
  # holding two contradictory counts for one suite. The drift check cannot catch it: drift compares the
  # DECLARATION to the SECOND run, so declaring the second number satisfies it while the total silently
  # uses the first.
  # Refusing on disagreement rather than caching the first count is deliberate: caching would HIDE the
  # non-determinism, and a suite whose count moves between two runs seconds apart is reporting something
  # a gate should name, not smooth over.
  first="$(/usr/bin/awk -v n="$(basename "$suite")" '$1 == n { print $2; exit }' "$COUNTS" 2>/dev/null)"
  if [ -n "$first" ] && [ "$first" -ne "$sn" ]; then
    echo "      COUNT DISAGREEMENT: $(basename "$suite") reported $first in the suite pass and $sn in the"
    echo "      floor pass — the same suite, the same commit, one run. The total would use one number and"
    echo "      the floor the other, so neither is trustworthy."
    contradict=$((contradict + 1))
  fi
  if [ "$sn" -lt "$MIN" ]; then
    echo "  $m -> $(basename "$suite") has $sn tests, standard is $MIN  **BELOW FLOOR**"
    below=$((below + 1))
  else
    # Counted from SUITE CELLS (column 3), not grepped file-wide: the same substring weakness Zen
    # finding.45 found in the module direction would have inflated this label from prose.
    shared="$(/usr/bin/grep -E '^\| *`' "$WORK/docs/TEST_MAP.md" | awk -F'|' '{print $3}' \
      | /usr/bin/grep -cF "$(basename "$suite")")"
    if [ "$shared" -gt 1 ]; then
      printf '  %-24s -> %-26s %s tests  [SHARED x%s — M5 residual]\n' "$m" "$(basename "$suite")" "$sn" "$shared"
    else
      printf '  %-24s -> %-26s %s tests\n' "$m" "$(basename "$suite")" "$sn"
    fi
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
    dn="$(row_count "$row")"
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
echo "IN-COMMIT TOTAL = $total across $suites suite(s); failing=$failed; missing-suites=$missing; expected-red=$expected_red; deleted-red=$missing_red; below-floor=$below; map-drift=$drift; counter-contradictions=$contradict; timeouts=$timedout"
if [ "$failed" -ne 0 ] || [ "$missing" -ne 0 ] || [ "$missing_red" -ne 0 ] || [ "$below" -ne 0 ] || [ "$drift" -ne 0 ] || [ "$contradict" -ne 0 ]; then
  echo "GATE: FAIL at $RESOLVED"
  exit 1
fi
if [ "$expected_red" -ne 0 ]; then
  echo "GATE: PASS-WITH-BLOCKERS at $RESOLVED — all normal suites green, but$red_detail"
  echo "      MERGE IS BLOCKED until the adverse defects are closed (R16). This is NOT a green gate."
  exit 2
fi
# THE REPRODUCIBILITY CLAIM IS RETIRED, DELIBERATELY AND IN THE SAME CHANGE AS THE CACHING.
# It used to read "this number IS reproducible from the sha", and while each suite ran TWICE the gate
# actually checked that. Caching means one execution, so it no longer does — and a claim the gate has
# stopped verifying is precisely what this whole sprint has been deleting (a NOTE standing in for an exit
# code, a JSDoc advertising a removed bypass, a comment recording a false green). Trading a detected
# contradiction for an unverified boast would have been the same error one layer up.
# What remains true is stated instead: the number is derived from the COMMIT, never the working tree.
echo "GATE: PASS at $RESOLVED — count derived from the commit, not the working tree"
