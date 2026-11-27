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

## The web app is the product

Work on `web/`. That is the maintained implementation.

```
web/index.html          page shell
web/app.js              DOM wiring only — no scan logic
web/scanner-core.js     all scan + HTML-rendering logic (no DOM)
web/scanner-worker.js   runs scans off the main thread
web/selftest.js         goldens, invariants, benchmarks
web/neb_sites_data.md   NEB recognition table (source)
web/manifest.webmanifest + web/sw.js + web/icons/   PWA shell
web/tools/              CLI test runner, golden regeneration, builds
```

Keep scan logic out of `app.js`. The split is what lets the worker and the test
harness share one implementation.

`app.js` keeps a synchronous main-thread fallback because Chrome refuses to
construct a Worker on a `file://` origin. **Both paths must keep working** — the
README promises `file://` support.

## The Python desktop app is a deprecated prototype

`legacy/palindrome_scanner.py` (PyQt6) and `legacy/neb_sites.py` are the
original prototype.
They are kept for history and still run, but they are **not maintained and not
authoritative**.

- Do not add features to them.
- Do not port web changes back to them.
- Do not treat a disagreement between them and the web app as a web bug.
- Do not make anything in `web/` depend on them at runtime or in tests.

They were the semantic reference during the web rewrite, and that history is why
the current behaviour is what it is — see "Testing contract" below. That role is
now finished.

If a task genuinely needs the desktop app (reproducing an old result, archaeology
on intended behaviour), say so explicitly rather than quietly reviving it. Note
that its scan is also the original brute-force algorithm, roughly 60x slower than
the web core on a typical protein.

`legacy/neb_sites_data.md` is a byte-identical copy of `web/neb_sites_data.md`,
and that duplication is deliberate: `legacy/neb_sites.py` loads the table from
its own directory, and keeping a frozen copy there is what lets the prototype
run without `web/` existing. **`web/neb_sites_data.md` is the authoritative
one.** Update it and regenerate the embed; do not sync the copy back into
`legacy/`, and do not make either side read the other's file.

## Running things

```sh
# Web app (the NEB table is embedded, so file:// also works)
cd web && python3 -m http.server 8000     # then open http://127.0.0.1:8000/

# Self-test + benchmarks  <-- run this after any change to scanner-core.js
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

### The NEB table is reproduced, not curated

`web/neb_sites_data.md` is derived from NEB's published recognition-site list.
**Do not edit it to tidy the data.** Specifically, do not collapse `-HF®`
variants, do not split or shorten the comma-joined enzyme labels, and do not
drop entries that look redundant. Those groupings are NEB's and they carry
meaning: names on one line share a recognition sequence, and members can still
differ in behaviour — `Nt.`/`Nb.` entries are nicking enzymes that cut a single
strand. Shortening a label loses real information as well as provenance.

Long labels (the worst is `MlyI, PleI, Nt.BstNBI, WarmStart® Nt.BstNBI`) are a
*presentation* problem. Solve them in the renderer — truncate with the full
label available on hover, or wrap — never in the data.

Legitimate reasons to touch the file: NEB publishes a correction or the
extraction from their list was wrong. After either, regenerate the embed:

```sh
cd web && python3 embed_neb.py
```

That script and `web/tools/gen-goldens.py` are plain Python 3 utilities with no
PyQt dependency — they are part of the web toolchain, not the deprecated app.

## The algorithm, and why it looks like it does

For a pattern of length L, `codonWindowSize(L) = (L + 4) // 3` residues are
needed so that 3W nucleotides span every reading frame. The naive approach
enumerates every codon assignment for all W residues (up to 6^7 = 279,936 for
the longest NEB pattern) and tests each against every pattern. That is what the
prototype does and what the web core used to do.

The web core exploits three facts:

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
match. The prototype re-derives a codon tuple per output row
(`find_codon_w_tuple`) purely to split it again — that was pure redundancy, and
the web render path does not do it.

### Two invariants that are easy to break

- **Enumeration order is load-bearing.** Hits are sorted by
  `(start, frame, pattern, enzyme)` with a *stable* sort, so rows that tie on
  that key keep their insertion order. That order must match the lexicographic
  order of the original full codon product: slots ascending, and within a slot,
  overlap strings in first-occurrence order of `AA_TO_CODONS`. Change the
  traversal order and the HTML changes even though the hit *set* is identical.
