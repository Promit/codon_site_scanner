/**
 * UI layer. All scan and rendering logic lives in scanner-core.js; this file
 * only wires up the DOM and talks to the worker.
 *
 * Scans run in scanner-worker.js when Workers are available. Opening the page
 * over file:// blocks Worker construction in Chrome, so there is a synchronous
 * fallback that calls ScannerCore directly on the main thread.
 *
 * Results render inline rather than into an iframe, because the table is
 * interactive (view toggles, filter, selection). Save HTML… still goes through
 * the core's standalone-document builders, so an export is a static snapshot
 * of whatever view is on screen.
 */
/* global ScannerCore, ScannerSelfTest, NEB_SITES_MARKDOWN */

/** @type {'palindrome'|'recognition'} */
let lastScanMode = "palindrome";
/** Sequence at last successful scan (export uses this, not the live textarea). */
let lastSequence = "";
/** @type {Array<any>} */
let lastPalHits = [];
/** @type {Array<any>|null} */
let lastRecRaw = null;

/** View state for the results grid. */
let viewMode = "compact";
let viewDetail = 1;
/**
 * Picked sites, as indices into the current raw hit list. Chips are a
 * projection that changes with every control; raw hit indices do not, so a
 * selection made in one view survives mode and detail changes unaltered.
 */
const selected = new Set();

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

/**
 * Where the worker source comes from. The single-file build has no sibling
 * files to fetch, so it defines INLINE_WORKER_SRC (the NEB table, the core and
 * the worker concatenated) and we hand the Worker a blob URL instead of a
 * path. Chrome still refuses to construct a Worker from a file:// page even
 * via a blob, which the caller's try/catch already handles — but Firefox and
 * Safari allow it, so the single file gets a real worker there.
 */
function workerUrl() {
  if (typeof INLINE_WORKER_SRC === "string") {
    return URL.createObjectURL(
      new Blob([INLINE_WORKER_SRC], { type: "text/javascript" })
    );
  }
  return "scanner-worker.js";
}

function startWorker() {
  if (workerBroken || typeof Worker === "undefined") return null;
  try {
    const w = new Worker(workerUrl());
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
  } else {
    lastPalHits = [];
    lastRecRaw = hits;
  }
  // Hit indices are the selection's identity, so a new hit list invalidates it.
  selected.clear();
  renderResults();
}

/** Raw hits for the current scan mode. Detail level does the collapsing. */
function currentHits() {
  return lastScanMode === "palindrome" ? lastPalHits : lastRecRaw || [];
}

function currentOpts() {
  return { mode: viewMode, detail: viewDetail, theme: currentTheme };
}

// -----------------------------------------------------------------------
// Theme
// -----------------------------------------------------------------------

const THEME_KEY = "scanner-theme";
/** 'auto' | 'light' | 'dark'. 'auto' defers to prefers-color-scheme. */
let currentTheme = "auto";

function applyTheme(value) {
  currentTheme = value === "light" || value === "dark" ? value : "auto";
  if (currentTheme === "auto") {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", currentTheme);
  }
}

function initTheme() {
  let stored = null;
  // localStorage throws in some privacy modes; the control still works, it
  // just will not persist.
  try {
    stored = localStorage.getItem(THEME_KEY);
  } catch (_) {
    stored = null;
  }
  applyTheme(stored);
  el("theme-select").value = currentTheme;
  el("theme-select").addEventListener("change", (e) => {
    applyTheme(e.target.value);
    try {
      localStorage.setItem(THEME_KEY, currentTheme);
    } catch (_) {
      /* not persisted */
    }
  });
}

// -----------------------------------------------------------------------
// Results display
// -----------------------------------------------------------------------

function renderResults() {
  const hits = currentHits();
  const have = hits.length > 0;
  el("viewbar").hidden = !have;
  // Detail levels collapse routes to the same enzyme; palindromes have no
  // enzyme, so the control would be a no-op there.
  const isPal = lastScanMode === "palindrome";
  el("detail-seg").hidden = isPal;
  el("detail-lab").hidden = isPal;

  if (!have) {
    el("results-view").innerHTML = "";
    el("viewstat").textContent = "";
    updateSaveButtonVisibility();
    return;
  }

  const opts = currentOpts();
  const g = ScannerCore.groupHits(lastSequence, hits, lastScanMode, opts);
  el("results-view").innerHTML = ScannerCore.buildResultGrid(
    lastSequence,
    hits,
    lastScanMode,
    opts
  );
  el("viewstat").textContent =
    g.chips.toLocaleString() +
    " chips · " +
    g.routes.toLocaleString() +
    " routes · " +
    g.rows.length +
    " rows";
  refreshChips();
  updateSaveButtonVisibility();
}

function chipHits(c) {
  return c.dataset.h.split(",").map(Number);
}

function applyFilter() {
  const q = el("chip-filter").value.trim().toUpperCase();
  const chips = el("results-view").querySelectorAll(".chip");
  for (const c of chips) {
    const name = c.querySelector(".e").textContent.toUpperCase();
    c.classList.toggle("dim", q !== "" && name.indexOf(q) < 0);
  }
}

