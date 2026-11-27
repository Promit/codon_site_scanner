# Codon Site Scanner

Find the DNA features hiding in a protein sequence.

Give it a protein sequence in one-letter amino acid codes. It reports every
6-bp palindrome and every NEB restriction enzyme recognition site that *could*
be created there by synonymous codon choice — without changing a single residue
of the protein.

**Run it now: <https://promit.github.io/codon_site_scanner/>**

No build step, no dependencies, no server. Or clone it and open
`web/index.html` straight off disk.

## Why

The genetic code is redundant: leucine has six codons, arginine six, serine
six. When you reverse-translate a protein for synthesis, you pick one of an
enormous number of DNA sequences that all encode exactly the same product. That
freedom is useful.

This tool enumerates what that freedom buys you at every position:

- **A place to put a cloning handle.** If `EcoRI` is reachable at residue 47
  with a silent change, that's a restriction site you can add for free —
  diagnostic digests, modular assembly, a screening marker.
- **A map of what's reachable.** Sites that show up at many positions are hard
  to avoid; sites that show up nowhere aren't an option for this construct.
- **Palindromes, as a heads-up.** 6-bp reverse-complement palindromes are
  where hairpins and secondary structure tend to start, which matters for
  synthesis and primer design.

## Quick start

The hosted copy at <https://promit.github.io/codon_site_scanner/> is the whole
application — it runs entirely in your browser and nothing you paste leaves the
page. To run it locally instead:

```sh
git clone https://github.com/Promit/codon_site_scanner.git
cd codon_site_scanner
open web/index.html          # macOS; or just double-click the file
```

Or serve it, which is slightly nicer (it enables the background worker):

```sh
cd web && python3 -m http.server 8000
# http://127.0.0.1:8000/
```

Paste a sequence, then hit **Palindrome scan** or **Recognition site scan**.
Try `MKFLVLLFNILCLFPVLAADNH` — a 22-residue signal peptide with 10 reachable
palindromes and 51 distinct enzymes.

## The two scans

**Palindrome scan** walks every run of three consecutive residues, enumerates
the codon combinations for those residues, and reports each distinct 6-bp
reverse-complement palindrome found at any of the three nucleotide offsets
inside the resulting 9 bp. Palindromes that straddle codon boundaries are
included, which is the point — those are the ones you'd miss by eye.

**Recognition site scan** does the same against the NEB alphabetized recognition
site table: **205 distinct patterns covering 266 enzymes**. Patterns are matched
with full IUPAC ambiguity codes, so `CCWGG` matches both `CCAGG` and `CCTGG`.
Cleavage notation (`/`, `(n/m)`) is stripped — this tool is about recognition,
not cut position.

Many distinct codon routes reach the same enzyme at the same position, so the
**detail** control decides how much of that to show: *Names* collapses to one
chip per enzyme, *Bases* adds one base sequence that gets you there, and
*All routes* lists every distinct sequence separately. Where routes are
collapsed, a `×n` badge says how many.

## Reading the output

The protein runs **down** the page, one row per residue. Sites reachable at a
residue appear as chips in that row, with the matched bases split at codon
boundaries (`g|AATT|C`), so you can see which codons you'd need to change.

Two views, via the **rows** control:

- **Compact** — one row per residue. The small digit on a chip is the
  nucleotide offset within the codon.
- **Expanded** — three rows per residue, one per nucleotide position, so a
  site sits on the row where its first base falls and vertical position *is*
  the reading frame.

Hovering a chip highlights the residues or bases the site spans. Clicking one
picks it and dims the others in that row, so you can mark a shortlist; picks
survive switching views, and Escape clears them. The filter box narrows to
matching enzymes without breaking the sequence spine, which is a quick way to
see where one enzyme is reachable along the whole protein.

**Save HTML…** downloads the current view as a standalone static file.

## Important limitations

- **Hits are computed independently.** Each one says "this site is reachable
  here." Two overlapping hits may require conflicting codon assignments, and the
  tool does not check whether a set of hits is simultaneously satisfiable.
- **Codon usage bias is ignored.** A reachable site might require a codon that's
  rare in your expression host. Check that separately.
- **It reports reachability, it does not design a sequence.** There's no output
  DNA — that's your call, with your constraints.

## Offline use

The app makes no network calls, so there are two ways to keep it:

**Install it.** Open the hosted copy in Chrome or Edge and use the install
button in the address bar. It gets its own window and icon and works with no
connection, updating itself when the site does.

**Take the single file.** Every release has a `scanner.html` of about 140 KB
with everything inlined — markup, styles, code and the NEB table. Double-click
it on any machine with a browser: no install, no runtime, no network, and it
will still open in ten years. `scanner.html?selftest` runs the full harness
inside the bundle, so it can prove itself correct on a machine that has
nothing else on it.

