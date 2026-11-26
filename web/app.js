/**
 * UI layer. All scan and rendering logic lives in scanner-core.js; this file
 * only wires up the DOM and talks to the worker.
 *
 * Scans run in scanner-worker.js when Workers are available. Opening the page
 * over file:// blocks Worker construction in Chrome, so there is a synchronous
 * fallback that calls ScannerCore directly on the main thread.
 */
/* global ScannerCore, NEB_SITES_MARKDOWN */

/** @type {'palindrome'|'recognition'} */
let lastScanMode = "palindrome";
/** Sequence at last successful scan (export uses this, not the live textarea). */
let lastSequence = "";
/** @type {Array<any>} */
let lastPalHits = [];
/** @type {Array<any>|null} */
let lastRecRaw = null;

/** @type {Worker|null} */
let worker = null;
let workerBroken = false;
let scanId = 0;
/** Id of the scan currently in flight, or 0. */
let pendingId = 0;

const el = (id) => document.getElementById(id);

// -----------------------------------------------------------------------
// Status / error UI
// -----------------------------------------------------------------------

function showError(msg) {
  const node = el("error-banner");
  node.textContent = msg;
  node.classList.add("visible");
}

function hideError() {
  el("error-banner").classList.remove("visible");
}

function setBusy(busy, label) {
  el("btn-palindrome").disabled = busy;
  el("btn-recognition").disabled = busy;
  el("btn-cancel").hidden = !busy;
  const prog = el("scan-progress");
  prog.hidden = !busy;
  if (busy) prog.textContent = label || "Scanning…";
}

function setProgress(done, total) {
  if (!total) return;
  const pct = Math.min(100, Math.round((done / total) * 100));
  el("scan-progress").textContent = `Scanning… ${pct}%`;
}

// -----------------------------------------------------------------------
// Worker plumbing
// -----------------------------------------------------------------------

function startWorker() {
  if (workerBroken || typeof Worker === "undefined") return null;
  try {
    const w = new Worker("scanner-worker.js");
    w.onmessage = onWorkerMessage;
    w.onerror = () => {
      // Most commonly a file:// origin restriction. Fall back permanently.
      workerBroken = true;
      if (worker) {
        worker.terminate();
        worker = null;
      }
      pendingId = 0;
      setBusy(false);
    };
    return w;
  } catch (_) {
    workerBroken = true;
    return null;
  }
}

function ensureWorker() {
  if (!worker) worker = startWorker();
  return worker;
}

function onWorkerMessage(e) {
  const msg = e.data;
  if (!msg) return;
  if (msg.type === "ready") return;
  if (msg.id !== pendingId) return; // stale result from a cancelled scan

  if (msg.type === "progress") {
    setProgress(msg.done, msg.total);
    return;
  }
  if (msg.type === "error") {
    pendingId = 0;
    setBusy(false);
    showError("Scan failed: " + msg.message);
    return;
  }
  if (msg.type === "result") {
    pendingId = 0;
    setBusy(false);
    finishScan(msg.mode, msg.hits);
  }
}

function cancelScan() {
  if (!pendingId) return;
  pendingId = 0;
  if (worker) {
    worker.terminate();
    worker = null;
  }
  setBusy(false);
  el("results-caption").textContent = "Scan cancelled";
}

// -----------------------------------------------------------------------
// Scanning
// -----------------------------------------------------------------------

const CAPTIONS = {
  palindrome:
    "Palindrome scan: 6-bp RC palindromes (3 codons; frame = nt offset in 9 bp)",
  recognition:
    "Recognition site scan: NEB alphabetized sites (cleavage locations omitted)",
};

/** Validate and normalise the textarea, or return null after reporting why. */
function readSequence() {
  const seq = ScannerCore.normalizeSequence(el("sequence-input").value);
  if (!seq) {
    showError("Enter an amino acid sequence first.");
    return null;
  }
  const bad = ScannerCore.invalidResidues(seq);
  if (bad.length) {
    showError("Unknown or unsupported letters: " + bad.join(", "));
    return null;
  }
  return seq;
}

function startScan(mode) {
  hideError();
  if (!ScannerCore.isReady()) {
    showError("NEB site list not loaded yet.");
    return;
  }
  const seq = readSequence();
  if (seq === null) return;

  lastSequence = seq;
  el("results-caption").textContent = CAPTIONS[mode];

  const w = ensureWorker();
  if (w) {
    scanId += 1;
    pendingId = scanId;
    setBusy(true);
    w.postMessage({ type: "scan", id: pendingId, mode: mode, seq: seq });
    return;
  }

  // Synchronous fallback (file:// or no Worker support).
  setBusy(true, "Scanning…");
  setTimeout(() => {
    try {
      const hits =
        mode === "palindrome"
          ? ScannerCore.scanPalindromes(seq)
          : ScannerCore.scanRecognitionSites(seq);
      finishScan(mode, hits);
    } catch (err) {
      showError("Scan failed: " + ((err && err.message) || err));
    } finally {
      setBusy(false);
    }
  }, 0);
}

