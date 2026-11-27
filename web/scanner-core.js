/**
 * Scanner core — pure scan + HTML-rendering logic, no DOM access.
 *
 * Loaded by three consumers:
 *   - index.html (synchronous fallback path, and HTML rendering)
 *   - scanner-worker.js (off-main-thread scanning)
 *   - selftest.js (correctness + benchmark harness)
 *
 * This is the maintained scan implementation. GOLDEN_CASES in selftest.js is
 * the frozen contract for its behaviour, locking both hit counts and a hash of
 * the rendered HTML; run tools/run-selftest.sh after any change in here.
 *
 * (The PyQt app in ../legacy/ is a deprecated prototype. It was
 * the reference during this rewrite, which is why the goldens say what they
 * say, but it is no longer authoritative — see AGENTS.md.)
 */
(function (root) {
  "use strict";

  const GENETIC_CODE = {
    TTT: "F", TTC: "F", TTA: "L", TTG: "L",
    TCT: "S", TCC: "S", TCA: "S", TCG: "S",
    TAT: "Y", TAC: "Y", TAA: "*", TAG: "*",
    TGT: "C", TGC: "C", TGA: "*", TGG: "W",
    CTT: "L", CTC: "L", CTA: "L", CTG: "L",
    CCT: "P", CCC: "P", CCA: "P", CCG: "P",
    CAT: "H", CAC: "H", CAA: "Q", CAG: "Q",
    CGT: "R", CGC: "R", CGA: "R", CGG: "R",
    ATT: "I", ATC: "I", ATA: "I", ATG: "M",
    ACT: "T", ACC: "T", ACA: "T", ACG: "T",
    AAT: "N", AAC: "N", AAA: "K", AAG: "K",
    AGT: "S", AGC: "S", AGA: "R", AGG: "R",
    GTT: "V", GTC: "V", GTA: "V", GTG: "V",
    GCT: "A", GCC: "A", GCA: "A", GCG: "A",
    GAT: "D", GAC: "D", GAA: "E", GAG: "E",
    GGT: "G", GGC: "G", GGA: "G", GGG: "G",
  };

  const MAX_PATTERN_LEN = 18;

  const IUPAC_SETS = {
    A: "A", C: "C", G: "G", T: "T",
    R: "AG", Y: "CT", W: "AT", S: "GC",
    M: "AC", K: "GT", B: "CGT", D: "AGT", H: "ACT", V: "ACG", N: "ACGT",
  };

  /** @type {Record<string, string[]>} */
  let AA_TO_CODONS = {};
  /** @type {Set<string>} */
  let VALID_AA = new Set();
  /** @type {Array<[string, string[]]>} */
  let nebEntriesList = [];

  function buildAaToCodons() {
    /** @type {Record<string, string[]>} */
    const out = {};
    for (const [codon, aa] of Object.entries(GENETIC_CODE)) {
      if (aa === "*") continue;
      if (!out[aa]) out[aa] = [];
      out[aa].push(codon);
    }
    return out;
  }

  function reverseComplement(seq) {
    const comp = { A: "T", T: "A", G: "C", C: "G" };
    return seq
      .toUpperCase()
      .split("")
      .map((b) => comp[b] || b)
      .reverse()
      .join("");
  }

  function isSixBasePalindrome(bases) {
    if (bases.length !== 6) return false;
    const u = bases.toUpperCase();
    return u === reverseComplement(u);
  }

  function normalizeSequence(raw) {
    return raw
      .toUpperCase()
      .split("")
      .filter((c) => !/\s/.test(c))
      .join("");
  }

  function sixAaContext(seq, tripletStart) {
    const lo = Math.max(0, tripletStart - 2);
    return seq.slice(lo, lo + 6);
  }

  function product(arrays) {
    if (arrays.length === 0) return [[]];
    const [first, ...rest] = arrays;
    const restProd = product(rest);
    const out = [];
    for (const x of first) {
      for (const row of restProd) {
        out.push([x, ...row]);
      }
    }
    return out;
  }

  // ---------------------------------------------------------------------
  // Palindrome scan
  // ---------------------------------------------------------------------

  /**
   * Palindrome hits for one 3-residue window, relative to that window.
   * At most 6^3 = 216 codon combinations, so brute force is fine here.
   * @returns {Array<[number, string]>} [frame, six]
   */
  function scanWindowPalindromes(triplet) {
    const out = [];
    const lists = [
      AA_TO_CODONS[triplet[0]],
      AA_TO_CODONS[triplet[1]],
      AA_TO_CODONS[triplet[2]],
    ];
    const seen = new Set();
    for (const choice of product(lists)) {
      const nine = choice[0] + choice[1] + choice[2];
      for (let frame = 0; frame < 3; frame++) {
        const six = nine.slice(frame, frame + 6);
        if (six.length !== 6) continue;
        if (!isSixBasePalindrome(six)) continue;
        const key = `${frame}|${six}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push([frame, six]);
      }
    }
    return out;
  }

  /**
   * @returns {Array<[number, number, string, string]>}
   *   [tripletStart, frame, six, aaContext]
   */
  function scanPalindromes(seq) {
    const results = [];
    const n = seq.length;
    if (n < 3) return results;
    const cache = new Map();
    for (let i = 0; i < n - 2; i++) {
      const triplet = seq.slice(i, i + 3);
      if (
        !VALID_AA.has(triplet[0]) ||
        !VALID_AA.has(triplet[1]) ||
        !VALID_AA.has(triplet[2])
      ) {
        continue;
      }
      let winHits = cache.get(triplet);
      if (winHits === undefined) {
        winHits = scanWindowPalindromes(triplet);
        cache.set(triplet, winHits);
      }
      const ctx = sixAaContext(seq, i);
      for (const [frame, six] of winHits) {
        results.push([i, frame, six, ctx]);
      }
    }
    return results;
  }

  // ---------------------------------------------------------------------
  // NEB table
  // ---------------------------------------------------------------------

  function cleanRecognition(raw) {
    let s = raw.trim();
    while (s.includes("(")) {
      s = s.replace(/\([^)]*\)/g, "");
    }
    s = s.replace(/\//g, "").replace(/´/g, "").replace(/'/g, "");
    s = s.replace(/\s+/g, "").toUpperCase();
    const allowed = new Set(Object.keys(IUPAC_SETS));
    if (!s) return null;
    for (const ch of s) {
      if (!allowed.has(ch)) return null;
    }
    if (s.length > MAX_PATTERN_LEN) return null;
    if (s.length < 4) return null;
    return s;
  }

  function parseEnzymeNames(cell) {
    const re = /\[([^\]]+)\]/g;
    const out = [];
    const seen = new Set();
    let m;
    while ((m = re.exec(cell)) !== null) {
      const n = m[1].trim();
      if (n && !seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
    }
    return out;
  }

  function loadNebTable(text) {
    /** @type {Record<string, string[]>} */
    const merged = {};
    for (const line of text.split("\n")) {
      const t = line.trim();
      if (!t.startsWith("|")) continue;
      const parts = t.split("|").map((p) => p.trim());
      if (parts.length < 3) continue;
      const recCell = parts[1];
      const enzCell = parts[2];
      const low = recCell.toLowerCase();
      if (low === "recognition sequence" || low === "---") continue;
      const pat = cleanRecognition(recCell);
      if (!pat) continue;
      let enzymes = parseEnzymeNames(enzCell);
      if (enzymes.length === 0) enzymes = [enzCell.trim() || "?"];
      if (!merged[pat]) merged[pat] = [];
      for (const e of enzymes) {
        if (!merged[pat].includes(e)) merged[pat].push(e);
      }
    }
    return Object.keys(merged)
      .sort((a, b) => a.length - b.length)
      .map((p) => /** @type {[string, string[]]} */ ([p, merged[p]]));
  }

  function iupacMatch(pattern, dna) {
    if (pattern.length !== dna.length) return false;
    const pu = pattern.toUpperCase();
    const du = dna.toUpperCase();
    for (let i = 0; i < pu.length; i++) {
      const allowed = IUPAC_SETS[pu[i]] || pu[i];
      if (!allowed.includes(du[i])) return false;
    }
    return true;
  }

  function codonWindowSize(patternLen) {
    return Math.max(1, Math.floor((patternLen + 4) / 3));
  }

  // ---------------------------------------------------------------------
  // Recognition-site scan
  // ---------------------------------------------------------------------
  //
  // The naive approach enumerates every codon assignment for all W residues
  // in a window (up to 6^7 = 279,936) and tests each against every pattern.
  // Two observations collapse that:
  //
  //   1. A pattern of length L at frame f only covers DNA positions
  //      f .. f+L-1, i.e. a contiguous subrange of codon slots. Slots outside
  //      it are unconstrained AND do not affect the output, so they are never
  //      enumerated. Within a boundary slot only the overlapping bases matter,
  //      so codons with the same overlapping substring are collapsed.
  //
  //   2. Descending slot by slot, a partial DNA prefix can be checked against
  //      the live pattern set immediately. Patterns that cannot match are
  //      dropped from the branch, and a branch with no live patterns is
  //      abandoned. This shares pruning across all patterns of a given length
  //      in a single traversal (equivalent to walking a trie of the patterns
  //      without materialising one).
  //
  // Enumeration order is load-bearing: slots ascending, and within a slot the
  // overlap strings in first-occurrence order of AA_TO_CODONS. That reproduces
  // the lexicographic order of the original full product, which fixes the
  // relative order of hits that tie on (frame, pattern, enzyme) after the
  // final stable sort. selftest.js pins this via HTML hashes.

  /**
   * Distinct overlap substrings codon[lo..hi) can take for `aa`, in
   * first-occurrence order. Cached: at most 20 residues x a few (lo,hi) pairs.
   * @type {Map<string, string[]>}
   */
  const overlapCache = new Map();

  function codonOverlaps(aa, lo, hi) {
    const key = aa + lo + hi;
    let got = overlapCache.get(key);
    if (got === undefined) {
      const seen = new Set();
      got = [];
      for (const codon of AA_TO_CODONS[aa]) {
        const piece = codon.slice(lo, hi);
        if (seen.has(piece)) continue;
        seen.add(piece);
        got.push(piece);
      }
      overlapCache.set(key, got);
    }
    return got;
  }

  /** Patterns in `live` still consistent with `prefix` from `from` onward. */
  function filterLive(live, prefix, from) {
    const out = [];
    for (let i = 0; i < live.length; i++) {
      const pattern = live[i][0];
      let ok = true;
      for (let p = from; p < prefix.length; p++) {
        const allowed = IUPAC_SETS[pattern[p]];
        if (allowed.indexOf(prefix[p]) < 0) {
          ok = false;
          break;
        }
      }
      if (ok) out.push(live[i]);
    }
    return out;
  }

  /**
   * Recognition hits for one W-residue window, relative to that window.
   * @param {string} chunk W residues
   * @param {Array<[string, string]>} patterns [pattern, enzymeLabel], all length L
   * @returns {Array<[number, string, string, string]>}
   *   [frame, bases, pattern, enzymeLabel]
   */
  function scanWindowRecognition(chunk, patterns, L, W) {
    const out = [];
    const maxF = 3 * W - L;
    if (maxF < 0) return out;

    for (let f = 0; f <= maxF; f++) {
      const firstSlot = Math.floor(f / 3);
      const lastSlot = Math.floor((f + L - 1) / 3);

      const walk = (slot, prefix, live) => {
        if (slot > lastSlot) {
          // prefix is the full L-base match; every live pattern matches it.
          for (let i = 0; i < live.length; i++) {
            out.push([f, prefix, live[i][0], live[i][1]]);
          }
          return;
        }
        const lo = Math.max(0, f - 3 * slot);
        const hi = Math.min(3, f + L - 3 * slot);
        const pieces = codonOverlaps(chunk[slot], lo, hi);
        const from = prefix.length;
        for (let i = 0; i < pieces.length; i++) {
          const next = prefix + pieces[i];
          const nextLive = filterLive(live, next, from);
          if (nextLive.length === 0) continue;
          walk(slot + 1, next, nextLive);
        }
      };

      walk(firstSlot, "", patterns);
    }
    return out;
  }

  /**
   * @param {string} seq
   * @param {(done: number, total: number) => void} [onProgress]
   * @returns {Array<[number, number, string, string, string, string]>}
   *   [aaStart, frame, bases, pattern, enzymeLabel, aaContext]
   */
  function scanRecognitionSites(seq, onProgress) {
    const results = [];
    const n = seq.length;
    if (n < 2) return results;

    /** @type {Record<number, Array<[string, string]>>} */
    const byLen = {};
    for (const [pattern, enzymes] of nebEntriesList) {
      const L = pattern.length;
      if (!byLen[L]) byLen[L] = [];
      byLen[L].push([pattern, enzymes.join(", ")]);
    }
    const lengths = Object.keys(byLen)
      .map(Number)
      .sort((a, b) => a - b);

    let total = 0;
    for (const L of lengths) {
      const W = codonWindowSize(L);
      if (W <= n) total += n - W + 1;
    }

    // Window results depend only on the residue substring, not its position,
    // so repeats and low-complexity regions collapse to one traversal.
    const cache = new Map();
    let step = 0;

    for (const L of lengths) {
      const patterns = byLen[L];
      const W = codonWindowSize(L);
      if (W > n) continue;
      for (let i = 0; i + W <= n; i++) {
        step++;
        if (onProgress && (step & 0xff) === 0) onProgress(step, total);
        const chunk = seq.slice(i, i + W);
        let bad = false;
        for (let k = 0; k < W; k++) {
          if (!VALID_AA.has(chunk[k])) {
            bad = true;
            break;
          }
        }
        if (bad) continue;
        const key = `${L}|${chunk}`;
        let winHits = cache.get(key);
        if (winHits === undefined) {
          winHits = scanWindowRecognition(chunk, patterns, L, W);
          cache.set(key, winHits);
        }
        if (winHits.length === 0) continue;
        const ctx = sixAaContext(seq, i);
        for (let h = 0; h < winHits.length; h++) {
          const w = winHits[h];
          results.push([i, w[0], w[1], w[2], w[3], ctx]);
        }
      }
    }
    if (onProgress) onProgress(total, total);

    return results.sort(
      (a, b) =>
        a[0] - b[0] ||
        a[1] - b[1] ||
        a[3].localeCompare(b[3]) ||
        a[4].localeCompare(b[4])
    );
  }

  function dedupeRecognitionHits(hits) {
    const seen = new Set();
    const out = [];
    for (const row of hits) {
      const [aaIdx, , , , enzyme] = row;
      const key = `${aaIdx}|${enzyme}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(row);
    }
    return out;
  }

  // ---------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------
  //
  // The displayed base segments are just the matched substring partitioned at
  // codon boundaries. They do not depend on which codon assignment produced
  // the match, so no witness needs to be recovered or carried.
  //
  // Layout: the protein runs DOWN the page, one row per residue ("compact")
  // or three rows per residue, one per nucleotide offset ("expanded"). Hits
  // are anchored at the row holding their FIRST MATCHED BASE, so in expanded
  // mode vertical position encodes the reading frame. Sites at a row are
  // chips in a single wrapping cell, which is what keeps the width fixed —
  // the older layout gave every residue its own column and was ~93% padding.

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  /** Matched bases with "|" inserted at codon boundaries. */
  function markedBases(bases, frame) {
    const parts = [];
    let cur = "";
    let prev = Math.floor(frame / 3);
    for (let k = 0; k < bases.length; k++) {
      const slot = Math.floor((frame + k) / 3);
      if (slot !== prev) {
        parts.push(cur);
        cur = "";
        prev = slot;
      }
      cur += bases[k];
    }
    parts.push(cur);
    return parts.join("|");
  }

  /**
   * Normalise either hit shape to {nt, label, bases}.
   *   recognition: [aaStart, frame, bases, pattern, enzyme, ctx]
   *   palindrome:  [tripletStart, frame, six, ctx]
   * `nt` is the absolute nucleotide index of the first matched base, which is
   * the view-independent identity a row anchor and a selection are keyed on.
   */
  function normalizeHit(row, kind) {
    const start = row[0];
    const frame = row[1];
    const bases = row[2];
    return {
      nt: 3 * start + frame,
      frame: frame,
      bases: bases,
      label: kind === "palindrome" ? bases : row[4],
    };
  }

  const DETAIL_NAMES = 0;
  const DETAIL_BASES = 1;
  const DETAIL_ROUTES = 2;

  function normalizeOpts(opts) {
    const o = opts || {};
    const detail = o.detail === undefined ? DETAIL_BASES : o.detail | 0;
    return {
      mode: o.mode === "expanded" ? "expanded" : "compact",
      detail: detail < 0 ? 0 : detail > 2 ? 2 : detail,
      // Display-only; never affects grouping or the grid fragment.
      theme: o.theme === "light" || o.theme === "dark" ? o.theme : "auto",
    };
  }

  /**
   * Bucket hits into display rows.
   *
   * Returns { rows, perCodon, chips, routes }. Each chip carries `h`, the
   * indices of the raw hits it stands for — chips are a projection that
   * changes with the view, raw hit indices do not, so selection keyed on `h`
   * survives every change of mode or detail level.
   */
  function groupHits(seq, hits, kind, opts) {
    const o = normalizeOpts(opts);
    const perCodon = o.mode === "expanded";
    const nRows = perCodon ? seq.length * 3 : seq.length;
    const rows = new Array(nRows);
    for (let i = 0; i < nRows; i++) rows[i] = [];
    const index = new Map();
    let chips = 0;
    let routes = 0;

    for (let hi = 0; hi < hits.length; hi++) {
      const h = normalizeHit(hits[hi], kind);
      const key = perCodon ? h.nt : Math.floor(h.nt / 3);
      if (key < 0 || key >= nRows) continue;
      routes++;

      const span = perCodon
        ? h.bases.length
        : Math.floor((h.nt + h.bases.length - 1) / 3) - Math.floor(h.nt / 3) + 1;

      if (o.detail === DETAIL_ROUTES) {
        rows[key].push({
          label: h.label,
          bases: markedBases(h.bases, h.frame),
          fbMask: 1 << h.nt % 3,
          span: span,
          n: 1,
          h: [hi],
        });
        chips++;
        continue;
      }

      const k = key + "\u0000" + h.label;
      const prev = index.get(k);
      if (prev) {
        prev.n++;
        prev.h.push(hi);
        // In compact mode one chip can collapse hits at different nucleotide
        // offsets, so the offset is a SET, not the first one seen.
        prev.fbMask |= 1 << h.nt % 3;
        if (span > prev.span) prev.span = span;
        continue;
      }
      const chip = {
        label: h.label,
        bases: markedBases(h.bases, h.frame),
        fbMask: 1 << h.nt % 3,
        span: span,
        n: 1,
        h: [hi],
      };
      index.set(k, chip);
      rows[key].push(chip);
      chips++;
    }
    return { rows: rows, perCodon: perCodon, chips: chips, routes: routes, detail: o.detail };
  }

  const BAR_MAX_PX = 38;

  /** 3-bit offset mask -> "1", "1,3", "1,2,3". */
  function offsetLabel(mask) {
    const parts = [];
    for (let i = 0; i < 3; i++) if (mask & (1 << i)) parts.push(i + 1);
    return parts.join(",");
  }

  /**
   * The results grid as an HTML fragment. No DOM, no event wiring — app.js
   * drops this into the page and attaches behaviour, and the export wraps the
   * same string in a standalone document.
   */
  function buildResultGrid(seq, hits, kind, opts) {
    const g = groupHits(seq, hits, kind, opts);
    const rows = g.rows;
    const perCodon = g.perCodon;
    let widest = 1;
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].length > widest) widest = rows[i].length;
    }

    const out = [
      '<div class="scan-grid ' + (perCodon ? "expanded" : "compact") + '">',
      '<div class="hd">#</div><div class="hd">aa</div>' +
        '<div class="hd">n</div><div class="hd">reachable sites</div>',
    ];

    for (let k = 0; k < rows.length; k++) {
      const res = perCodon ? Math.floor(k / 3) : k;
      const f = perCodon ? k % 3 : -1;
      const hs = rows[k];
      const cls =
        "cell" + (res % 2 ? " odd" : "") + (!perCodon || f === 2 ? " edge" : "");
      const barW = hs.length
        ? Math.max(2, Math.round((BAR_MAX_PX * hs.length) / widest))
        : 0;

      out.push(
        '<div class="' + cls + ' pos" data-k="' + k + '">' +
          (perCodon ? (f === 0 ? res + 1 : "") : res + 1) +
          "</div>",
        '<div class="' + cls + ' aa" data-k="' + k + '">' +
          escapeHtml(perCodon ? (f === 1 ? seq[res] : "") : seq[res]) +
          "</div>",
        '<div class="' + cls + ' barc" data-k="' + k + '">' +
          (barW
            ? '<div class="bar" style="width:' + barW + 'px" title="' + hs.length + '"></div>'
            : "") +
          "</div>"
      );

      let cell = '<div class="' + cls + ' sites" data-k="' + k + '">';
      if (!hs.length) {
        cell += '<span class="dash">—</span>';
      } else {
        for (let i = 0; i < hs.length; i++) {
          const c = hs[i];
          const label = escapeHtml(c.label);
          cell +=
            '<span class="chip" data-k="' + k + '" data-w="' + c.span +
            '" data-h="' + c.h.join(",") + '" title="' + label + '">' +
            '<span class="e">' + label + "</span>" +
            (c.n > 1 ? '<span class="n">&times;' + c.n + "</span>" : "") +
            (g.detail > DETAIL_NAMES
              ? '<span class="b">' + escapeHtml(c.bases) + "</span>"
              : "") +
            '<span class="fb">' + offsetLabel(c.fbMask) + "</span></span>";
        }
      }
      out.push(cell + "</div>");
    }

    out.push("</div>");
    return out.join("\n");
  }

  /**
   * Styles for the grid. Shared by the in-page view and the export so there is
   * one source of truth; app.js injects this into a <style> at startup.
   */
  const RESULT_CSS = `
:root { color-scheme: light dark; }
:root[data-theme="light"] { color-scheme: light; }
:root[data-theme="dark"] { color-scheme: dark; }
.scan-results { --sr-ink:#16191d; --sr-muted:#6b7280; --sr-faint:#9aa3af;
  --sr-rule:#c9ced6; --sr-accent:#2563eb; --sr-accent-soft:#e8efff;
  --sr-bar:#93b4f5; --sr-chip:#fff; --sr-stripe:#fafbfc; --sr-span:#fff2cc;
  --sr-badge:#eef1f5; --sr-bg:#fff;
  --sr-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: var(--sr-ink); background: var(--sr-bg); }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .scan-results { --sr-ink:#e6edf3; --sr-muted:#9aa3af; --sr-faint:#6b7480;
    --sr-rule:#39414c; --sr-accent:#6ea8fe; --sr-accent-soft:#1b2b48;
    --sr-bar:#2f4f8a; --sr-chip:#1b2229; --sr-stripe:#12171d; --sr-span:#3d3312;
    --sr-badge:#262d36; --sr-bg:#0e1116; }
}
:root[data-theme="dark"] .scan-results { --sr-ink:#e6edf3; --sr-muted:#9aa3af; --sr-faint:#6b7480;
    --sr-rule:#39414c; --sr-accent:#6ea8fe; --sr-accent-soft:#1b2b48;
    --sr-bar:#2f4f8a; --sr-chip:#1b2229; --sr-stripe:#12171d; --sr-span:#3d3312;
    --sr-badge:#262d36; --sr-bg:#0e1116; }
.scan-grid { display:grid; grid-template-columns: 4.6ch 2.6ch 44px 1fr;
  font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
.scan-grid > div { padding:0 5px; min-height:20px; display:flex; align-items:center; }
.scan-grid.compact > div { min-height:24px; }
.scan-grid .hd { position:sticky; top:0; z-index:2; background:var(--sr-bg);
  color:var(--sr-muted); font-size:10px; text-transform:uppercase;
  letter-spacing:.06em; border-bottom:1px solid var(--sr-rule);
  padding-bottom:4px; align-items:flex-end; }
.scan-grid .odd { background:var(--sr-stripe); }
.scan-grid .edge { border-bottom:1px solid var(--sr-rule); }
.scan-grid .pos { font-family:var(--sr-mono); font-size:10.5px;
  color:var(--sr-muted); justify-content:flex-end; }
.scan-grid .aa { font-family:var(--sr-mono); font-weight:700; font-size:13px;
  justify-content:center; }
.scan-grid .bar { height:6px; border-radius:3px; background:var(--sr-bar); min-width:2px; }
.scan-grid .sites { display:flex; flex-wrap:wrap; gap:2px 4px; padding:2px 5px; }
.scan-grid .dash { color:var(--sr-faint); }
.scan-grid .lit { background:var(--sr-span) !important; }
.scan-grid .chip { display:inline-flex; align-items:baseline; gap:4px;
  border:1px solid var(--sr-rule); border-radius:4px; background:var(--sr-chip);
  padding:0 5px; max-width:46ch; font-size:11.5px; line-height:1.55; cursor:pointer; }
.scan-grid .chip:hover { border-color:var(--sr-accent); }
.scan-grid .chip .e { font-weight:600; overflow:hidden; text-overflow:ellipsis;
  white-space:nowrap; }
.scan-grid .chip .b { font-family:var(--sr-mono); font-size:10.5px;
  color:var(--sr-muted); white-space:nowrap; }
.scan-grid .chip .n { font-size:9.5px; color:var(--sr-muted);
  background:var(--sr-badge); border-radius:3px; padding:0 3px;
  font-variant-numeric:tabular-nums; }
.scan-grid .chip .fb { font-size:9px; color:var(--sr-faint); font-family:var(--sr-mono); }
.scan-grid.expanded .chip .fb { display:none; }
.scan-grid .chip.dim { opacity:.18; }
.scan-grid .chip.seldim { opacity:.3; }
.scan-grid .chip.sel { border-color:var(--sr-accent); background:var(--sr-accent-soft);
  box-shadow:0 0 0 1px var(--sr-accent) inset; opacity:1; }
.scan-grid .chip.part { border-color:var(--sr-accent); border-style:dashed; opacity:1; }
`;

  /** Wrap a grid in a standalone document for Save HTML. */
  function buildDocument(title, heading, seq, hits, kind, opts, extraInfo) {
    const g = groupHits(seq, hits, kind, opts);
    const o = normalizeOpts(opts);
    const grid = buildResultGrid(seq, hits, kind, opts);
    const info = [
      "<b>Sequence:</b> " + escapeHtml(seq),
      "<b>" + extraInfo + ":</b> " + g.chips,
      "<b>View:</b> " + o.mode + ", detail " + o.detail,
    ].join(" <br />\n");
    const themeAttr =
      o.theme === "light" || o.theme === "dark"
        ? ' data-theme="' + o.theme + '"'
        : "";
    return `<!doctype html>
<html lang="en"${themeAttr}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
body { margin:0; padding:16px; font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
h1 { font-size:18px; margin:0 0 6px; }
div.Info { font-size:12.5px; margin-bottom:12px; word-break:break-all; }
${RESULT_CSS}</style>
</head>
<body class="scan-results">
<h1>${escapeHtml(heading)}</h1>
<div class="Info">
${info}
</div>
${grid}
</body>
</html>
`;
  }

  function buildPalindromeHtml(seq, hits, opts) {
    return buildDocument(
      "Palindromes Found",
      "Palindrome Search Results",
      seq,
      hits,
      "palindrome",
      opts,
      "Palindromes Found"
    );
  }

  function buildRecognitionHtml(seq, hits, opts) {
    return buildDocument(
      "Recognition Sites Found",
      "Recognition Site Search Results",
      seq,
      hits,
      "recognition",
      opts,
      "Sites Found"
    );
  }

  // ---------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------

  /**
   * Must be called once before scanning. Idempotent.
   * @param {string} nebMarkdown contents of neb_sites_data.md
   * @returns {number} number of distinct recognition patterns loaded
   */
  function init(nebMarkdown) {
    AA_TO_CODONS = buildAaToCodons();
    VALID_AA = new Set(Object.keys(AA_TO_CODONS));
    overlapCache.clear();
    nebEntriesList = nebMarkdown ? loadNebTable(nebMarkdown) : [];
    return nebEntriesList.length;
  }

  function isReady() {
    return nebEntriesList.length > 0;
  }

  function patternCount() {
    return nebEntriesList.length;
  }

  /** Residues in `seq` with no codon mapping (unknown one-letter codes). */
  function invalidResidues(seq) {
    return [...new Set([...seq].filter((c) => !VALID_AA.has(c)))].sort();
  }

  const ScannerCore = {
    GENETIC_CODE,
    IUPAC_SETS,
    MAX_PATTERN_LEN,
    init,
    isReady,
    patternCount,
    invalidResidues,
    normalizeSequence,
    reverseComplement,
    isSixBasePalindrome,
    codonWindowSize,
    iupacMatch,
    cleanRecognition,
    parseEnzymeNames,
    loadNebTable,
    scanPalindromes,
    scanRecognitionSites,
    dedupeRecognitionHits,
    groupHits,
    buildResultGrid,
    RESULT_CSS,
    buildPalindromeHtml,
    buildRecognitionHtml,
  };

  root.ScannerCore = ScannerCore;
  if (typeof module === "object" && module && module.exports) {
    module.exports = ScannerCore;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
