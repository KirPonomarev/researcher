#!/bin/sh
# Private, pinned Linux x64 tools. No system packages or privileged actions.
set -eu
umask 077
test "$(uname -sm)" = "Linux x86_64"
root="$HOME/researcher-bot"
mkdir -p "$root/bin" "$root/state" "$root/releases" "$HOME/.config/researcher-bot"
stage=$(mktemp -d "$root/.tools.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT
cd "$stage"
fetch() {
  curl --proto '=https' --proto-redir '=https' -fLsS --retry 2 --max-time 180 "$1" -o "$2"
  printf '%s  %s\n' "$3" "$2" | sha256sum --check
}
fetch https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux-x64.tar.xz node.tar.xz \
  e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17
tar -xJf node.tar.xz --strip-components=2 node-v24.24.0-linux-x64/bin/node
fetch https://files.pythonhosted.org/packages/a0/2d/43c8522a2038e9d0e7dbdf3a61195ecc31ca576fb1527a528c877e87d973/imageio_ffmpeg-0.6.0-py3-none-manylinux2014_x86_64.whl ffmpeg.whl \
  c7e46fcec401dd990405049d2e2f475e2b397779df2519b544b8aab515195282
python3 - <<'PY'
import zipfile
with zipfile.ZipFile("ffmpeg.whl") as archive:
    name, = [name for name in archive.namelist() if name.startswith("imageio_ffmpeg/binaries/ffmpeg-linux")]
    with open("ffmpeg", "xb") as target:
        target.write(archive.read(name))
PY
chmod 700 node ffmpeg
./node --version
./ffmpeg -version | head -1
mv node ffmpeg "$root/bin/"
