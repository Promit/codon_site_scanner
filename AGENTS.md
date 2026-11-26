# AGENTS.md

Orientation for coding agents working in this repo. Read this before opening
source files; it covers the parts that are not obvious from the code.

## What this is

A scanner that takes a **protein** sequence (one-letter amino acid codes) and
reports DNA features that *could* be introduced by synonymous codon choice,
without changing the protein:

- **Palindrome scan** — 6-bp reverse-complement palindromes reachable within any
  3-residue window.
- **Recognition site scan** — NEB restriction enzyme recognition sites reachable
  within a window, matched with IUPAC ambiguity codes.

Nothing here designs or emits a final DNA sequence. It answers "which sites are
*reachable* here", one hit per (position, frame, matched bases, pattern).

## Two implementations

| | Desktop | Web |
|---|---|---|
| Entry | `palindrome_scanner.py` (PyQt6) | `web/index.html` |
| Scan logic | `neb_sites.py` + `palindrome_scanner.py` | `web/scanner-core.js` |
| NEB table | `neb_sites_data.md` | `web/neb_sites_data.md` → `neb_sites_data_embed.js` |

**The Python code is the semantic reference.** The web app must produce the same
hits, in the same order, for the same input. When the two disagree, Python is
right unless you have a specific reason to say otherwise.

They are *not* performance-equivalent: the web core was rewritten (commit
`2f69b13`) and is roughly 60x faster on a typical protein. The Python version
still uses the original brute-force algorithm. If you need the desktop app to be
fast, port the approach described below — don't assume it is already there.

## Running things

```sh
# Desktop app
.venv/bin/python palindrome_scanner.py

# Web app (the NEB table is embedded, so file:// also works)
cd web && python3 -m http.server 8000     # then open http://127.0.0.1:8000/

# Self-test + benchmarks for the web core  <-- run this after any core change
web/tools/run-selftest.sh
web/tools/run-selftest.sh --no-bench
```

`web/tools/run-selftest.sh` uses node if present and otherwise falls back to the
JavaScriptCore shell that ships with macOS:

```
/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc
```

**There is no node on this machine.** That `jsc` binary is how you run or test
any JavaScript here from the command line. It has `print()` and `read()` but no
`require`, no `process`, and no DOM, so concatenate files rather than importing
them (the runner script shows the pattern).

In the browser, `index.html?selftest` runs the same harness and renders the
report into the results pane. That hook exists so the harness can later be
surfaced in a developer tab; `runSelfTest()` in `web/app.js` is the seed.

After editing `web/neb_sites_data.md`, regenerate the embed:

```sh
cd web && python3 embed_neb.py
```

## How the web code is laid out

- `scanner-core.js` — all scan and HTML-rendering logic. **No DOM access.**
  Loaded by the page, the worker, and the test harness. Call `init(markdown)`
  once before scanning.
- `scanner-worker.js` — runs scans off the main thread. Posts `ready`,
  `progress`, `result`, `error`. Cancellation terminates the worker; there is no
  cancel message.
- `app.js` — DOM wiring only. Chrome refuses to construct a Worker on a
  `file://` origin, so `app.js` keeps a synchronous main-thread fallback. **Both
  paths must keep working** — the README promises `file://` support.
- `selftest.js` — goldens, invariants, benchmarks. Also runs in the browser.

Keep scan logic out of `app.js`. The split is what lets the worker and the
harness share one implementation.

## The algorithm, and why it looks like it does

For a pattern of length L, `codonWindowSize(L) = (L + 4) // 3` residues are
needed so that 3W nucleotides span every reading frame. The naive approach
enumerates every codon assignment for all W residues (up to 6^7 = 279,936 for
the longest NEB pattern) and tests each against every pattern. That is what
Python still does and what the web core used to do.

The web core now exploits three facts:

1. **A pattern at frame f only covers a contiguous subrange of codon slots.**
   Slots outside it are unconstrained *and do not affect the output*, so they are
   never enumerated. Within a boundary slot only the overlapping bases matter, so
   codons sharing an overlap substring are collapsed (`codonOverlaps`).
2. **Partial prefixes can be pruned against the live pattern set.** Descending
   slot by slot, patterns that can no longer match are dropped from the branch
   and a branch with no live patterns is abandoned. This shares pruning across
   all patterns of a length in one traversal — a trie walk without a trie.
3. **Window results depend only on the residue substring, not its position**, so
   they are memoised per scan. This is what makes low-complexity regions cheap;
   it buys little on diverse sequences.

Also: **the rendered base segments are just the matched substring partitioned at
codon boundaries.** They never depend on which codon assignment produced the
match. The original code re-derived a codon tuple per output row
(`find_codon_w_tuple`) purely to split it again — pure redundancy. The JS render
path no longer does this; Python still does.

### Two invariants that are easy to break

- **Enumeration order is load-bearing.** Hits are sorted by
  `(start, frame, pattern, enzyme)` with a *stable* sort, so rows that tie on
  that key keep their insertion order. That order must match the lexicographic
  order of the original full codon product: slots ascending, and within a slot,
  overlap strings in first-occurrence order of `AA_TO_CODONS`. Change the
  traversal order and the HTML changes even though the hit *set* is identical.
- **Dedupe is one row per `(start, enzyme)`**, applied after sorting, and must
  remain a subsequence of the raw list.

Both are checked by the harness.

## Testing contract

`web/selftest.js` has three layers:

1. **Goldens** — hit counts from the Python reference, plus FNV-1a hashes of the
   three rendered HTML documents. These catch output drift down to the byte.
2. **Invariants** — reference-free properties (hits match their pattern, hits are
   producible from real codons by brute force, ordering, dedupe, input handling).
   These run in the browser too.
3. **Benchmarks** — across length *and* codon degeneracy, which matters more:
   L/R/S are 6-codon residues, M/W are 1-codon. An all-M/W sequence is ~100x
   cheaper than all-L/R/S at the same length.

If you intentionally change scan semantics, regenerate the goldens:

```sh
.venv/bin/python web/tools/gen-goldens.py   # paste output over GOLDEN_CASES
```

For a deeper check, do a differential fuzz: generate random sequences, dump full
hit tuples from `neb_sites.scan_recognition_sites`, and compare against the JS
core element by element. That is how the rewrite was validated (44 sequences,
14,217 rows, exact match including order).

## Environment notes

- No node. Use `jsc` (path above).
- The venv is at `.venv/`; `requirements.txt` is just `PyQt6>=6.5.0`.
- Driving headless Chrome from here triggers macOS permission prompts for the
  user. Prefer `jsc` for logic, and ask before automating a browser.
- Never `pkill -f "Google Chrome"` — it kills the user's real browser.
- Benchmarks are wall-clock and noisy; `runBenchmarks({repeat: n})` takes the
  minimum across runs.

## Current state

- Web core: fast, worker-backed, verified against Python.
- Python core: correct, unoptimised, still re-derives codon tuples when
  rendering.
- Rendering is now the dominant cost for very large result sets (a 2000-residue
  protein yields ~40k rows and ~0.8s of HTML string building). If that becomes a
  problem, the fix is incremental or virtualised rendering, not more scan work.
