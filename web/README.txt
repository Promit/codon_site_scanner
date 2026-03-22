DNA site scanner (web)

Open web/index.html in a browser (file:// or http://). The NEB table is bundled in
neb_sites_data_embed.js so no local server is required.

Optional: run a local server for convenience:

  cd web
  python3 -m http.server 8000

Then visit http://127.0.0.1:8000/

After editing neb_sites_data.md, regenerate the embed:

  cd web
  python3 embed_neb.py

Equivalent to the desktop PyQt app: Palindrome scan, Recognition site scan (NEB table), dedupe checkbox, Save HTML. Results appear in a full-width iframe using the same HTML layout as the downloadable export.
