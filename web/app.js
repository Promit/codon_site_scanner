/**
 * DNA site scanner — palindrome + NEB recognition sites (parity with desktop app).
 */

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

function scanPalindromes(seq) {
  const results = [];
  const n = seq.length;
  if (n < 3) return results;
  const seen = new Set();
  for (let i = 0; i < n - 2; i++) {
    const a = seq[i], b = seq[i + 1], c = seq[i + 2];
    if (!VALID_AA.has(a) || !VALID_AA.has(b) || !VALID_AA.has(c)) continue;
    const lists = [AA_TO_CODONS[a], AA_TO_CODONS[b], AA_TO_CODONS[c]];
    for (const [c1, c2, c3] of product(lists)) {
      const nine = c1 + c2 + c3;
      for (let frame = 0; frame < 3; frame++) {
        const six = nine.slice(frame, frame + 6);
        if (six.length !== 6) continue;
        if (!isSixBasePalindrome(six)) continue;
        const key = `${i}|${frame}|${six}`;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push([i, frame, six, sixAaContext(seq, i)]);
      }
    }
  }
  return results;
}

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

function scanRecognitionSites(seq) {
  const results = [];
  const n = seq.length;
  if (n < 2) return results;
  const byLen = {};
  for (const [pattern, enzymes] of nebEntriesList) {
    const L = pattern.length;
    const enzLabel = enzymes.join(", ");
    if (!byLen[L]) byLen[L] = [];
    byLen[L].push([pattern, enzLabel]);
  }
  const seen = new Set();
  const lengths = Object.keys(byLen)
    .map(Number)
    .sort((a, b) => a - b);
  for (const L of lengths) {
    const patterns = byLen[L];
    const W = codonWindowSize(L);
    if (W > n) continue;
    for (let i = 0; i < n - W + 1; i++) {
      const chunk = seq.slice(i, i + W);
      if ([...chunk].some((aa) => !VALID_AA.has(aa))) continue;
      const codonLists = [...chunk].map((aa) => AA_TO_CODONS[aa]);
      for (const codonChoice of product(codonLists)) {
        const dna = codonChoice.join("");
        const maxF = dna.length - L;
        if (maxF < 0) continue;
        for (let f = 0; f <= maxF; f++) {
          const sub = dna.slice(f, f + L);
          for (const [pattern, enzLabel] of patterns) {
            if (!iupacMatch(pattern, sub)) continue;
            const key = `${i}|${f}|${sub}|${pattern}`;
            if (seen.has(key)) continue;
            seen.add(key);
            results.push([i, f, sub, pattern, enzLabel, sixAaContext(seq, i)]);
          }
        }
      }
    }
  }
  return results.sort(
    (a, b) => a[0] - b[0] || a[1] - b[1] || a[3].localeCompare(b[3]) || a[4].localeCompare(b[4])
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

function findOneCodonTriple(seq, tripletStart, frame, six) {
  const a = seq[tripletStart], b = seq[tripletStart + 1], c = seq[tripletStart + 2];
  for (const [c1, c2, c3] of product([AA_TO_CODONS[a], AA_TO_CODONS[b], AA_TO_CODONS[c]])) {
    const nine = c1 + c2 + c3;
    if (nine.slice(frame, frame + 6) === six) return [c1, c2, c3];
  }
  return null;
}

function splitSixByCodons(c1, c2, c3, frame) {
  const nine = c1 + c2 + c3;
  const parts = ["", "", ""];
  for (let k = 0; k < 6; k++) {
    const pos = frame + k;
    parts[Math.floor(pos / 3)] += nine[pos];
  }
  return parts;
}

function findCodonWTuple(seq, aaStart, W, frame, substr) {
  const chunk = seq.slice(aaStart, aaStart + W);
  if (chunk.length !== W) return null;
  const L = substr.length;
  const lists = [...chunk].map((aa) => AA_TO_CODONS[aa]);
  for (const choice of product(lists)) {
    const dna = choice.join("");
    if (frame + L > dna.length) continue;
    if (dna.slice(frame, frame + L) === substr) return choice;
  }
  return null;
}

function splitSubstrAcrossWCodons(dna, frame, L, W) {
  const parts = Array(W).fill("");
  for (let k = 0; k < L; k++) {
    const pos = frame + k;
    parts[Math.floor(pos / 3)] += dna[pos];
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
    const triple = findOneCodonTriple(seq, tripletStart, frame, six);
    if (!triple) continue;
    const [p0, p1, p2] = splitSixByCodons(triple[0], triple[1], triple[2], frame);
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
      else cells.push(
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
    const triple = findCodonWTuple(seq, aaStart, W, frame, bases);
    if (!triple) continue;
    const dna = triple.join("");
    const parts = splitSubstrAcrossWCodons(dna, frame, L, W);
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

function downloadText(filename, text) {
  const blob = new Blob([text], { type: "text/html;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

/** @type {'palindrome'|'recognition'} */
let lastScanMode = "palindrome";
/** Sequence at last successful scan (export uses this, not live textarea). */
let lastSequence = "";
/** @type {Array<[number,number,string,string]>} */
let lastPalHits = [];
/** @type {Array<[number,number,string,string,string,string]>|null} */
let lastRecRaw = null;

/** Show the same HTML document as file export, inside the results iframe. */
function showResultsHtml(fullDocument) {
  const frame = document.getElementById("results-frame");
  frame.srcdoc = fullDocument;
}

function showError(msg) {
  const el = document.getElementById("error-banner");
  el.textContent = msg;
  el.classList.add("visible");
}

function hideError() {
  document.getElementById("error-banner").classList.remove("visible");
}

function hasResultsToSave() {
  if (lastScanMode === "palindrome") {
    return lastPalHits.length > 0;
  }
  if (lastScanMode === "recognition" && lastRecRaw && lastRecRaw.length > 0) {
    const dedupe = document.getElementById("dedupe-cb").checked;
    const hits = dedupe ? dedupeRecognitionHits(lastRecRaw) : [...lastRecRaw];
    return hits.length > 0;
  }
  return false;
}

function updateSaveButtonVisibility() {
  document.getElementById("results-save-wrap").hidden = !hasResultsToSave();
}

function runPalindromeScan() {
  hideError();
  const raw = document.getElementById("sequence-input").value;
  const seq = normalizeSequence(raw);
  if (!seq) {
    alert("Enter an amino acid sequence first.");
    return;
  }
  const bad = [...seq].filter((c) => !VALID_AA.has(c));
  if (bad.length) {
    alert("Unknown or unsupported letters: " + [...new Set(bad)].sort().join(", "));
    return;
  }
  const hits = scanPalindromes(seq);
  lastScanMode = "palindrome";
  lastSequence = seq;
  lastPalHits = hits;
  lastRecRaw = null;
  document.getElementById("results-caption").textContent =
    "Palindrome scan: 6-bp RC palindromes (3 codons; frame = nt offset in 9 bp)";
  showResultsHtml(buildPalindromeHtml(seq, hits));
  updateSaveButtonVisibility();
}

function runRecognitionScan() {
  hideError();
  if (nebEntriesList.length === 0) {
    alert("NEB site list not loaded yet.");
    return;
  }
  const raw = document.getElementById("sequence-input").value;
  const seq = normalizeSequence(raw);
  if (!seq) {
    alert("Enter an amino acid sequence first.");
    return;
  }
  const bad = [...seq].filter((c) => !VALID_AA.has(c));
  if (bad.length) {
    alert("Unknown or unsupported letters: " + [...new Set(bad)].sort().join(", "));
    return;
  }
  const rawHits = scanRecognitionSites(seq);
  lastScanMode = "recognition";
  lastSequence = seq;
  lastPalHits = [];
  lastRecRaw = rawHits;
  document.getElementById("results-caption").textContent =
    "Recognition site scan: NEB alphabetized sites (cleavage / and (n/m) omitted)";
  const dedupe = document.getElementById("dedupe-cb").checked;
  const hits = dedupe ? dedupeRecognitionHits(rawHits) : rawHits;
  showResultsHtml(buildRecognitionHtml(seq, hits));
  updateSaveButtonVisibility();
}

function clearAll() {
  hideError();
  document.getElementById("sequence-input").value = "";
  document.getElementById("results-caption").textContent =
    "Results (run Palindrome scan or Recognition site scan)";
  document.getElementById("results-frame").srcdoc = "";
  lastPalHits = [];
  lastRecRaw = null;
  lastSequence = "";
  lastScanMode = "palindrome";
  updateSaveButtonVisibility();
}

function saveHtml() {
  hideError();
  const seq = lastSequence;
  if (lastScanMode === "palindrome") {
    if (!lastPalHits.length) {
      alert("Run Palindrome scan first so there are results to save.");
      return;
    }
    downloadText("palindrome_results.html", buildPalindromeHtml(seq, lastPalHits));
  } else if (lastScanMode === "recognition" && lastRecRaw) {
    const dedupe = document.getElementById("dedupe-cb").checked;
    const hits = dedupe ? dedupeRecognitionHits(lastRecRaw) : [...lastRecRaw];
    if (!hits.length) {
      alert("No recognition hits to export.");
      return;
    }
    downloadText("recognition_results.html", buildRecognitionHtml(seq, hits));
  } else {
    alert("Run a scan first.");
  }
}

function onDedupeChange() {
  if (lastScanMode !== "recognition" || !lastRecRaw) return;
  const seq = lastSequence;
  const dedupe = document.getElementById("dedupe-cb").checked;
  const hits = dedupe ? dedupeRecognitionHits(lastRecRaw) : [...lastRecRaw];
  showResultsHtml(buildRecognitionHtml(seq, hits));
  updateSaveButtonVisibility();
}

function init() {
  AA_TO_CODONS = buildAaToCodons();
  VALID_AA = new Set(Object.keys(AA_TO_CODONS));

  document.getElementById("btn-palindrome").addEventListener("click", runPalindromeScan);
  document.getElementById("btn-recognition").addEventListener("click", runRecognitionScan);
  document.getElementById("btn-clear").addEventListener("click", clearAll);
  document.getElementById("btn-save-html").addEventListener("click", saveHtml);
  document.getElementById("dedupe-cb").addEventListener("change", onDedupeChange);

  const md =
    typeof NEB_SITES_MARKDOWN === "string" ? NEB_SITES_MARKDOWN : "";
  if (!md) {
    document.getElementById("neb-status").textContent =
      "NEB table missing — include neb_sites_data_embed.js before app.js";
    showError("neb_sites_data_embed.js did not define NEB_SITES_MARKDOWN.");
    return;
  }
  nebEntriesList = loadNebTable(md);
  const st = document.getElementById("neb-status");
  st.textContent = `NEB table: ${nebEntriesList.length} patterns loaded`;
  st.classList.add("ready");
}

document.addEventListener("DOMContentLoaded", init);
