#!/bin/bash
# Ubuntu 24.04 x86-64. No root privileges or installation of system packages.
set -euo pipefail
host=${1:?Specify SSH alias}
[[ "$host" =~ ^[[:alnum:]][[:alnum:]_.@-]*$ ]] || exit 1
cd "$(dirname "$0")/.."
ssh=(ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 "$host")
hash=$(shasum -a 256 collector/package-lock.json | cut -c1-16)
dest=tools/collector-$hash
"${ssh[@]}" 'set -eu; cd ~/researcher-bot; umask 077; mkdir -p tools; cd tools; sh -s' <<'REMOTE'
set -eu
test "$(uname -m)" = x86_64
command -v cc >/dev/null
command -v systemd-run >/dev/null
version=161.0.8219.4
target=chrome-$version
shell=chrome-headless-shell-linux64/chrome-headless-shell
if ! test -d "$target"; then
  work=$(mktemp -d "$PWD/browser.XXXXXXXX")
  trap 'rm -rf -- "$work"' EXIT
  (
    cd "$work"
    curl -fsS --proto '=https' --max-time 240 "https://storage.googleapis.com/chrome-for-testing-public/$version/linux64/chrome-headless-shell-linux64.zip" -o chrome.zip
    echo '5a72bbd73f9031eaca95a604d8e0c2a88286bf35109f2036928ca28c0152a430  chrome.zip' | sha256sum --check
    python3 -m zipfile -e chrome.zip runtime
    chmod 700 "runtime/$shell"
    apt-get download libnspr4 libnss3 libatk1.0-0t64 libatk-bridge2.0-0t64 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxrandr2 libgbm1 libasound2t64 libatspi2.0-0t64 libwayland-server0 libdrm2 libxrender1 fonts-liberation libxi6
    for package in ./*.deb; do dpkg-deb -x "$package" runtime; done
    LD_LIBRARY_PATH="$work/runtime/usr/lib/x86_64-linux-gnu" "runtime/$shell" --version
  )
  mv -T "$work/runtime" "$target"
fi
cd "$target"
echo "f97d08df3502f909fdcaec1d608ae12b3e0e9b461aa9414e6335a43aa1c764ad  $shell" | sha256sum --check
REMOTE
if "${ssh[@]}" "test -d ~/researcher-bot/$dest/node_modules"; then
  "${ssh[@]}" "cd ~/researcher-bot/$dest && cmp package-lock.json -" < collector/package-lock.json
  exit 0
fi
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cp collector/package{,-lock}.json "$work/"
npm ci --prefix "$work" --ignore-scripts --no-audit --no-fund --cache "$work/cache" --os=linux --cpu=x64 --libc=glibc
export COPYFILE_DISABLE=1
tar -C "$work" -czf - package-lock.json package.json node_modules |
  "${ssh[@]}" "set -eu; cd ~/researcher-bot; umask 077; test ! -e $dest; tmp=\$(mktemp -d tools/npm.XXXXXXXX); tar --no-same-owner -C \"\$tmp\" -xzf -; mv -T \"\$tmp\" $dest"
