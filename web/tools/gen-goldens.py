#!/usr/bin/env python3
"""
Regenerate the GOLDEN_CASES table in web/selftest.js.

GOLDEN_CASES is the frozen contract for scan semantics: hit counts plus FNV-1a
hashes of the three rendered grid fragments. It is computed from the current
JavaScript core (web/scanner-core.js), which is the maintained implementation.

Use this only after an INTENTIONAL behaviour change. Read the diff line by line
before pasting it over GOLDEN_CASES in web/selftest.js — re-baselining without
reading the diff silently discards the only semantic contract this project has.

    python3 web/tools/gen-goldens.py

The counts in this table were originally derived from the PyQt prototype
(legacy/palindrome_scanner.py, legacy/neb_sites.py) and verified against it by
differential fuzzing. That prototype is now deprecated and is not consulted by
default. While it still runs, --cross-check re-runs that comparison as a second
opinion and reports any disagreement:

    .venv/bin/python web/tools/gen-goldens.py --cross-check

Expect --cross-check to stop working eventually; it is a convenience, not a gate.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path
from shutil import which

REPO = Path(__file__).resolve().parents[2]
WEB = REPO / "web"
JSC = Path(
    "/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc"
)

CASES = [
    "M",
    "MK",
    "MKF",
    "ARS",
    "LEP",
    "DPG",
    "MAAS",
    "GPSR",
    "ELKQ",
    "WWWW",
    "LLLLLLL",
    "RRSSLL",
    "ACDEFGHIKLMNPQRSTVWY",
    "MKFLVLLFNILCLFPVLAADNH",
]

# Computes counts and HTML hashes from the JS core, for each case.
JS_PROBE = """
var C = ScannerCore; C.init(NEB_SITES_MARKDOWN);
function h32(s){var h=2166136261>>>0;for(var i=0;i<s.length;i++){h^=s.charCodeAt(i);
h=Math.imul(h,16777619)>>>0;}return ('0000000'+h.toString(16)).slice(-8);}
var cases = %s;
var out = {};
for (var i = 0; i < cases.length; i++) {
  var s = cases[i];
  var p = C.scanPalindromes(s), r = C.scanRecognitionSites(s),
      d = C.dedupeRecognitionHits(r);
  out[s] = {
    counts: [p.length, r.length, d.length],
    hashes: [h32(C.buildResultGrid(s, p, "palindrome")),
             h32(C.buildResultGrid(s, r, "recognition")),
             h32(C.buildResultGrid(s, d, "recognition"))]
  };
}
var txt = JSON.stringify(out);
if (typeof print === 'function') print(txt); else console.log(txt);
"""


def js_runner() -> list[str]:
    node = which("node")
    if node:
        return [node]
    if JSC.is_file():
        return [str(JSC)]
    raise SystemExit(
        "Need node or macOS JavaScriptCore to run the scanner core.\n"
        f"Looked for: node on PATH, and {JSC}"
    )


def from_js() -> dict[str, dict]:
    bundle = "\n".join(
        [
            (WEB / "neb_sites_data_embed.js").read_text(),
            (WEB / "scanner-core.js").read_text(),
            JS_PROBE % json.dumps(CASES),
        ]
    )
    tmp = WEB / "tools" / ".gen-goldens.tmp.js"
    tmp.write_text(bundle)
    try:
        res = subprocess.run(
            js_runner() + [str(tmp)], capture_output=True, text=True, check=True
        )
    finally:
        tmp.unlink(missing_ok=True)
    return json.loads(res.stdout.strip().splitlines()[-1])


def from_prototype() -> dict[str, tuple[int, int, int]]:
    """Counts from the deprecated PyQt prototype. Only used by --cross-check."""
    sys.path.insert(0, str(REPO / "legacy"))
    import palindrome_scanner as ps  # noqa: E402
    from neb_sites import neb_entries, scan_recognition_sites  # noqa: E402

    ps.AA_TO_CODONS = ps.build_aa_to_codons()
    neb_entries()

    out = {}
    for seq in CASES:
        pal = ps.scan_palindromes(seq)
        rec = scan_recognition_sites(seq)
        seen = set()
        dedup = []
        for row in rec:
            key = (row[0], row[4])
            if key in seen:
                continue
            seen.add(key)
            dedup.append(row)
        out[seq] = (len(pal), len(rec), len(dedup))
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "--cross-check",
        action="store_true",
        help="also compare counts against the deprecated PyQt prototype",
    )
    args = ap.parse_args()

    js = from_js()

    if args.cross_check:
        try:
            proto = from_prototype()
        except Exception as exc:  # noqa: BLE001 - prototype is deprecated
            print(
                f"# cross-check unavailable: {type(exc).__name__}: {exc}",
                file=sys.stderr,
            )
        else:
            disagreements = [
                (seq, js[seq]["counts"], list(proto[seq]))
                for seq in CASES
                if js[seq]["counts"] != list(proto[seq])
            ]
            if disagreements:
                print("# CROSS-CHECK DISAGREEMENT (js vs prototype):", file=sys.stderr)
                for seq, a, b in disagreements:
                    print(f"#   {seq}: {a} != {b}", file=sys.stderr)
            else:
                print(
                    f"# cross-check: {len(CASES)} cases agree with the prototype",
                    file=sys.stderr,
                )

    print("  // Regenerated by tools/gen-goldens.py — review the diff before pasting.")
    print("  const GOLDEN_CASES = [")
    for seq in CASES:
        pal, rec, dedup = js[seq]["counts"]
        h = js[seq]["hashes"]
        print(
            f'    {{ seq: "{seq}", pal: {pal}, rec: {rec}, dedup: {dedup}, '
            f'h: ["{h[0]}", "{h[1]}", "{h[2]}"] }},'
        )
    print("  ];")


if __name__ == "__main__":
    main()
