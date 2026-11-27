#!/usr/bin/env python3
"""Bundle the web app into one self-contained scanner.html.

    python3 web/tools/build-single-file.py            # -> web/dist/scanner.html
    python3 web/tools/build-single-file.py --out X    # somewhere else

The app has no dependencies and no network calls, so "bundling" is literally
inlining six files. The result opens by double-click on any machine with a
browser, needs no install or runtime, and keeps working offline forever.

Two things need care:

* The Worker cannot load sibling files from a single document, so the worker
  source is inlined as INLINE_WORKER_SRC — the NEB table, the core and the
  worker body concatenated, with its importScripts call dropped. app.js hands
  that to a blob URL. Chrome refuses Workers on file:// regardless, and falls
  back to the synchronous path; Firefox and Safari get a real worker.
* selftest.js is inlined too, so `scanner.html?selftest` verifies the bundle
  in place. That is worth the ~16 KB: the artifact can prove itself correct on
  a machine that has nothing else installed.

This reads the real sources every time rather than keeping its own copy, so
the bundle cannot drift from the app.
"""
from __future__ import annotations

import argparse
import json
import pathlib
import re

WEB = pathlib.Path(__file__).resolve().parent.parent

# Order matters: the table and core must precede selftest.js (which asserts
# ScannerCore exists at load) and app.js.
SCRIPTS = ["neb_sites_data_embed.js", "scanner-core.js", "selftest.js", "app.js"]


def js_string(src: str) -> str:
    """A JS string literal that is safe inside a <script> block."""
    # json.dumps handles quoting/escapes; </ would otherwise close the script.
    return json.dumps(src).replace("</", "<\\/")


def build() -> str:
    html = (WEB / "index.html").read_text()

    # The worker, flattened: importScripts has nothing to resolve against in a
    # blob, so splice its dependencies in ahead of the body.
    worker_body = (WEB / "scanner-worker.js").read_text()
    worker_body = re.sub(
        r"^\s*importScripts\([^)]*\);\s*$", "", worker_body, flags=re.M
    )
    inline_worker = "\n".join(
        [
            (WEB / "neb_sites_data_embed.js").read_text(),
            (WEB / "scanner-core.js").read_text(),
            worker_body,
        ]
    )

    blocks = [
        "<script>\nvar INLINE_WORKER_SRC = "
        + js_string(inline_worker)
        + ";\n</script>"
    ]
    for name in SCRIPTS:
        blocks.append("<script>\n" + (WEB / name).read_text().rstrip() + "\n</script>")

    # Swap the stylesheet link for the stylesheet.
    html = html.replace(
        '<link rel="stylesheet" href="styles.css" />',
        "<style>\n" + (WEB / "styles.css").read_text().rstrip() + "\n    </style>",
    )

    # Drop anything that would 404 as a lone file. Matched by pattern rather
    # than exact text so adding an icon link cannot silently leave a dead
    # reference in the bundle. Icons are not inlined: base64-ing them into
    # every copy is not worth it for a tab glyph.
    html = re.sub(
        r'[ \t]*<link rel="(?:manifest|icon|apple-touch-icon)"[^>]*/>\s*\n',
        "",
        html,
    )
    if re.search(r'<link[^>]*href="(?:icons/|manifest)', html):
        raise SystemExit("error: an external <link> survived inlining")

    # Replace the three external <script src=...> tags with the inlined blocks.
    # The replacement has to be a function: the inlined sources contain things
    # like \u escapes, and re.sub would try to interpret those in a plain
    # replacement string.
    joined = "\n".join(blocks)
    html = re.sub(
        r'[ \t]*<script src="neb_sites_data_embed\.js"></script>\s*'
        r'[ \t]*<script src="scanner-core\.js"></script>\s*'
        r'[ \t]*<script src="app\.js"></script>',
        lambda _m: joined,
        html,
    )
    if "<script src=" in html:
        raise SystemExit("error: an external <script src> survived inlining")
    if 'href="styles.css"' in html:
        raise SystemExit("error: the stylesheet link survived inlining")

    # Tidy the blank lines left by the removed <link> tags.
    return re.sub(r"\n[ \t]*\n[ \t]*\n+", "\n\n", html)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(WEB / "dist" / "scanner.html"))
    args = ap.parse_args()

    out = pathlib.Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    text = build()
    out.write_text(text)
    print(f"wrote {out}  ({len(text) / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
