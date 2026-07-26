# stacked-search-loom v2 (SSL2) — repo-local front doors.
#
# SELF-CONTAINED BY DESIGN. This is a portable public repo: these recipes assume only `just`,
# `bash`, `node`, and POSIX `sed`/`grep`/`mktemp`. No habitat dependency, no root-justfile
# include, no services, no network — except `run`, which says so loudly before it does anything.
#
# Developed/verified against: just 1.51.0, node v22.23.1, bash 5.2.
# Node >= 20.10 is required for `check` (module-syntax detection lets `node --check` parse the
# v1 Workflow script, which uses ESM syntax in a .js file with no package.json).
#
# SHELL DISCIPLINE (binding, learned the hard way):
#   * NEVER `set -e` in a recipe that runs grep/sed/find or iterates a glob — those exit 1 on a
#     legitimate no-match and would abort a valid run.
#   * When a command's status matters and it is piped, gate on ${PIPESTATUS[0]}, NEVER $?.
#   * A recipe whose module is absent prints `NOT YET IMPLEMENTED — <module> pending` and exits
#     non-zero. A front door that reports success for a missing feature is the defect, not the fix.

set positional-arguments := true

node     := env_var_or_default("SSL2_NODE", "node")
# THE RUNNER IS A CLI, NOT A LIBRARY (R24 follow-on). This pointed at lib/run.mjs, which has no `main`
# — so once the file existed the `[ ! -f ]` guard passed, `node lib/run.mjs` exited 0 doing nothing, and
# BOTH run-offline and stack-demo reported SUCCESS having produced no run directory. stack-demo printed
# "both legs completed" with nothing on disk. The presence of a FILE was taken as proof of a CAPABILITY.
runner   := env_var_or_default("SSL2_RUNNER", "bin/ssl2-run.mjs")
# R8.5 (C1-2) HISTORY: SSL2_TEST_MIN once fed a LOCAL floor check in `gate`, clamped raise-only after
# the env was shown to lower the binding standard. That local check false-FAILed green commits (it was
# blind to docs/TEST_MAP.md, the R35 SSOT for what is held), so `gate` now delegates the floor to
# test/gate-from-sha.sh — which closes the env channel entirely: the floor is the TEST_MAP declaration,
# and no environment variable moves it in either direction.
root     := justfile_directory()

# List the front doors.
default:
    @just --justfile "{{ justfile() }}" --list