function finishScan(mode, hits) {
  lastScanMode = mode;
  if (mode === "palindrome") {
    lastPalHits = hits;
    lastRecRaw = null;
    showResultsHtml(ScannerCore.buildPalindromeHtml(lastSequence, hits));
  } else {
    lastPalHits = [];
    lastRecRaw = hits;
    showResultsHtml(ScannerCore.buildRecognitionHtml(lastSequence, currentRecHits()));
  }
  updateSaveButtonVisibility();
}

/** Recognition hits with the dedupe checkbox applied. */
function currentRecHits() {
  if (!lastRecRaw) return [];
  return el("dedupe-cb").checked
    ? ScannerCore.dedupeRecognitionHits(lastRecRaw)
    : lastRecRaw.slice();
}

// -----------------------------------------------------------------------
// Results display / export
// -----------------------------------------------------------------------

function showResultsHtml(fullDocument) {
  el("results-frame").srcdoc = fullDocument;
}

function hasResultsToSave() {
  if (lastScanMode === "palindrome") return lastPalHits.length > 0;
  if (lastScanMode === "recognition") return currentRecHits().length > 0;
  return false;
}

function updateSaveButtonVisibility() {
  el("results-save-wrap").hidden = !hasResultsToSave();
}

function downloadText(filename, text) {
  const blob = new Blob([text], { type: "text/html;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

function saveHtml() {
  hideError();
  if (lastScanMode === "palindrome") {
    if (!lastPalHits.length) {
      showError("Run Palindrome scan first so there are results to save.");
      return;
    }
    downloadText(
      "palindrome_results.html",
      ScannerCore.buildPalindromeHtml(lastSequence, lastPalHits)
    );
    return;
  }
  const hits = currentRecHits();
  if (!hits.length) {
    showError("No recognition hits to export.");
    return;
  }
  downloadText(
    "recognition_results.html",
    ScannerCore.buildRecognitionHtml(lastSequence, hits)
  );
}

function onDedupeChange() {
  if (lastScanMode !== "recognition" || !lastRecRaw) return;
  showResultsHtml(ScannerCore.buildRecognitionHtml(lastSequence, currentRecHits()));
  updateSaveButtonVisibility();
}

function clearAll() {
  hideError();
  cancelScan();
  el("sequence-input").value = "";
  el("results-caption").textContent =
    "Results (run Palindrome scan or Recognition site scan)";
  el("results-frame").srcdoc = "";
  lastPalHits = [];
  lastRecRaw = null;
  lastSequence = "";
  lastScanMode = "palindrome";
  updateSaveButtonVisibility();
}

// -----------------------------------------------------------------------
// Developer self-test (seed for a future developer tab)
// -----------------------------------------------------------------------

/** Load selftest.js on demand and render its report into the results frame. */
function runSelfTest() {
  const render = () => {
    const report = ScannerSelfTest.runAll();
    const bench = ScannerSelfTest.runBenchmarks({ repeat: 1 });
    const text = ScannerSelfTest.formatReport(report, bench);
    el("results-caption").textContent = report.ok
      ? `Self-test: ${report.passed}/${report.total} passed`
      : `Self-test: ${report.failed} FAILED`;
    showResultsHtml(
      "<html><body><pre style=\"font: 13px/1.45 ui-monospace, Menlo, monospace\">" +
        text.replace(/&/g, "&amp;").replace(/</g, "&lt;") +
        "</pre></body></html>"
    );
  };

  if (typeof ScannerSelfTest !== "undefined") {
    render();
    return;
  }
  const s = document.createElement("script");
  s.src = "selftest.js";
  s.onload = render;
  s.onerror = () => showError("Could not load selftest.js");
  document.head.appendChild(s);
}

// -----------------------------------------------------------------------
// Init
// -----------------------------------------------------------------------

function init() {
  const md = typeof NEB_SITES_MARKDOWN === "string" ? NEB_SITES_MARKDOWN : "";
  const count = ScannerCore.init(md);

  const st = el("neb-status");
  if (!count) {
    st.textContent =
      "NEB table missing — include neb_sites_data_embed.js before app.js";
    showError("neb_sites_data_embed.js did not define NEB_SITES_MARKDOWN.");
  } else {
    st.textContent = `NEB table: ${count} patterns loaded`;
    st.classList.add("ready");
  }

  el("btn-palindrome").addEventListener("click", () => startScan("palindrome"));
  el("btn-recognition").addEventListener("click", () => startScan("recognition"));
  el("btn-clear").addEventListener("click", clearAll);
  el("btn-cancel").addEventListener("click", cancelScan);
  el("btn-save-html").addEventListener("click", saveHtml);
  el("dedupe-cb").addEventListener("change", onDedupeChange);

  // Warm the worker so the first scan does not pay startup cost.
  ensureWorker();

  // ?selftest runs the harness instead of a scan — precursor to a dev tab.
  if (/[?&]selftest\b/.test(location.search)) runSelfTest();
}

document.addEventListener("DOMContentLoaded", init);
