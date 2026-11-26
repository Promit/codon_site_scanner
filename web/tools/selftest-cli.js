/**
 * CLI entry point for the self-test harness. Concatenated after
 * neb_sites_data_embed.js, scanner-core.js and selftest.js by run-selftest.sh.
 *
 * Exits non-zero if any check fails, so it can gate a commit or CI step.
 */
(function () {
  "use strict";

  var out =
    typeof print === "function"
      ? print
      : function (s) {
          console.log(s);
        };

  var loaded = ScannerCore.init(NEB_SITES_MARKDOWN);
  if (!loaded) {
    out("FATAL: NEB table did not load (NEB_SITES_MARKDOWN empty?)");
    if (typeof process !== "undefined") process.exit(2);
    return;
  }

  // node puts args on process.argv; JavaScriptCore exposes a global
  // `arguments` array, which must be read off globalThis because the
  // surrounding function's own `arguments` would otherwise shadow it.
  var args = [];
  if (typeof process !== "undefined" && process.argv) {
    args = process.argv.slice(2);
  } else if (globalThis.arguments && globalThis.arguments.length) {
    args = Array.prototype.slice.call(globalThis.arguments);
  }
  var skipBench = args.indexOf("--no-bench") >= 0;

  var report = ScannerSelfTest.runAll();
  var bench = skipBench ? [] : ScannerSelfTest.runBenchmarks({ repeat: 3 });

  out(ScannerSelfTest.formatReport(report, bench));
  out("");

  if (report.ok) {
    out("OK — " + report.passed + "/" + report.total + " checks passed");
  } else {
    out("FAILED — " + report.failed + " of " + report.total + " checks failed");
  }

  if (typeof process !== "undefined" && process.exit) {
    process.exit(report.ok ? 0 : 1);
  } else if (!report.ok) {
    // JavaScriptCore has no process.exit; throwing yields a non-zero status.
    throw new Error("self-test failed");
  }
})();
