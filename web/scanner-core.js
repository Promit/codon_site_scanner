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
 * (The PyQt app at ../palindrome_scanner.py is a deprecated prototype. It was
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
  // Rendering helpers
  // ---------------------------------------------------------------------
  //
  // The displayed base segments are just the matched substring partitioned at
  // codon boundaries. They do not depend on which codon assignment produced
  // the match, so no witness needs to be recovered or carried.

  /** Partition `six` across 3 codon columns, starting at `frame`. */
  function splitSixByCodons(six, frame) {
    const parts = ["", "", ""];
    for (let k = 0; k < 6; k++) {
      parts[Math.floor((frame + k) / 3)] += six[k];
    }
    return parts;
  }

  /** Partition `bases` (length L) across W codon columns, starting at `frame`. */
  function splitSubstrAcrossWCodons(bases, frame, L, W) {
    const parts = Array(W).fill("");
    for (let k = 0; k < L; k++) {
      parts[Math.floor((frame + k) / 3)] += bases[k];
    }
    return parts;
  }

  function segmentAlignment(j, leftJ, rightJ) {
    if (leftJ === rightJ) return "center";
    if (j === leftJ) return "right";
    if (j === rightJ) return "left";
    return "center";
  }

  function escapeHtml(s) {
    return s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // ---------------------------------------------------------------------
  // HTML rendering
  // ---------------------------------------------------------------------

  function buildPalindromeHtml(seq, hits) {
    const n = seq.length;
    const headerCells = [
      '<td align="center"><span class="AminoAcid">----</span></td>',
    ];
    for (const ch of seq) {
      headerCells.push(
        `<td align="center"><span class="AminoAcid">${escapeHtml(ch)}</span></td>`
      );
    }
    headerCells.push('<td align="center"><span class="AminoAcid">-</span></td>');

    const bodyRows = [];
    for (let rowIdx = 0; rowIdx < hits.length; rowIdx++) {
      const [tripletStart, frame, six] = hits[rowIdx];
      const [p0, p1, p2] = splitSixByCodons(six, frame);
      const cells = [
        `<td align="center"><span class="Count">${rowIdx}</span></td>`,
      ];
      for (let col = 0; col < n; col++) {
        let seg = "",
          align = "";
        if (col === tripletStart) {
          seg = p0;
          align = "right";
        } else if (col === tripletStart + 1) {
          seg = p1;
          align = "center";
        } else if (col === tripletStart + 2) {
          seg = p2;
          align = "left";
        }
        if (!seg) cells.push('<td align="center">-</td>');
        else
          cells.push(
            `<td align="${align}"><span class="Bases">${escapeHtml(seg)}</span></td>`
          );
      }
      cells.push('<td align="center">-</td>');
      bodyRows.push(
        "\t\t\t<tr>\n\t\t\t\t" + cells.join("\n\t\t\t\t") + "\n\t\t\t</tr>"
      );
    }

    const count = bodyRows.length;
    const headerLine = headerCells.join("\n\t\t\t\t");
    return `<html>
\t<head>
\t\t<title>Palindromes Found</title>
\t\t<style>
\t\t\ttd { width: 2em; }
\t\t\tdiv.Info { font-size: 22px; font-weight: normal; }
\t\t\tspan.AminoAcid { font-size: 20px; font-weight: bold; }
\t\t\tspan.Count { font-size: 20px; font-weight: bold; }
\t\t\tspan.Bases { font-family: Courier New; font-size: 20px; }
\t\t</style>
\t</head>
\t<body>
\t\t<h1>Palindrome Search Results</h1>
\t\t<div class="Info">
<b>Original Sequence:</b> ${escapeHtml(seq)} <br />
<b>Palindromes Found:</b> ${count} <br />
</div>
\t\t<table border="1" cellpadding="0" cellspacing="0" bordercolorlight="#666666" bordercolordark="#666666">
\t\t\t<tr>
\t\t\t\t${headerLine}
\t\t\t</tr>
${bodyRows.join("\n")}
\t\t</table>
\t</body>
</html>
`;
  }

  const RECOGNITION_HEADER_REPEAT_EVERY = 20;

  function buildRecognitionHtml(seq, hits) {
    const n = seq.length;
    const headerCells = [
      '<td align="center"><span class="AminoAcid">----</span></td>',
    ];
    for (const ch of seq) {
      headerCells.push(
        `<td align="center"><span class="AminoAcid">${escapeHtml(ch)}</span></td>`
      );
    }
    headerCells.push('<td align="center"><span class="AminoAcid">-</span></td>');
    headerCells.push(
      '<td class="enzyme-col" align="center"><span class="EnzymeHeader">Enzyme</span></td>'
    );

    const bodyRows = [];
    for (let rowIdx = 0; rowIdx < hits.length; rowIdx++) {
      const [aaStart, frame, bases, pattern, enzyme] = hits[rowIdx];
      const L = bases.length;
      const W = codonWindowSize(pattern.length);
      const parts = splitSubstrAcrossWCodons(bases, frame, L, W);
      const nonempty = parts.map((p, j) => (p ? j : -1)).filter((j) => j >= 0);
      if (nonempty.length === 0) continue;
      const leftJ = Math.min(...nonempty);
      const rightJ = Math.max(...nonempty);
      const cells = [
        `<td align="center"><span class="Count">${rowIdx}</span></td>`,
      ];
      for (let col = 0; col < n; col++) {
        if (col < aaStart || col > aaStart + W - 1) {
          cells.push('<td align="center">-</td>');
          continue;
        }
        const j = col - aaStart;
        const seg = parts[j];
        if (!seg) cells.push('<td align="center">-</td>');
        else {
          const align = segmentAlignment(j, leftJ, rightJ);
          cells.push(
            `<td align="${align}"><span class="Bases">${escapeHtml(seg)}</span></td>`
          );
        }
      }
      cells.push('<td align="center">-</td>');
      cells.push(
        `<td class="enzyme-col" align="left"><span class="Enzyme">${escapeHtml(enzyme)}</span></td>`
      );
      bodyRows.push(
        "\t\t\t<tr>\n\t\t\t\t" + cells.join("\n\t\t\t\t") + "\n\t\t\t</tr>"
      );
    }

    const count = bodyRows.length;
    const headerLine = headerCells.join("\n\t\t\t\t");
    const headerRow = `\t\t\t<tr>\n\t\t\t\t${headerLine}\n\t\t\t</tr>`;
    const tableRows = [headerRow];
    for (let i = 0; i < bodyRows.length; i++) {
      if (i > 0 && i % RECOGNITION_HEADER_REPEAT_EVERY === 0) {
        tableRows.push(headerRow);
      }
      tableRows.push(bodyRows[i]);
    }
    return `<html>
\t<head>
\t\t<title>Recognition Sites Found</title>
\t\t<style>
\t\t\ttd { width: 2em; }
\t\t\ttd.enzyme-col { width: auto; min-width: max-content; max-width: none; white-space: normal; vertical-align: top; }
\t\t\tdiv.Info { font-size: 22px; font-weight: normal; }
\t\t\tspan.AminoAcid { font-size: 20px; font-weight: bold; }
\t\t\tspan.Count { font-size: 20px; font-weight: bold; }
\t\t\tspan.Bases { font-family: Courier New; font-size: 20px; }
\t\t\tspan.EnzymeHeader { font-size: 18px; font-weight: bold; }
\t\t\tspan.Enzyme { font-size: 16px; font-family: sans-serif; }
\t\t</style>
\t</head>
\t<body>
\t\t<h1>Recognition Site Search Results</h1>
\t\t<div class="Info">
<b>Original Sequence:</b> ${escapeHtml(seq)} <br />
<b>Sites Found:</b> ${count} <br />
</div>
\t\t<table border="1" cellpadding="0" cellspacing="0" bordercolorlight="#666666" bordercolordark="#666666">
${tableRows.join("\n")}
\t\t</table>
\t</body>
</html>
`;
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
    buildPalindromeHtml,
    buildRecognitionHtml,
  };

  root.ScannerCore = ScannerCore;
  if (typeof module === "object" && module && module.exports) {
    module.exports = ScannerCore;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