# Syntax-check every JS file in the repo (node --check). Read-only, offline, no side effects.
check:
    #!/usr/bin/env bash
    # NO `set -e`: the glob below legitimately expands to nothing early in the sprint.
    cd "{{ root }}" || exit 1
    shopt -s nullglob
    files=(lib/*.mjs test/*.mjs *.mjs stacked-search-loom.js)
    if [ "${#files[@]}" -eq 0 ]; then
      echo "NOT YET IMPLEMENTED — lib/*.mjs and test/*.mjs pending (nothing to syntax-check)"
      exit 3
    fi
    printf 'check: %s (%s)\n\n' "$("{{ node }}" --version)" "{{ node }}"
    fails=0
    for f in "${files[@]}"; do
      out=$("{{ node }}" --check "$f" 2>&1)
      rc=$?
      if [ "$rc" -eq 0 ]; then
        printf '  ok    %s\n' "$f"
      else
        printf '  FAIL  %s\n' "$f"
        printf '%s\n' "$out" | sed -e 's/^/          /'
        fails=$((fails + 1))
      fi
    done
    printf '\ncheck: %d file(s), %d failure(s)\n' "${#files[@]}" "$fails"
    [ "$fails" -eq 0 ] || exit 1

# Exits non-zero if ANY suite fails. Read-only, offline.

# Run every suite (test/*.test.mjs + test/ac.mjs) and report each suite's own test count.
test:
    #!/usr/bin/env bash
    # NO `set -e`: a failing suite must be RECORDED and aggregated, never abort the sweep.
    cd "{{ root }}" || exit 1
    shopt -s nullglob

    # Counts are read from each suite's OWN reported output — never by grepping the test source
    # for `test(`/`assert(` occurrences. A source-grep count is a proxy that inflates the moment
    # someone writes a helper or a loop; this sprint exists to remove proxy metrics.
    # Recognised self-report formats, in priority order:
    #   SSL2-COUNT <n>          (explicit hook — always wins)
    #   # tests <n> / # pass <n>  (node:test / TAP summary)
    #   1..<n>                  (TAP plan line)
    #   "... all <n> tests|ACs|assertions|checks|cases ..."
    #   "... <n> of <m> tests failed ..."      (the TOTAL <m> is taken, not the failure count)
    #   "... <n> tests|assertions|checks|cases passed|passing|ok ..."   (also matches "83/84 tests passed")
    #   "tests: <n>" / "TESTS=<n>" / "total=<n>"
    # No match => UNREPORTED. `gate` treats UNREPORTED as a FAIL, never as zero and never as a pass.
    count_from_output() {
      local f="$1" n="" p
      local pats=(
        's/^SSL2-COUNT[[:space:]]+([0-9]+).*/\1/p'
        's/^#[[:space:]]*tests[[:space:]]+([0-9]+).*/\1/p'
        's/^#[[:space:]]*pass[[:space:]]+([0-9]+).*/\1/p'
        's/^1\.\.([0-9]+)[[:space:]]*$/\1/p'
        's/(^|.*[^0-9])[Aa]ll[[:space:]]+([0-9]+)[[:space:]]+(ACs?|tests?|assertions?|checks?|cases?)([^a-zA-Z].*|$)/\2/p'
        's/(^|.*[^0-9])([0-9]+)[[:space:]]+of[[:space:]]+([0-9]+)[[:space:]]+(ACs?|tests?|assertions?|checks?|cases?).*/\3/p'
        's/(^|.*[^0-9])([0-9]+)[[:space:]]+(tests?|ACs?|assertions?|checks?|cases?)(\(s\))?[[:space:]]+(passed|passing|ok|green|PASSED|PASS|OK|GREEN)([^a-zA-Z].*|$)/\2/p'
        's/(^|.*[^a-zA-Z])(tests|TESTS|total|TOTAL|count)[:=][[:space:]]*([0-9]+).*/\3/p'
      )
      for p in "${pats[@]}"; do
        n=$(sed -nE "$p" "$f" | tail -1)
        if [ -n "$n" ]; then printf '%s' "$n"; return 0; fi
      done
      return 1
    }

    ac="test/ac.mjs"
    if [ ! -f "$ac" ]; then
      echo "NOT YET IMPLEMENTED — test/ac.mjs pending"
      exit 3
    fi
    suites=(test/*.test.mjs)
    if [ "${#suites[@]}" -eq 0 ]; then
      echo "WARN: no test/*.test.mjs module suites present yet — running the acceptance harness only."
      echo "      (\`just gate\` FAILS on this: every lib/*.mjs module needs its own suite.)"
      echo
    fi
    suites+=("$ac")

    tmpdir=$(mktemp -d) || exit 1
    trap 'rm -rf "$tmpdir"' EXIT

    fails=0
    total=0
    unreported=0
    printf '%-34s %-6s %-6s %s\n' "SUITE" "STATUS" "TESTS" "rc"
    printf '%s\n' "----------------------------------------------------------------------"
    for s in "${suites[@]}"; do
      log="$tmpdir/$(printf '%s' "$s" | tr '/' '_').log"
      "{{ node }}" "$s" 2>&1 | tee "$log" >/dev/null
      rc=${PIPESTATUS[0]}          # the SUITE's status — not tee's, not $?
      if n=$(count_from_output "$log"); then disp="$n"; total=$((total + n)); else n=""; disp="UNREP"; unreported=$((unreported + 1)); fi
      if [ "$rc" -eq 0 ]; then status="PASS"; else status="FAIL"; fails=$((fails + 1)); fi
      printf '%-34s %-6s %-6s %d\n' "$s" "$status" "$disp" "$rc"
      printf 'SSL2-SUITE\t%s\t%s\t%d\n' "$s" "${n:-NONE}" "$rc"
      if [ "$rc" -ne 0 ]; then
        printf '  --- last 30 lines of %s ---\n' "$s"
        tail -30 "$log" | sed -e 's/^/  | /'
      fi
    done
    printf '%s\n' "----------------------------------------------------------------------"
    printf 'test: %d suite(s) · %d failure(s) · %d without a self-reported count · %d test(s) counted\n' \
      "${#suites[@]}" "$fails" "$unreported" "$total"
    [ "$fails" -eq 0 ] || exit 1

# Order: check -> test -> per-module test-count standard (>= 50). Read-only, offline.
# NEVER invokes `run` (no network, no billed agents, no service writes).

# T19: the local `gate` recipe predated gate-from-sha.sh and duplicated its logic, so the convenience
# front door and the ratified gate could disagree about what "green" means — and the local one gated the
# WORKING TREE, the exact proxy the sha-gate exists to remove. A second gate is a second seam, so this
# delegates instead of reimplementing.
#
# THE BINDING GATE — gates a git-archive extraction of a commit, never the working tree.
gate-sha *ARGS:
    @cd "{{ root }}" && ./test/gate-from-sha.sh {{ ARGS }}

# THE PRE-REVIEW COMMAND — the repo's full quality bar in one command.
gate:
    #!/usr/bin/env bash
    # NO `set -e`: every stage must run and be reported, even after an earlier stage fails.
    cd "{{ root }}" || exit 1
    shopt -s nullglob
    jf="{{ justfile() }}"

    echo "=============================================================="
    echo " SSL2 gate 1/3 — check (node --check)"
    echo "=============================================================="
    just --justfile "$jf" check
    rc_check=$?

    echo
    echo "=============================================================="
    echo " SSL2 gate 2/3 — test (all suites, with self-reported counts)"
    echo "=============================================================="
    tmp=$(mktemp) || exit 1
    trap 'rm -f "$tmp"' EXIT
    just --justfile "$jf" test 2>&1 | tee "$tmp"
    rc_test=${PIPESTATUS[0]}       # the TEST recipe's status — not tee's, not $?

    echo
    echo "=============================================================="
    echo " SSL2 gate 3/3 — the BINDING floor, delegated (T19 made true)"
    echo "=============================================================="
    # This stage used to REIMPLEMENT the per-module floor with a filename heuristic. That heuristic
    # was blind to docs/TEST_MAP.md — the R35 SSOT for what is held to the floor — so it false-FAILed
    # a gate-green commit the moment a module's suite was declared under another name
    # (lib/canonical.mjs -> crosslane.test.mjs; lib/validate.mjs -> schemas.test.mjs, both real rows).
    # T19's comment promised delegation; only `gate-sha` delivered it. Now this stage delegates too:
    # the working tree — INCLUDING untracked files, the S1010921 512-test scar class — is snapshotted
    # into an EPHEMERAL commit via a temporary index (no ref moves, no stash entry, nothing
    # user-visible; the loose object is gc-collectable), and THE binding gate judges that snapshot.
    # One gate, one parser, one floor. Suites therefore run twice (stage 2 = fast worktree feedback
    # table; stage 3 = the binding verdict on the exact snapshot bytes) — the cost of having a single
    # authority instead of a second seam.
    tmpidx=$(mktemp) || exit 1
    snap_rc=1
    if GIT_INDEX_FILE="$tmpidx" git read-tree HEAD \
      && GIT_INDEX_FILE="$tmpidx" git add -A . \
      && tree=$(GIT_INDEX_FILE="$tmpidx" git write-tree) \
      && snap=$(git commit-tree "$tree" -p HEAD -m "gate: ephemeral worktree snapshot"); then
      ./test/gate-from-sha.sh "$snap"
      snap_rc=$?
    else
      echo "FAIL: could not snapshot the working tree into an ephemeral commit"
    fi
    rm -f "$tmpidx"

    echo
    echo "=============================================================="
    printf ' gate summary: check rc=%d · test rc=%d · binding floor (delegated) rc=%d\n' "$rc_check" "$rc_test" "$snap_rc"
    echo "=============================================================="
    if [ "$rc_check" -ne 0 ] || [ "$rc_test" -ne 0 ] || [ "$snap_rc" -ne 0 ]; then
      echo "GATE: FAIL"
      exit 1
    fi
    echo "GATE: PASS"

# Never invoked by check / test / gate / CI. Args pass through, e.g.
#   just run --mission "open-source vector databases with hybrid retrieval"

# THE LIVE LOOM — needs the Claude Code Workflow runtime AND network. Not read-only.
run *ARGS:
    #!/usr/bin/env bash
    cd "{{ root }}" || exit 1
    echo "AUTHORITY GATE — LIVE run"
    echo "  * requires NETWORK egress: the loom fetches remote pages (WebSearch + WebFetch)."
    echo "  * requires the CLAUDE CODE WORKFLOW RUNTIME: the loom spawns agents; node(1) alone"
    echo "    cannot provide them."
    echo "  * NOT read-only: it may POST one ledger row to WFE-v2 :8143/runs (fail-soft) and"
    echo "    writes a run directory under runs/."
    echo "  * NEVER runs automatically — not from check, test, gate, or CI."
    echo
    if [ ! -f "{{ runner }}" ]; then
      echo "NOT YET IMPLEMENTED — {{ runner }} pending"
      echo
      echo "  The v1 loom (stacked-search-loom.js) is a Claude Code *Workflow* script: it is driven"
      echo "  by the Workflow tool (scriptPath=stacked-search-loom.js, args={topic: \"...\"}), not by"
      echo "  node(1). A shell front door for the LIVE loom exists only once the v2 runner lands at"
      echo "  {{ runner }} (override the path with SSL2_RUNNER=<path>)."
      echo "  Until then, use the Workflow tool directly — see RUNBOOK.md § Live run."
      exit 3
    fi
    "{{ node }}" "{{ runner }}" "$@"
    rc=$?
    # The claim here used to be `(0 only when receipt.outcome == "ok")` — FALSE. The runner's
    # documented contract (bin/ssl2-run.mjs header) is: 0 = a run directory was produced AND its
    # receipt verifies; `refused`/`partial` are honest results, not CLI failures. Proven live:
    # `--fail-control` seals outcome `refused` with a verifying receipt and exits 0 by design.
    printf '\nrun: runner exit %d (0 = run dir produced AND receipt verifies; a non-ok outcome is an honest result, not a CLI failure)\n' "$rc"
    exit "$rc"

# The reproducible path: an offline rerun must reproduce a byte-identical
# evidence_sha256 (DESIGN_V2 §3). That equality is the falsifier, not a claim.

# Fixture replay — NO network.
run-offline *ARGS:
    #!/usr/bin/env bash
    cd "{{ root }}" || exit 1
    if [ ! -f "{{ runner }}" ]; then
      echo "NOT YET IMPLEMENTED — {{ runner }} pending"
      echo "  Fixture replay needs the v2 runner (override with SSL2_RUNNER=<path>)."
      exit 3
    fi
    echo "offline: fixture replay — no network. Reproducibility test = identical evidence_sha256."
    "{{ node }}" "{{ runner }}" --offline "$@"
    rc=$?
    printf '\nrun-offline: runner exit %d\n' "$rc"
    exit "$rc"

# DIR resolves relative to the repo root, e.g. `just verify-receipt runs/2026-07-26-foo`.
# Authority = lib/receipt.mjs:verifyReceipt (core_sha256). The evidence-ledger cross-check is
# ADVISORY by the peer module's own deliberate design and is reported, never gated on.

# Recompute and check a run receipt's core hash. Read-only, offline.
verify-receipt DIR:
    #!/usr/bin/env bash
    cd "{{ root }}" || exit 1
    dir="$1"
    if [ -z "$dir" ]; then
      echo "usage: just verify-receipt <run-dir|receipt.json>"
      exit 2
    fi
    if [ ! -f lib/receipt.mjs ]; then
      echo "NOT YET IMPLEMENTED — lib/receipt.mjs pending"
      echo "  That module owns the CANONICAL core-hash serialization; this front door will not"
      echo "  substitute a guess of its own for it (a guessed separator would report a false"
      echo "  MISMATCH on a perfectly good receipt). Front-door contract: lib/receipt.mjs must"
      echo "  export verifyReceipt | verifyRun | checkReceipt taking a run dir or receipt path."
      exit 3
    fi
    "{{ node }}" --input-type=module -e '
      import fs from "node:fs";
      import path from "node:path";
      const target = process.argv[1];
      const isFile = target.endsWith(".json");
      const rp = isFile ? target : path.join(target, "receipt.json");
      const fp = path.join(isFile ? path.dirname(target) : target, "facts.jsonl");
      if (!fs.existsSync(rp)) {
        console.error("FAIL — no receipt.json at " + rp);
        console.error("  A run dir is a valid mission input only with a receipt.json (DESIGN_V2 §6).");
        process.exit(2);
      }
      const mod = await import(path.resolve("lib/receipt.mjs"));
      const names = ["verifyReceipt", "verifyRun", "checkReceipt"];
      const hit = names.find((n) => typeof mod[n] === "function");
      if (!hit) {
        console.error("NOT YET IMPLEMENTED — lib/receipt.mjs exports no verify entry.");
        console.error("  expected one of : " + names.join(", "));
        console.error("  actually exports: " + Object.keys(mod).join(", "));
        process.exit(3);
      }
      let res;
      try { res = await mod[hit](target); }
      catch (err) { console.error("FAIL — " + hit + " threw: " + err.message); process.exit(1); }
      const obj = res !== null && typeof res === "object" ? res : null;
      const ok = obj !== null && typeof obj.ok === "boolean" ? obj.ok : (typeof res === "boolean" ? res : null);
      const claimed = obj !== null ? (obj.expected ?? obj.declared ?? null) : null;
      const got = obj !== null ? (obj.got ?? obj.computed ?? obj.recomputed ?? null) : null;
      const reason = obj !== null && typeof obj.reason === "string" ? obj.reason : "";
      const rec = JSON.parse(fs.readFileSync(rp, "utf8"));
      const core = rec.core !== null && typeof rec.core === "object" ? rec.core : rec;
      const env = rec.envelope !== null && typeof rec.envelope === "object" ? rec.envelope : {};
      // volatile fields (ledger status, timestamps) live in the ENVELOPE by design, so that an
      // offline rerun stays hash-stable — look there too, or a real receipt reads as "(absent)".
      const field = (k) => core[k] ?? env[k] ?? rec[k] ?? "(absent)";
      console.log("verify-receipt " + target);
      console.log("  authority  : lib/receipt.mjs:" + hit);
      console.log("  claimed    : " + (claimed ?? "(none)"));
      console.log("  recomputed : " + (got ?? "(none)"));
      console.log("  reason     : " + (reason || "(none given)"));
      console.log("  outcome    : " + field("outcome") + "   ledger: " + field("ledger") + "   lev3: " + field("lev3"));
      if (!fs.existsSync(fp)) {
        console.log("  advisory   : evidence-ledger cross-check SKIPPED — no facts.jsonl (this is not a pass)");
      } else {
        try {
          const stack = await import(path.resolve("lib/stack.mjs"));
          if (typeof stack.verifyEvidenceLedger !== "function") {
            console.log("  advisory   : evidence-ledger cross-check SKIPPED — lib/stack.mjs exports no verifyEvidenceLedger");
          } else {
            const facts = fs.readFileSync(fp, "utf8").split("\n").filter((l) => l.trim().length > 0).map((l) => JSON.parse(l));
            const ev = stack.verifyEvidenceLedger(rec, facts);
            console.log("  advisory   : evidence ledger over " + facts.length + " fact(s) — " + (ev.ok ? "MATCH" : "MISMATCH") + ": " + ev.reason);
            console.log("               declared=" + (ev.declared ?? "(none)") + " computed=" + ev.computed);
            console.log("               (advisory by lib/stack.mjs design — it never gates this exit code)");
          }
        } catch (err) {
          console.log("  advisory   : evidence-ledger cross-check SKIPPED — " + err.message);
        }
      }
      if (ok === true) { console.log("PASS — core hash verified"); process.exit(0); }
      if (ok === null) { console.error("FAIL — " + hit + " returned no verdict (neither an ok flag nor a boolean)"); process.exit(1); }
      console.error("FAIL — core hash NOT verified");
      process.exit(1);
    ' "$dir"

# Upstream research run -> downstream brief run seeded via --from-run. NO network.
# Upstream `refused` must make the downstream refuse to start (fail-closed composition).

# The fixture-mode stacked pair (DESIGN_V2 §6).
stack-demo:
    #!/usr/bin/env bash
    cd "{{ root }}" || exit 1
    missing=()
    [ -f "{{ runner }}" ]   || missing+=("{{ runner }}")
    [ -f lib/stack.mjs ]    || missing+=("lib/stack.mjs")
    if [ "${#missing[@]}" -gt 0 ]; then
      echo "NOT YET IMPLEMENTED — ${missing[*]} pending"
      echo "  The stacked pair needs the v2 runner plus the composition module. Front-door contract:"
      echo "    node {{ runner }} --offline --out <dir> --mission <text>"
      echo "    node {{ runner }} --offline --out <dir> --from-run <upstream-dir> --mission <text>"
      exit 3
    fi
    up="runs/stack-demo-upstream"
    down="runs/stack-demo-downstream"
    echo "stack-demo: fixture mode, no network."
    echo "--- leg 1/2: upstream research run -> $up"
    "{{ node }}" "{{ runner }}" --offline --out "$up" --mission "stack-demo upstream: research leg"
    rc=$?
    if [ "$rc" -ne 0 ]; then
      echo "FAIL — upstream leg exited $rc; the downstream leg is NOT run (fail-closed composition)"
      exit 1
    fi
    echo "--- leg 2/2: downstream brief run seeded from $up -> $down"
    "{{ node }}" "{{ runner }}" --offline --out "$down" --from-run "$up" --mission "stack-demo downstream: brief leg"
    rc=$?
    if [ "$rc" -ne 0 ]; then
      echo "FAIL — downstream leg exited $rc"
      exit 1
    fi
    echo
    echo "stack-demo: both legs completed. Verify each receipt:"
    echo "  just verify-receipt $up"
    echo "  just verify-receipt $down"
