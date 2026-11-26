#!/bin/sh
# Run the scanner self-test + benchmarks from the command line.
#
#   web/tools/run-selftest.sh [--no-bench]
#
# Uses node if present, otherwise macOS's bundled JavaScriptCore shell.
# Exits non-zero if any check fails.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
web=$(dirname "$here")
tmp=$(mktemp -t scanner-selftest.XXXXXX).js
trap 'rm -f "$tmp"' EXIT

cat \
  "$web/neb_sites_data_embed.js" \
  "$web/scanner-core.js" \
  "$web/selftest.js" \
  "$here/selftest-cli.js" \
  > "$tmp"

if command -v node >/dev/null 2>&1; then
  exec node "$tmp" "$@"
fi

jsc=/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc
if [ -x "$jsc" ]; then
  exec "$jsc" "$tmp" -- "$@"
fi

echo "Need node or macOS JavaScriptCore to run the self-test." >&2
exit 2