function applySelection() {
  // Dimming is row-scoped: a row with a pick dims its other chips, rows with
  // no pick are left alone.
  const cells = el("results-view").querySelectorAll(".sites");
  for (const cell of cells) {
    const chips = cell.querySelectorAll(".chip");
    let rowHasPick = false;
    const state = [];
    for (const c of chips) {
      const hs = chipHits(c);
      let n = 0;
      for (const h of hs) if (selected.has(h)) n++;
      if (n) rowHasPick = true;
      state.push([c, n, hs.length]);
    }
    for (const [c, n, total] of state) {
      c.classList.toggle("sel", n > 0 && n === total);
      c.classList.toggle("part", n > 0 && n < total);
      c.classList.toggle("seldim", rowHasPick && n === 0);
    }
  }
  const sites = new Set();
  const hits = currentHits();
  for (const h of selected) {
    const row = hits[h];
    if (row) sites.add(3 * row[0] + row[1]);
  }
  el("selbar").hidden = selected.size === 0;
  el("selcount").textContent =
    selected.size.toLocaleString() +
    " picked across " +
    sites.size +
    " site" +
    (sites.size === 1 ? "" : "s");
}

function refreshChips() {
  applyFilter();
  applySelection();
}

function onResultClick(e) {
  const c = e.target.closest(".chip");
  if (!c) return;
  const hs = chipHits(c);
  const allPicked = hs.every((h) => selected.has(h));
  for (const h of hs) {
    if (allPicked) selected.delete(h);
    else selected.add(h);
  }
  applySelection();
}

function litSpan(k, w, on) {
  const view = el("results-view");
  for (let i = k; i < k + w; i++) {
    for (const node of view.querySelectorAll('.cell[data-k="' + i + '"]')) {
      node.classList.toggle("lit", on);
    }
  }
}

function onResultHover(e, on) {
  const c = e.target.closest(".chip");
  if (c) litSpan(Number(c.dataset.k), Number(c.dataset.w), on);
}

function setViewMode(mode) {
  viewMode = mode;
  el("btn-compact").setAttribute("aria-pressed", String(mode === "compact"));
  el("btn-expanded").setAttribute("aria-pressed", String(mode === "expanded"));
  renderResults();
}

function setViewDetail(d) {
  viewDetail = d;
  for (let i = 0; i < 3; i++) {
    el("btn-d" + i).setAttribute("aria-pressed", String(i === d));
  }
  renderResults();
}

// -----------------------------------------------------------------------
// Export
// -----------------------------------------------------------------------

function hasResultsToSave() {
  return currentHits().length > 0;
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
  const hits = currentHits();
  if (!hits.length) {
    showError("Run a scan first so there are results to save.");
    return;
  }
  const opts = currentOpts();
  if (lastScanMode === "palindrome") {
    downloadText(
      "palindrome_results.html",
      ScannerCore.buildPalindromeHtml(lastSequence, hits, opts)
    );
  } else {
    downloadText(
      "recognition_results.html",
      ScannerCore.buildRecognitionHtml(lastSequence, hits, opts)
    );
  }
}

function clearAll() {
  hideError();
  cancelScan();
  el("sequence-input").value = "";
  el("results-caption").textContent =
    "Results (run Palindrome scan or Recognition site scan)";
  el("chip-filter").value = "";
  lastPalHits = [];
  lastRecRaw = null;
  lastSequence = "";
  lastScanMode = "palindrome";
  selected.clear();
  renderResults();
}

// -----------------------------------------------------------------------
// Developer self-test (seed for a future developer tab)
// -----------------------------------------------------------------------

/** Load selftest.js on demand and render its report into the results pane. */
function runSelfTest() {
  const render = () => {
    const report = ScannerSelfTest.runAll();
    const bench = ScannerSelfTest.runBenchmarks({ repeat: 1 });
    const text = ScannerSelfTest.formatReport(report, bench);
    el("results-caption").textContent = report.ok
      ? `Self-test: ${report.passed}/${report.total} passed`
      : `Self-test: ${report.failed} FAILED`;
    el("viewbar").hidden = true;
    el("results-view").innerHTML =
      '<pre style="font: 13px/1.45 ui-monospace, Menlo, monospace; padding: 8px">' +
      text.replace(/&/g, "&amp;").replace(/</g, "&lt;") +
      "</pre>";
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

  // One source of truth for grid styling: the core owns it so the in-page
  // view and the exported document cannot drift apart.
  const style = document.createElement("style");
  style.textContent = ScannerCore.RESULT_CSS;
  document.head.appendChild(style);

  initTheme();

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

  el("btn-compact").addEventListener("click", () => setViewMode("compact"));
  el("btn-expanded").addEventListener("click", () => setViewMode("expanded"));
  for (let i = 0; i < 3; i++) {
    el("btn-d" + i).addEventListener("click", () => setViewDetail(i));
  }
  el("chip-filter").addEventListener("input", applyFilter);
  el("btn-selclear").addEventListener("click", () => {
    selected.clear();
    applySelection();
  });

  const view = el("results-view");
  view.addEventListener("click", onResultClick);
  view.addEventListener("mouseover", (e) => onResultHover(e, true));
  view.addEventListener("mouseout", (e) => onResultHover(e, false));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && selected.size) {
      selected.clear();
      applySelection();
    }
  });

  // Warm the worker so the first scan does not pay startup cost.
  ensureWorker();

  // Offline support for the installed app. Registration throws on file://,
  // and a single-file build has nothing to register, so guard on the scheme.
  if (
    "serviceWorker" in navigator &&
    /^https?:$/.test(location.protocol) &&
    typeof INLINE_WORKER_SRC === "undefined"
  ) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("sw.js").catch(() => {
        /* offline support unavailable; the app still works */
      });
    });
  }

  // ?selftest runs the harness instead of a scan — precursor to a dev tab.
  if (/[?&]selftest\b/.test(location.search)) runSelfTest();
}

document.addEventListener("DOMContentLoaded", init);
