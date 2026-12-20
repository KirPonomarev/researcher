#!/bin/bash
# Activate only a self-tested, explicitly enumerated bundle. Keep the prior
# release for rollback. Never transfer local config, chat history or the .git tree.
set -euo pipefail
host=${1:?Specify SSH alias}
[[ "$host" =~ ^[[:alnum:]][[:alnum:]_.@-]*$ ]] || exit 1
cd "$(dirname "$0")/.."
pdf=(node_modules/pdfmake/{package.json,LICENSE,build/pdfmake.min.js,build/vfs_fonts.js})
for asset in "${pdf[@]}"; do
  [[ -s "$asset" ]] || { echo 'Missing PDF assets. Run npm ci --ignore-scripts first.' >&2; exit 1; }
done
node -e 'if (require("./node_modules/pdfmake/package.json").version !== require("./package.json").dependencies.pdfmake) process.exit(1)'
release=$(date -u +%Y%m%d-%H%M%S)-$(git rev-parse --short HEAD)
ssh=(ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 "$host")
"${ssh[@]}" 'set -e; test -x ~/researcher-bot/bin/node; test -x ~/researcher-bot/bin/ffmpeg; umask 077; mkdir ~/researcher-bot/releases/'"$release"
export COPYFILE_DISABLE=1
tar --format=ustar -cf - bot/*.mjs scripts/sqlite.mjs scripts/workspace-primitives.mjs research-core/desk/queue.mjs \
    collector/*.mjs collector/guard.c collector/package.json collector/package-lock.json \
    research-core/protocol.mjs deploy/researcher-bot.service test/bot.test.js test/portfolio.test.js test/expenses.test.js \
    test/pdf.test.js "${pdf[@]}" |
  "${ssh[@]}" "set -e; umask 077; cd ~/researcher-bot/releases/$release; tar --no-same-owner -xf -"
"${ssh[@]}" "set -e; cd ~/researcher-bot/releases/$release; sh -s" <<'REMOTE'
set -eu
umask 077
root="$HOME/researcher-bot"
test -f bot/main.mjs
"$root/bin/node" --check bot/main.mjs
hash=$(sha256sum collector/package-lock.json | cut -c1-16)
runtime="$root/tools/collector-$hash"
if ! test -d "$runtime/node_modules" || ! test -x "$root/tools/chrome-161.0.8219.4/chrome-headless-shell-linux64/chrome-headless-shell"; then
  echo 'Missing reader runtime. Run bash deploy/install-collector.sh with the same SSH alias.' >&2
  exit 1
fi
cmp collector/package-lock.json "$runtime/package-lock.json"
ln -s "$runtime/node_modules" collector/node_modules
cc -Wall -O2 collector/guard.c -o collector/guard
RESEARCHER_FFMPEG="$root/bin/ffmpeg" "$root/bin/node" --test test/bot.test.js test/portfolio.test.js test/expenses.test.js test/pdf.test.js collector/verify.mjs
mkdir -p "$HOME/.config/systemd/user"
unit="$HOME/.config/systemd/user/researcher-bot.service"
if test -f "$unit" && ! grep -Fq 'ExecStart=%h/researcher-bot/bin/node ' "$unit"; then
  echo 'Unexpected existing unit. No change.' >&2
  exit 1
fi
if systemctl --user is-active --quiet researcher-bot.service; then
  echo 'Service active. Release staged without restarting the live process.'
  exit 0
fi
test ! -e "$root/current" || test -L "$root/current"
ln -s "$PWD" "$root/next-$$"
mv -Tf "$root/next-$$" "$root/current"
install -m 600 deploy/researcher-bot.service "$unit"
systemd-analyze --user verify "$unit"
systemctl --user daemon-reload
systemctl --user show researcher-bot.service -p LoadState -p ActiveState -p UnitFileState
du -sh "$root"
REMOTE