One caveat on the single file: Chrome refuses to start a Web Worker from a
`file://` page, so scans there run on the main thread. They still work, but
you lose the progress readout and the Cancel button, and the tab is
unresponsive during a scan. Firefox and Safari get the worker. A 2000-residue
protein scans in about 0.2 s either way, so this only matters for very large
inputs. Build it yourself with:

```sh
python3 web/tools/build-single-file.py      # -> web/dist/scanner.html
```

## Project layout

```
web/                 the application — open index.html
  scanner-core.js    all scan + rendering logic
  scanner-worker.js  runs scans off the main thread
  selftest.js        correctness + benchmark harness
  neb_sites_data.md  NEB recognition site table
  manifest.webmanifest + sw.js   installable, offline-capable PWA
  tools/             test runner, goldens, icon and bundle builds
legacy/              deprecated PyQt prototype, kept for history
AGENTS.md            orientation for contributors and coding agents
```

## Development

Scans run in a Web Worker with progress and cancel, falling back to the main
thread when the page is opened over `file://` (Chrome blocks workers there).

The scanner is covered by a self-test harness — 14 golden cases pinned down to a
hash of the rendered HTML, plus reference-free invariants and benchmarks:

```sh
web/tools/run-selftest.sh              # checks + benchmarks
web/tools/run-selftest.sh --no-bench   # checks only
```

It runs under node, or under the JavaScriptCore shell bundled with macOS if node
isn't installed. In the browser, `index.html?selftest` runs the same harness and
renders the report into the results pane. CI runs it on every push and pull
request, and a push to `main` only reaches Pages if it passes.

Performance: an 800-residue protein scans in about 0.1 s. Cost is driven far
more by codon degeneracy than by length — a sequence of all Leu/Arg/Ser
(6 codons each) is orders of magnitude more work than the same length of
Met/Trp (1 codon each).

### Test sequences

Three fixtures with known results, for checking a build by hand. The 250-mers
are drawn at natural amino-acid frequencies, so they behave like real proteins
rather than best or worst cases.

**Short — a signal peptide.** Quick smoke test.

```
MKFLVLLFNILCLFPVLAADNH
```

**A — 250 residues, site-dense.**

```
RAWHIDASREGDHQHRRKSEKPQFSQQSKILKCTGEAGGKTPMNNAGRRTQVGSLIQQVE
CAETLYLDLKLPRELLSGGTLQQSREAHSYLTLRMFAPLAHGDLCGDNAVESSYPLSPQG
WDLIHALRLIKLTSLSWQLADEGARPLALGPSLLGTNANMASLYDIAADECLIDEPAVEP
LAFAGAVSKEQEHPTTVVQEPYHNHFAAVGAKEPITVNKQFLELRGGFSVPQHHPNSKCI
ELEVRAFLEG
```

**B — 250 residues, slightly sparser.**

```
SAAYISMNKYPEVFDSLAPSACVRTFTMNLRASCKEGGLYELDDLGESDLVTGIHGRLFT
TPHDLILLLSLELPQSYTAEPMDDVNCLIAARESKEFFHLKTILDLNAKVAAWNPLQIKV
DTALMADMAIHIEKAVDEVEYDLNASMSASSPPGFELETPIKLLSYSVKAALLYLVSANN
NIQYDLTTNCMAVIVNSKKQALLGHFELASCEYRDAKPGFVPKELISSVGDSSQTGCKGP
VKAVKLETNC
```

Line breaks are stripped on input, so paste as-is. Expected results:

| | short | A | B |
| --- | --- | --- | --- |
| Residues | 22 | 250 | 250 |
| Recognition **routes** | 221 | 5,070 | 4,049 |
| Chips, compact + Names/Bases | 92 | 1,623 | 1,404 |
| Chips, expanded + Names/Bases | 95 | 1,739 | 1,484 |
| Chips, either + All routes | 221 | 5,070 | 4,049 |
| Distinct enzyme labels | 51 | 183 | 178 |
| Palindrome chips / routes | 10 / 10 | 146 / 148 | 135 / 135 |

The number worth watching is **routes**, in the stat line at the right of the
view bar. It must stay the same across all six combinations of the rows and
detail controls — those regroup one dataset, they do not change what was
found. A moving route count means something is wrong.

Chip counts differ between compact and expanded because compact also merges
hits for the same enzyme at different nucleotide offsets within one codon.

For a machine-checkable version of all this, run the harness — it covers 14
sequences, hashes the rendered grid, and checks the properties that must hold
for any input.

See [AGENTS.md](AGENTS.md) before making changes. It covers the algorithm, two
invariants that are easy to break, and the testing contract.

## Data source

The recognition site table in `web/neb_sites_data.md` is derived from New
England Biolabs' alphabetized list of restriction enzyme recognition sequences.
NEB is not affiliated with this project. Verify any site against NEB's current
catalogue before committing it to a synthesis order.

## License

MIT — see [LICENSE](LICENSE).
