# RUNBOOK — stacked-search-loom v2 (SSL2)

Operational contract for the repo-local front doors. Read this before running anything that is not
`just check`.

This repo is **portable and public**. Every recipe assumes only `just`, `bash`, `node`, and POSIX
`sed`/`grep`/`mktemp`. There is no dependency on any private environment, service, or daemon: the one
service this loom can talk to (a WFE-v2 ledger) is **fail-soft**, and its absence is the normal case.

Verified against `just 1.51.0`, `node v22.23.1`, `bash 5.2`. Node **≥ 20.10** is required for
`just check` (module-syntax detection lets `node --check` parse the v1 Workflow script, which uses
ESM syntax in a `.js` file with no `package.json`).

---

## 1. Authority gates

The single table to read before invoking a front door.

| Front door | Network | Runtime needed | Writes | Runs automatically? |
|---|---|---|---|---|
| `just check` | none | node | nothing | yes — safe in CI |
| `just test` | none | node | temp files only (`mktemp -d`, removed on exit) | yes — safe in CI |
| `just gate` | none | node | temp file only (removed on exit) | yes — safe in CI |
| `just verify-receipt DIR` | none | node | nothing (read-only) | yes — safe in CI |
| `just run-offline` | **none** (fixture replay) | node + v2 runner | a run directory under `runs/` | on request |
| `just stack-demo` | **none** (fixture replay) | node + v2 runner + `lib/stack.mjs` | two run dirs under `runs/` | on request |
| `just run` | **LIVE WEB** | **Claude Code Workflow runtime** + node | a run dir; may POST one ledger row | **NEVER** |

**What never runs automatically:** `just run`. It is the only front door that touches the network,
the only one that spends model budget (the loom spawns agents), and the only one that can POST to a
ledger. It is never invoked by `check`, `test`, `gate`, or CI, and nothing in this repo invokes it
transitively. It prints its authority notice before it does anything.

**Read-only boundary:** `check`, `test`, `gate`, and `verify-receipt` never mutate the working tree
and never open a socket. They are the whole safe set.

**Why `run` needs more than node:** the live loom (`stacked-search-loom.js`) is a *Claude Code
Workflow script* — it is driven by the Workflow tool
(`scriptPath=stacked-search-loom.js`, `args={topic: "..."}`), and it spawns agents. `node(1)` alone
cannot provide them. See §6.

### Exit-code convention

| Code | Meaning |
|---|---|
| `0` | Pass. For `run`/`run-offline` this means the runner reported `outcome: "ok"`. |
| `1` | Real failure — a suite failed, a hash mismatched, a gate shortfall. |
| `2` | Usage or input error (missing argument, no `receipt.json` in the given dir). |
| `3` | **`NOT YET IMPLEMENTED`** — the feature's module is absent. Never a pass. |

Code `3` is deliberate: a front door that reported success for a feature that does not exist yet is
the exact defect this sprint was opened to remove. Absence is reported, never papered over.

---

## 2. `just gate` — the pre-review command

Run this before asking anyone to review. It is the repo's full quality bar in one command, in order:

1. **`check`** — `node --check` every `lib/*.mjs`, `test/*.mjs`, root `*.mjs`, and
   `stacked-search-loom.js`.
2. **`test`** — every `test/*.test.mjs` plus the acceptance harness `test/ac.mjs`, each with its own
   reported test count. Non-zero if **any** suite fails.
3. **The per-module test-count standard** — every module in `lib/` must be covered by a suite
   reporting **≥ 50 tests**.

`gate` fails if any stage fails. It prints a shortfall explicitly, naming the module and its count:

```
ok:   lib/facts.mjs has 122 tests (>= 50)
FAIL: lib/validate.mjs has NO test suite (expected test/validate.test.mjs), standard is 50 tests
FAIL: lib/stack.mjs has 41 tests, standard is 50
```

### The ≥ 50-tests-per-module standard, and why

Fifty is a floor on *evidence*, not a target to hit. A module with a dozen tests has been shown to
work on the path its author had in mind; the boundary, adversarial, and integration cases — where the
defects actually live — are what the remaining tests buy. This sprint exists because v2's predecessor
lost evidence at every hop while every stage still reported success, so the standard here is
deliberately expensive to satisfy and cheap to audit.

Three consequences worth stating, because they are what makes the number mean anything:

- **The module set is derived, never listed.** `gate` enumerates `lib/*.mjs` at run time. Adding a
  module without a suite fails the gate immediately; it cannot be forgotten by omission from a list.
- **Counts come from each suite's own reported output — never from grepping the test source.** A
  source-grep for `test(` or `assert(` is a proxy that inflates the moment someone writes a helper or
  a loop, and this sprint exists to remove proxy metrics. If a suite does not report its own count,
  that is a **FAIL** with the reason *"suite does not report its count"* — not zero, and not a pass.
- **The threshold is visible when lowered.** `SSL2_TEST_MIN` can override 50 for a fork with a
  different bar, but any value below 50 makes `gate` print a `NOTICE` that the gate is weakened. A
  green result under a lowered threshold does not meet this repo's standard.