- **Dedupe is one row per `(start, enzyme)`**, applied after sorting, and must
  remain a subsequence of the raw list. `dedupeRecognitionHits` is still the
  tested primitive; note the *renderer* groups by a different key —
  `(row anchor, label)`, where the anchor is the first matched base — so the
  two are deliberately not the same thing.

Both are checked by the harness.

## Testing contract

**`GOLDEN_CASES` in `web/selftest.js` is the source of truth for scan
semantics.** It is a frozen snapshot: hit counts plus FNV-1a hashes of the three
rendered grid *fragments*, for 14 sequences. Fragments, not whole documents —
the document wrapper inlines RESULT_CSS, so hashing it made every cosmetic
stylesheet edit look like a semantic change. The wrapper is covered separately
by the `export document wraps the grid verbatim` invariant.

Those numbers were originally taken from the PyQt prototype and verified against
it by differential fuzzing (44 sequences, 14,217 hit tuples, exact match
including row order) at commit `2f69b13`. That is where their authority comes
from. The prototype is no longer consulted — the table stands on its own.

The harness has three layers:

1. **Goldens** — the frozen table above. Catches output drift down to the byte.
2. **Invariants** — reference-free properties (hits match their pattern, hits are
   producible from real codons by brute force, ordering, dedupe, input handling).
   These run in the browser too.
3. **Benchmarks** — across length *and* codon degeneracy, which matters more:
   L/R/S are 6-codon residues, M/W are 1-codon. An all-M/W sequence is ~100x
   cheaper than all-L/R/S at the same length.

A golden failure means **either** you broke something **or** you changed
behaviour on purpose. Those are not the same, and the harness cannot tell them
apart — you must decide. To re-baseline after an intentional change:

```sh
python3 web/tools/gen-goldens.py        # recompute from the current JS core
```

Read the diff line by line before pasting it over `GOLDEN_CASES`. Re-baselining
without reading the diff silently discards the only semantic contract this
project has.

While the prototype still runs, `--cross-check` re-runs the original comparison
as a second opinion:

```sh
.venv/bin/python web/tools/gen-goldens.py --cross-check
```

Expect this to stop working eventually; it is a convenience, not a gate.

## Environment notes

- No node. Use `jsc` (path above).
- `.venv/` exists only for the deprecated PyQt app in `legacy/`;
  `legacy/requirements.txt` is just `PyQt6>=6.5.0`. The web toolchain needs
  plain `python3`.
- Driving headless Chrome from here triggers macOS permission prompts for the
  user. Prefer `jsc` for logic, and ask before automating a browser.
- Never `pkill -f "Google Chrome"` — it kills the user's real browser.
- Benchmarks are wall-clock and noisy; `runBenchmarks({repeat: n})` takes the
  minimum across runs.

## Current state

- Web core: fast, worker-backed, covered by the harness.
- Rendering is no longer the bottleneck. The old layout gave every residue its
  own table column, so a 250-residue protein produced 41 MB of HTML that was
  93% `-` padding. The current layout runs the protein down the page with one
  row per residue (or three, one per nucleotide offset) and sites as chips in a
  wrapping cell; the same case is now ~365 KB, and the 2000-residue benchmark
  renders in ~16ms against ~800ms before.
- Results render inline, not into an iframe, because the table is interactive.
  `ScannerCore.RESULT_CSS` is the single source of grid styling — `app.js`
  injects it at startup and the export inlines it, so the in-page view and a
  saved file cannot drift. `styles.css` covers page chrome only.
- Selection is keyed on **raw hit indices**, carried in each chip's `data-h`.
  Chips are a projection that changes with mode and detail level; the hit list
  does not. Anything that needs to survive a view change must key off hit
  indices, not chip or row positions.
- A developer tab exposing the self-test in the UI is sketched but not built;
  `?selftest` and `runSelfTest()` are the starting points.
- `.github/workflows/pages.yml` runs the self-test on every push and PR and
  publishes `web/` to GitHub Pages from `main`. It uploads the directory as-is,
  so every asset path in `web/` must stay relative and nothing may be fetched
  from outside `web/` at runtime. CI runs the harness under node, not `jsc`.
