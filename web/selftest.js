/**
 * Correctness + benchmark harness for scanner-core.js.
 *
 * Runs in three places with no changes:
 *   - CLI:     tools/run-selftest.sh   (JavaScriptCore or node)
 *   - browser: load after scanner-core.js, call ScannerSelfTest.runAll()
 *   - future:  a developer tab in the UI (see formatReport / report objects)
 *
 * Three layers of checking:
 *   1. GOLDEN_CASES  — hit counts and a hash of the rendered HTML. This is the
 *      frozen contract for scan semantics. Regenerate with tools/gen-goldens.py
 *      ONLY after an intentional change, and read the diff before pasting it.
 *   2. invariants    — properties that must hold for any input, checked
 *      against freshly computed results. No reference implementation needed,
 *      so these keep working in the browser.
 *   3. benchmarks    — wall-clock timings across sequence length and codon
 *      degeneracy, which is what actually drives cost.
 */
(function (root) {
  "use strict";

  const Core = root.ScannerCore;
  if (!Core) throw new Error("selftest.js requires scanner-core.js to load first");

  // -------------------------------------------------------------------
  // Golden expectations — the source of truth for scan semantics.
  //
  // Originally derived from the PyQt prototype and verified against it by
  // differential fuzzing (44 sequences, 14,217 hit tuples, exact match
  // including row order). That prototype is now deprecated; this table stands
  // on its own. A failure here means you either broke something or changed
  // behaviour deliberately — decide which before re-baselining.
  // -------------------------------------------------------------------

  // seq -> counts and FNV-1a 32-bit hashes of the three rendered grids
  // (fragments, so restyling RESULT_CSS does not force a re-baseline).
  const GOLDEN_CASES = [
    { seq: "M", pal: 0, rec: 0, dedup: 0, h: ["7c84b6dc", "7c84b6dc", "7c84b6dc"] },
    { seq: "MK", pal: 0, rec: 0, dedup: 0, h: ["41556535", "41556535", "41556535"] },
    { seq: "MKF", pal: 0, rec: 3, dedup: 2, h: ["1bfe3748", "6fbfa4ed", "c862581a"] },
    { seq: "ARS", pal: 1, rec: 53, dedup: 30, h: ["3a9b43fb", "48fb810d", "92b7cb50"] },
    { seq: "LEP", pal: 1, rec: 19, dedup: 12, h: ["d7c02f4f", "612ef405", "b461c409"] },
    { seq: "DPG", pal: 1, rec: 39, dedup: 10, h: ["dfdb8c33", "31fddd08", "ae60bed9"] },
    { seq: "MAAS", pal: 0, rec: 46, dedup: 25, h: ["b2aecb6c", "169c07cf", "42e38b5e"] },
    { seq: "GPSR", pal: 2, rec: 98, dedup: 54, h: ["686eed28", "4e7a311f", "f3c848e2"] },
    { seq: "ELKQ", pal: 2, rec: 23, dedup: 15, h: ["c2e73fce", "125149f9", "1a2def29"] },
    { seq: "WWWW", pal: 0, rec: 0, dedup: 0, h: ["20604d86", "20604d86", "20604d86"] },
    { seq: "LLLLLLL", pal: 0, rec: 266, dedup: 38, h: ["718757a6", "916ba3b0", "5d31b2aa"] },
    { seq: "RRSSLL", pal: 5, rec: 223, dedup: 89, h: ["dcb6b971", "fbc0099a", "73aa574a"] },
    { seq: "ACDEFGHIKLMNPQRSTVWY", pal: 12, rec: 256, dedup: 122, h: ["d5f216b6", "b6765a9a", "f58afa5f"] },
    { seq: "MKFLVLLFNILCLFPVLAADNH", pal: 10, rec: 221, dedup: 105, h: ["53fdee41", "de7a1595", "cfb7d41f"] },
  ];

  const EXPECTED_PATTERN_COUNT = 205;

  /** FNV-1a, 32-bit, hex. Must match tools/gen-goldens.py. */
  function hash32(s) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return ("0000000" + h.toString(16)).slice(-8);
  }

  // -------------------------------------------------------------------
  // Sequence generators (deterministic, so timings are comparable)
  // -------------------------------------------------------------------

  /** Roughly natural amino acid frequencies. */
  const NATURAL_POOL =
    "AAAAAAAACCDDDDDEEEEEEFFFFGGGGGGGHHHIIIIIKKKKKLLLLLLLLLLMMNNNN" +
    "PPPPPQQQQRRRRRSSSSSSSSTTTTTVVVVVVWYYY";

  /** Deterministic LCG so benchmark sequences are reproducible run to run. */
  function makeSequence(n, seed, pool) {
    const chars = pool || NATURAL_POOL;
    let x = (seed >>> 0) || 1;
    let s = "";
    for (let i = 0; i < n; i++) {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      s += chars[x % chars.length];
    }
    return s;
  }

  // -------------------------------------------------------------------
  // Layer 1: golden cases
  // -------------------------------------------------------------------

  function checkGoldens() {
    const out = [];

    out.push({
      name: "NEB table pattern count",
      pass: Core.patternCount() === EXPECTED_PATTERN_COUNT,
      detail: `${Core.patternCount()} patterns (expected ${EXPECTED_PATTERN_COUNT})`,
    });

    for (const c of GOLDEN_CASES) {
      const pal = Core.scanPalindromes(c.seq);
      const rec = Core.scanRecognitionSites(c.seq);
      const dedup = Core.dedupeRecognitionHits(rec);

      const gotCounts = [pal.length, rec.length, dedup.length];
      const expCounts = [c.pal, c.rec, c.dedup];
      const countsOk = gotCounts.join() === expCounts.join();

      // Hash the GRID FRAGMENT, not the whole document. The document wrapper
      // inlines RESULT_CSS, which made every cosmetic stylesheet edit look
      // like a semantic change. The fragment is what encodes scan semantics;
      // the wrapper is covered by a structural invariant instead.
      const gotH = [
        hash32(Core.buildResultGrid(c.seq, pal, "palindrome")),
        hash32(Core.buildResultGrid(c.seq, rec, "recognition")),
        hash32(Core.buildResultGrid(c.seq, dedup, "recognition")),
      ];
      const hashOk = gotH.join() === c.h.join();

      const bits = [];
      if (!countsOk) bits.push(`counts ${gotCounts.join("/")} != ${expCounts.join("/")}`);
      if (!hashOk) bits.push(`html ${gotH.join("/")} != ${c.h.join("/")}`);

      out.push({
        name: `golden ${c.seq.length > 24 ? c.seq.slice(0, 21) + "..." : c.seq}`,
        pass: countsOk && hashOk,
        detail: bits.length
          ? bits.join("; ")
          : `pal=${c.pal} rec=${c.rec} dedup=${c.dedup}, html matches`,
      });
    }
    return out;
  }

  // -------------------------------------------------------------------
  // Layer 2: invariants (reference-free, so they also run in the browser)
  // -------------------------------------------------------------------

  const INVARIANT_SEQS = [
    "ARS",
    "GPSR",
    "RRSSLL",
    "MKFLVLLFNILCLFPVLAADNH",
    "ACDEFGHIKLMNPQRSTVWY",
    makeSequence(60, 777),
    makeSequence(60, 31337),
  ];

  /** Brute-force: can this window actually produce `sub` at `frame`? */
  function isProducible(seq, aaStart, W, frame, sub) {
    const chunk = seq.slice(aaStart, aaStart + W);
    if (chunk.length !== W) return false;
    const lists = [];
    for (const aa of chunk) {
      const codons = Core.GENETIC_CODE
        ? Object.keys(Core.GENETIC_CODE).filter((cd) => Core.GENETIC_CODE[cd] === aa)
        : [];
      if (codons.length === 0) return false;
      lists.push(codons);
    }
    const L = sub.length;
    const idx = new Array(W).fill(0);
    for (;;) {
      let dna = "";
      for (let k = 0; k < W; k++) dna += lists[k][idx[k]];
      if (frame + L <= dna.length && dna.slice(frame, frame + L) === sub) return true;
      let k = W - 1;
      while (k >= 0) {
        idx[k]++;
        if (idx[k] < lists[k].length) break;
        idx[k] = 0;
        k--;
      }
      if (k < 0) return false;
    }
  }

  function checkInvariants() {
    const out = [];
    const fail = (name, detail) => out.push({ name, pass: false, detail });
    const pass = (name, detail) => out.push({ name, pass: true, detail });

    // --- palindromes ---
    let bad = null;
    let checked = 0;
    for (const seq of INVARIANT_SEQS) {
      for (const [start, frame, six] of Core.scanPalindromes(seq)) {
        checked++;
        if (six.length !== 6) { bad = `${seq}@${start}: length ${six.length}`; break; }
        if (!Core.isSixBasePalindrome(six)) { bad = `${seq}@${start}: ${six} not a palindrome`; break; }
        if (frame < 0 || frame > 2) { bad = `${seq}@${start}: frame ${frame}`; break; }
        if (!isProducible(seq, start, 3, frame, six)) { bad = `${seq}@${start}: ${six} not producible`; break; }
      }
      if (bad) break;
    }
    bad
      ? fail("palindrome hits are valid and producible", bad)
      : pass("palindrome hits are valid and producible", `${checked} hits checked`);

    // --- recognition sites ---
    bad = null;
    checked = 0;
    for (const seq of INVARIANT_SEQS) {
      const hits = Core.scanRecognitionSites(seq);
      for (const [aaStart, frame, bases, pattern] of hits) {
        checked++;
        if (bases.length !== pattern.length) { bad = `${seq}@${aaStart}: ${bases} vs ${pattern}`; break; }
        if (!Core.iupacMatch(pattern, bases)) { bad = `${seq}@${aaStart}: ${bases} !~ ${pattern}`; break; }
        const W = Core.codonWindowSize(pattern.length);
        if (frame < 0 || frame + bases.length > 3 * W) { bad = `${seq}@${aaStart}: frame ${frame}`; break; }
        if (aaStart + W > seq.length) { bad = `${seq}@${aaStart}: window overruns`; break; }
      }
      if (bad) break;
    }
    bad
      ? fail("recognition hits match their pattern", bad)
      : pass("recognition hits match their pattern", `${checked} hits checked`);

    // Producibility is brute force, so sample only the short sequences.
    bad = null;
    checked = 0;
    for (const seq of ["ARS", "GPSR", "RRSSLL"]) {
      for (const [aaStart, frame, bases, pattern] of Core.scanRecognitionSites(seq)) {
        const W = Core.codonWindowSize(pattern.length);
        checked++;
        if (!isProducible(seq, aaStart, W, frame, bases)) {
          bad = `${seq}@${aaStart} frame ${frame}: ${bases} not producible`;
          break;
        }
      }
      if (bad) break;
    }
    bad
      ? fail("recognition hits are producible", bad)
      : pass("recognition hits are producible", `${checked} hits brute-forced`);

    // --- ordering ---
    bad = null;
    for (const seq of INVARIANT_SEQS) {
      const hits = Core.scanRecognitionSites(seq);
      for (let i = 1; i < hits.length; i++) {
        const a = hits[i - 1];
        const b = hits[i];
        const cmp =
          a[0] - b[0] || a[1] - b[1] || a[3].localeCompare(b[3]) || a[4].localeCompare(b[4]);
        if (cmp > 0) { bad = `${seq}: row ${i} out of order`; break; }
      }
      if (bad) break;
    }
    bad
      ? fail("recognition hits are sorted", bad)
      : pass("recognition hits are sorted", "by (start, frame, pattern, enzyme)");

    // --- dedupe ---
    bad = null;
    for (const seq of INVARIANT_SEQS) {
      const raw = Core.scanRecognitionSites(seq);
      const ded = Core.dedupeRecognitionHits(raw);
      if (ded.length > raw.length) { bad = `${seq}: dedupe grew the list`; break; }
      let j = 0;
      for (const row of raw) if (j < ded.length && ded[j] === row) j++;
      if (j !== ded.length) { bad = `${seq}: dedupe is not a subsequence of raw`; break; }
      const keys = new Set(ded.map((r) => `${r[0]}|${r[4]}`));
      if (keys.size !== ded.length) { bad = `${seq}: dedupe left duplicate (start, enzyme)`; break; }
    }
    bad
      ? fail("dedupe is a stable subsequence", bad)
      : pass("dedupe is a stable subsequence", "one row per (start, enzyme)");

    // --- memoisation must not leak between positions ---
    const a1 = Core.scanRecognitionSites("GPSRGPSR").length;
    const a2 = Core.scanRecognitionSites("GPSR").length;
    const a3 = Core.scanRecognitionSites("GPSRGPSR").length;
    out.push({
      name: "window cache does not leak across calls",
      pass: a1 === a3 && a1 > a2,
      detail: `GPSRGPSR=${a1}, GPSR=${a2}, GPSRGPSR again=${a3}`,
    });

    // --- export wrapper ---
    // The goldens hash only the fragment now, so assert the document builder
    // still carries it verbatim and reports the right count.
    {
      const xseq = "MKFLVLLFNILCLFPVLAADNH";
      const xrec = Core.scanRecognitionSites(xseq);
      const xgrid = Core.buildResultGrid(xseq, xrec, "recognition");
      const xdoc = Core.buildRecognitionHtml(xseq, xrec);
      const xg = Core.groupHits(xseq, xrec, "recognition");
      const embedded = xdoc.indexOf(xgrid) >= 0;
      const counted = xdoc.indexOf("<b>Sites Found:</b> " + xg.chips) >= 0;
      const closed = /<\/html>\s*$/.test(xdoc);
      out.push({
        name: "export document wraps the grid verbatim",
        pass: embedded && counted && closed,
        detail: !embedded
          ? "grid fragment not found in document"
          : !counted
            ? "chip count missing from Info block"
            : !closed
              ? "document not closed"
              : xg.chips + " chips, document well-formed",
      });
    }

    // --- input handling ---
    out.push({
      name: "normalizeSequence strips whitespace and upcases",
      pass: Core.normalizeSequence(" mk f\n l\t") === "MKFL",
      detail: JSON.stringify(Core.normalizeSequence(" mk f\n l\t")),
    });
    out.push({
      name: "invalidResidues flags unknown codes",
      pass: Core.invalidResidues("MKXFZ").join(",") === "X,Z",
      detail: Core.invalidResidues("MKXFZ").join(",") || "(none)",
    });
    out.push({
      name: "short sequences return no hits",
      pass:
        Core.scanPalindromes("").length === 0 &&
        Core.scanPalindromes("MK").length === 0 &&
        Core.scanRecognitionSites("").length === 0 &&
        Core.scanRecognitionSites("M").length === 0,
      detail: "empty, 1-mer and 2-mer inputs",
    });

    return out;
  }

  // -------------------------------------------------------------------
  // Layer 3: benchmarks
  // -------------------------------------------------------------------

  // Cost is driven by codon degeneracy far more than by length, so the suite
  // spans both axes. L/R/S are 6-codon residues; M/W are 1-codon.
  const BENCHMARKS = [
    { name: "short / typical", seq: "MKFLVLLFNILCLFPVLAADNH" },
    { name: "200 / natural", seq: makeSequence(200, 12345) },
    { name: "400 / natural", seq: makeSequence(400, 12345) },
    { name: "800 / natural", seq: makeSequence(800, 12345) },
    { name: "2000 / natural", seq: makeSequence(2000, 12345) },
    { name: "200 / all L,R,S", seq: makeSequence(200, 999, "LRS") },
    { name: "800 / all L,R,S", seq: makeSequence(800, 999, "LRS") },
    { name: "800 / all M,W", seq: makeSequence(800, 999, "MW") },
  ];

  function now() {
    return typeof performance !== "undefined" && performance.now
      ? performance.now()
      : Date.now();
  }

  /**
   * @param {{repeat?: number, cases?: Array<{name: string, seq: string}>}} [opts]
   */
  function runBenchmarks(opts) {
    const o = opts || {};
    const repeat = o.repeat || 1;
    const cases = o.cases || BENCHMARKS;
    const rows = [];
    for (const c of cases) {
      let scanMs = Infinity;
      let renderMs = Infinity;
      let hits = 0;
      let deduped = 0;
      for (let r = 0; r < repeat; r++) {
        let t = now();
        const rec = Core.scanRecognitionSites(c.seq);
        scanMs = Math.min(scanMs, now() - t);
        const ded = Core.dedupeRecognitionHits(rec);
        t = now();
        Core.buildResultGrid(c.seq, ded, "recognition");
        renderMs = Math.min(renderMs, now() - t);
        hits = rec.length;
        deduped = ded.length;
      }
      rows.push({
        name: c.name,
        length: c.seq.length,
        hits,
        deduped,
        scanMs,
        renderMs,
        totalMs: scanMs + renderMs,
      });
    }
    return rows;
  }

  // -------------------------------------------------------------------
  // Entry points
  // -------------------------------------------------------------------

  function runAll() {
    const results = checkGoldens().concat(checkInvariants());
    const failed = results.filter((r) => !r.pass);
    return {
      results,
      total: results.length,
      passed: results.length - failed.length,
      failed: failed.length,
      ok: failed.length === 0,
    };
  }

  function formatReport(report, benchRows) {
    const lines = [];
    lines.push("Scanner self-test");
    lines.push("=================");
    for (const r of report.results) {
      lines.push(`${r.pass ? "PASS" : "FAIL"}  ${r.name}${r.detail ? "  — " + r.detail : ""}`);
    }
    lines.push("");
    lines.push(`${report.passed}/${report.total} passed`);
    if (benchRows && benchRows.length) {
      lines.push("");
      lines.push("Benchmarks");
      lines.push("==========");
      lines.push(
        "case".padEnd(18) +
          "len".padStart(6) +
          "hits".padStart(8) +
          "dedup".padStart(8) +
          "scan".padStart(10) +
          "render".padStart(10)
      );
      for (const b of benchRows) {
        lines.push(
          b.name.padEnd(18) +
            String(b.length).padStart(6) +
            String(b.hits).padStart(8) +
            String(b.deduped).padStart(8) +
            (b.scanMs.toFixed(1) + "ms").padStart(10) +
            (b.renderMs.toFixed(1) + "ms").padStart(10)
        );
      }
    }
    return lines.join("\n");
  }

  const ScannerSelfTest = {
    GOLDEN_CASES,
    EXPECTED_PATTERN_COUNT,
    BENCHMARKS,
    hash32,
    makeSequence,
    checkGoldens,
    checkInvariants,
    runAll,
    runBenchmarks,
    formatReport,
  };

  root.ScannerSelfTest = ScannerSelfTest;
  if (typeof module === "object" && module && module.exports) {
    module.exports = ScannerSelfTest;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
