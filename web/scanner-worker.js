/**
 * Scan worker — keeps long scans off the main thread so the UI stays live.
 *
 * Protocol
 *   in:  {type:'scan', id, mode:'palindrome'|'recognition', seq}
 *   out: {type:'ready', patterns}
 *        {type:'progress', id, done, total}
 *        {type:'result', id, mode, hits}
 *        {type:'error', id, message}
 *
 * Cancellation is done by terminating the worker (see app.js); there is no
 * cancel message, so a scan in flight cannot wedge the queue.
 */
/* global importScripts, ScannerCore, NEB_SITES_MARKDOWN */

importScripts("neb_sites_data_embed.js", "scanner-core.js");

const patternCount = ScannerCore.init(
  typeof NEB_SITES_MARKDOWN === "string" ? NEB_SITES_MARKDOWN : ""
);

const PROGRESS_INTERVAL_MS = 100;

self.onmessage = function (e) {
  const msg = e.data;
  if (!msg || msg.type !== "scan") return;
  try {
    let hits;
    if (msg.mode === "palindrome") {
      hits = ScannerCore.scanPalindromes(msg.seq);
    } else {
      let last = 0;
      hits = ScannerCore.scanRecognitionSites(msg.seq, function (done, total) {
        const now = Date.now();
        if (now - last < PROGRESS_INTERVAL_MS) return;
        last = now;
        self.postMessage({ type: "progress", id: msg.id, done: done, total: total });
      });
    }
    self.postMessage({ type: "result", id: msg.id, mode: msg.mode, hits: hits });
  } catch (err) {
    self.postMessage({
      type: "error",
      id: msg.id,
      message: String((err && err.message) || err),
    });
  }
};

self.postMessage({ type: "ready", patterns: patternCount });
