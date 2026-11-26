DNA site scanner (web)

Open web/index.html in a browser (file:// or http://). The NEB table is bundled in
neb_sites_data_embed.js so no local server is required.

Optional: run a local server for convenience:

  cd web
  python3 -m http.server 8000

Then visit http://127.0.0.1:8000/

After editing neb_sites_data.md, regenerate the embed:

  cd web
  python3 embed_neb.py

Palindrome scan, Recognition site scan (NEB table), dedupe checkbox, Save HTML.
Results appear in a full-width iframe using the same HTML layout as the downloadable
export.

This is the maintained implementation. The PyQt desktop app in the repo root
(palindrome_scanner.py) is a deprecated prototype — see ../AGENTS.md.


Files
-----
  index.html              page shell
  styles.css              page styling
  app.js                  UI only — DOM wiring, worker orchestration, export
  scanner-core.js         all scan + HTML-rendering logic (no DOM)
  scanner-worker.js       runs scans off the main thread
  selftest.js             correctness + benchmark harness
  neb_sites_data.md       NEB recognition table (source)
  neb_sites_data_embed.js generated from the above by embed_neb.py
  tools/                  CLI runner and golden regeneration


Threading
---------
Scans run in scanner-worker.js so the UI stays responsive, with a progress
readout and a Cancel button. Chrome blocks Worker construction on file:// URLs,
so app.js falls back to running the scan synchronously on the main thread when a
worker cannot be created. Both paths call the same scanner-core.js code.


Self-test and benchmarks
------------------------
GOLDEN_CASES in selftest.js is the frozen contract for scanner-core.js behaviour.
Run the harness after any change to the core:

  web/tools/run-selftest.sh            # checks + benchmarks
  web/tools/run-selftest.sh --no-bench # checks only

It uses node if installed, otherwise macOS's bundled JavaScriptCore. Exit status
is non-zero if any check fails.

In the browser, append ?selftest to the URL to run the same harness and render
the report into the results pane:

  http://127.0.0.1:8000/index.html?selftest

The harness checks three things:
  1. golden cases   — hit counts and hashes of the rendered HTML; the frozen
                      behavioural contract
  2. invariants     — properties that must hold for any input (hits match their
                      pattern, hits are producible from real codons, ordering,
                      dedupe behaviour). No reference needed, so these also run
                      in the browser.
  3. benchmarks     — timings across sequence length and codon degeneracy

If you change scan semantics on purpose, regenerate the golden table:

  python3 web/tools/gen-goldens.py

Read the diff before pasting it over GOLDEN_CASES in selftest.js — re-baselining
without reading it discards the only semantic contract this project has.
