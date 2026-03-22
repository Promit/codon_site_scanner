#!/usr/bin/env python3
"""Generate neb_sites_data_embed.js from neb_sites_data.md (run from web/ or repo root)."""
import json
from pathlib import Path


def main() -> None:
    here = Path(__file__).resolve().parent
    md_path = here / "neb_sites_data.md"
    out_path = here / "neb_sites_data_embed.js"
    text = md_path.read_text(encoding="utf-8")
    header = (
        "/**\n"
        " * NEB recognition table — same content as neb_sites_data.md.\n"
        " * Regenerate: python3 embed_neb.py (from this directory)\n"
        " */\n"
    )
    out_path.write_text(header + "var NEB_SITES_MARKDOWN = " + json.dumps(text) + ";\n", encoding="utf-8")
    print(f"Wrote {out_path}")


if __name__ == "__main__":
    main()
