#!/bin/bash
# Produce the same tar stream for an offline check and for a release.
set -euo pipefail
cd "$(dirname "$0")/.."
node -e 'if (require("./node_modules/pdfmake/package.json").version !== require("./package.json").dependencies.pdfmake) process.exit(1)'
files=()
while IFS= read -r entry; do
  case "$entry" in
    'bot/*.mjs') files+=(bot/*.mjs) ;;
    'collector/*.mjs') files+=(collector/*.mjs) ;;
    *) files+=("$entry") ;;
  esac
done < deploy/bot-files.txt
for asset in "${files[@]}"; do
  [[ -f "$asset" && -s "$asset" && ! -L "$asset" ]] || { echo "Missing file: $asset" >&2; exit 1; }
done
if [[ "${1:-}" == --check ]]; then exit 0; fi
export COPYFILE_DISABLE=1
tar --format=ustar -cf - "${files[@]}"