**Emitting a count your suite controls.** Any of these self-report forms is recognised; the first one
found wins:

```
SSL2-COUNT 137                      <- explicit hook, always wins; use this if in doubt
# tests 137 / # pass 137            <- node:test / TAP summary
1..137                              <- TAP plan line
PASS — all 137 tests passed
FAIL — 2 of 137 tests failed        <- the TOTAL (137) is taken, not the failure count
PASS — 137/137 tests passed
schemas.test.mjs — TESTS=137 ...    <- tests:/TESTS=/total= forms
```

---

## 3. Offline fixture mode — the reproducible path

`just run-offline` is the reproducible runner and the one to use for anything that must be
re-checkable by someone else. It replays recorded fetch responses from `fixtures/` and **opens no
socket**.

The reproducibility claim is falsifiable rather than asserted: because `fact_id` is content-addressed
(`sha256(source_url + "\n" + excerpt)`), an offline rerun must reproduce a **byte-identical**
`evidence_sha256`. If it does not, the run is not reproducible — there is no interpretation in which
a differing hash is acceptable.

Volatile fields (timestamps, ledger status) live in the receipt's **`envelope`**, never in its
**`core`**. The core hash covers only the core, which is what lets an offline rerun stay hash-stable
while still recording when it ran. A receipt that puts a volatile field in the core is rejected at
seal time by `lib/receipt.mjs`, by design.

---

## 4. `outcome` is a closed enum

```
outcome ∈ { ok | partial | refused | degraded }
```

**`ok` means every gate passed.** Not "the run finished", not "no exception was thrown", not "the
ledger accepted the row". Every other result is one of the remaining three, and each is a legitimate,
reportable outcome — `refused` and `degraded` are answers, not errors to be smoothed over.

Two structural guarantees behind that sentence:

- The outcome is **derived, never supplied.** The whole pipeline routes through one helper
  (`finalOutcome(gates)`), so "a refusal that emits `ok`" is impossible by construction rather than
  by review. `lib/receipt.mjs:sealReceipt` **refuses a caller-supplied `outcome`** outright.
- The derivation is **re-checkable at rest.** `verifyReceipt` re-derives the outcome from the stored
  gate counts, so a receipt whose `outcome` was hand-edited *and* re-hashed is still caught.

A dead lane degrades a run to `partial` and is **named** in the receipt. It never silently reduces
coverage.

---

## 5. WFE-v2 ledger POST — `/runs`, and fail-soft

If a WFE-v2 instance is reachable, the run row is POSTed to:

```
POST http://127.0.0.1:8143/runs
```

**Use `/runs`. Do not use `/api/runs` — it returns 404.** This was established by probe, not
inherited from a plan (`docs/DESIGN_V2.md` §0).

The POST is **fail-soft, and that is a portability requirement, not a convenience.** Unreachable or
non-2xx sets `receipt.envelope.ledger = "unreachable:<code>"` and the run continues. A cloned copy of
this repo with no such service is the *expected* deployment, and it must produce complete, verifiable
runs.

Two rules that keep the ledger honest:

- **Never fabricate a ledger row.** An unreachable ledger is recorded as unreachable.
- **A ledger success never upgrades `outcome`.** The ledger *records*; it does not *grade*. This is
  why `verify-receipt` reads the ledger field but never lets it influence the verdict.

---

## 6. loop-engine-v3 is pattern-only

The receipt stamps `lev3: "pattern"`. **`lev3:live` must never be emitted.**

This is not caution, it is a probe result (`docs/DESIGN_V2.md` §0): both loop-engine-v3 binaries
report themselves as scaffolds —`"scaffold (13 layers / 66 modules)"` and `"scaffold (no runtime in
default build)"`. LEv3 therefore has **zero live invokable surface**, so v2 **adopts its semantics and
invokes nothing**: multi-lane DAG with a shared convergence gate, per-lane breaker with bounded
backoff, and 2-of-3 auditor consensus for claim admission.

Labelling that `lev3:live` would be a claim about a runtime that does not exist. If LEv3 later ships
one, only the label and the call site change — the semantics already match.

---

## 7. Front-door contract

What the front doors call. A module that is absent produces `NOT YET IMPLEMENTED` (exit `3`), never a
silent pass.

| Front door | Requires | Contract |
|---|---|---|
| `verify-receipt` | `lib/receipt.mjs` | exports `verifyReceipt` (or `verifyRun` / `checkReceipt`) taking a run dir or a `.json` path, returning `{ok, expected, got, reason}` |
| `verify-receipt` (advisory) | `lib/stack.mjs` | exports `verifyEvidenceLedger(receipt, facts)` |
| `run` | the runner (`bin/ssl2-run.mjs`) | `node bin/ssl2-run.mjs [args]`; exit `0` = a run dir was produced AND its receipt verifies — a non-`ok` outcome (`refused`/`partial`) is an honest result, **not** a CLI failure (see the runner's header contract) |
| `run-offline` | the runner | `node bin/ssl2-run.mjs --offline [args]` (the runner also accepts the positional `offline` form) |
| `stack-demo` | the runner + `lib/stack.mjs` | `node bin/ssl2-run.mjs --offline --out <dir> --mission <text>` then the same with `--from-run <upstream-dir>` |

Override the runner path with `SSL2_RUNNER=<path>`; override the node binary with `SSL2_NODE=<path>`.

**`verify-receipt` gates on the core hash only.** `lib/receipt.mjs` owns the canonical serialization
and is the sole authority for the verdict. The evidence-ledger cross-check from `lib/stack.mjs` is
printed as **`advisory`** and never affects the exit code — that module deliberately declines to
enforce it, because if the writer ever picked a different join separator, enforcement here would
manifest as a false refusal of a perfectly valid run. The front door respects that choice rather
than substituting a guess of its own.

---

## 8. Status of these front doors (as of 2026-07-27, deep-dive window 4)

Stated plainly, because a runbook that implies more coverage than it has is the same defect class as
a gate that reports a pass it did not earn.

**Exercised, both directions:**

- `check` — 0 failures across every JS file in the repo.
- `test` — 23 suites / 1264 tests, per-suite counts parsed from each suite's own output; exits
  non-zero when suites fail (observed live).
- `gate` — stages 1–2 plus the **delegated** stage 3 (an ephemeral worktree snapshot judged by
  `test/gate-from-sha.sh` — see W4-GATE-SEAM in the register): observed PASSing on a green tree and
  FAILing correctly on an untracked, unmapped module (`missing-suites=1`).
- `verify-receipt` — **PASS** on a sealed receipt, **FAIL** on a receipt whose core was tampered with
  after sealing, exit `2` on a dir with no `receipt.json`, exit `3` when the module is absent.
- `run-offline` — outcome `ok` with a verifying receipt; **byte-identical `evidence_sha256` across
  reruns** (the §3 reproducibility falsifier, observed twice); `--fail-control` drives the honest
  `refused` path with a verifying receipt and exit `0` per the runner contract.
- `stack-demo` — both legs `ok` with downstream citing the upstream evidence root (AC-6), and with
  `--refused-upstream` the downstream **refuses to stack** (`E_NOT_STACKABLE`, cap `refused`) — the
  anti-laundering half, observed at the front door.

**Not yet exercised:** `run` (the LIVE loom — needs network egress and the Claude Code Workflow
runtime; never runs from check/test/gate/CI). Its invocation shape is the §7 contract and remains
unverified on a live mission.

---

## 9. Troubleshooting

**`error: recipe 'X' failed with exit code 3`**
Not a bug. Exit `3` is `NOT YET IMPLEMENTED` — the message names the missing module. Either the
module has not landed yet, or your `SSL2_RUNNER` override points somewhere else.

**`just: command not found`**
The recipes are plain `bash`; you can read any of them with `just --dump` and run the body directly.
Nothing in this repo requires `just` to *function* — it is a front door, not a dependency.

**`node --check` fails on `stacked-search-loom.js` with `Unexpected token 'export'`**
Your node is older than 20.10 and lacks module-syntax detection. Upgrade node, or run
`check` against `lib/` and `test/` only. The file is correct ESM; the parser is the limitation.

**A suite shows `TESTS UNREP`, and `gate` fails it with "suite does not report its count"**
The suite ran (see its `rc`) but printed no total in a recognised form. Add `SSL2-COUNT <n>` to its
summary output — see §2. This is intentionally a FAIL rather than a `0` or a pass: an uncounted suite
cannot be held to the ≥ 50 standard either way, so treating it as green would hide the gap.

**`verify-receipt` says `core_hash_mismatch — receipt.core changed after it was sealed`**
The receipt's `core` was edited after sealing. This is working as intended. Note that re-formatting
the JSON file does *not* trigger it (the hash is over the canonical form), so a mismatch means a
*value* changed.

**`verify-receipt` prints `advisory ... MISMATCH` but still exits `0`**
Correct, and see §7. The advisory ledger check is reported, never gated on. The receipt and the
`facts.jsonl` beside it disagree about what evidence the run saw — worth investigating, but it does
not invalidate the core hash.

**`advisory : evidence-ledger cross-check SKIPPED — no facts.jsonl`**
The core hash was still verified; the evidence ledger simply could not be cross-checked. A skip is
never reported as a pass.

**A recipe aborted early and you suspect the shell**
Two rules are load-bearing in every recipe here, and breaking either reintroduces a real class of bug:

- **No `set -e`** in any recipe that runs `grep`/`sed`/`find` or iterates a glob. Those exit `1` on a
  legitimate no-match, and `set -e` would turn "this directory is empty" into a failed run.
- **Gate on `${PIPESTATUS[0]}`, never `$?`,** whenever a command whose status matters is piped.
  `node suite.mjs | tee log` leaves `$?` holding *`tee`'s* status, which is essentially always `0` —
  the classic way a test sweep reports green while suites are failing inside it.

---

## 10. See also

- `docs/DESIGN_V2.md` — the v2 design: evidence chain (§2), receipts (§3), ledger (§4), LEv3 (§5),
  stacking contract (§6), acceptance (§8).
- `README.md` — what a loom is, the spine, and the Workflow-tool invocation for the live loom.
