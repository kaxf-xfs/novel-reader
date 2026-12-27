#!/usr/bin/env bash
# 用法：./shot.sh <场景> [<场景> ...]   → out/<场景>.png（390×844，2 倍像素；SIZE=375x667 换尺寸）
# 场景写法见 README.md，例如 reader-dark、atlas-sepia、settings-paper。
#
# 无头浏览器不出声、不弹窗。它截完图后经常不退出，所以图一落盘就按「本脚本专用的
# profile 路径」结束它——只认这个路径，不会碰你正在用的浏览器。
cd "$(dirname "$0")" || exit 1
CHROME="${CHROME:-/c/Program Files/Google/Chrome/Application/chrome.exe}"
TMP_BASE="${TMPDIR:-/tmp}/nr-ui-preview"
mkdir -p out "$TMP_BASE"
[ -s out/bundle.js ] || { echo "没有 out/bundle.js：先运行 node build.mjs（打包失败时不会生成它）"; exit 1; }

kill_mine() {
  powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"name='chrome.exe'\" | Where-Object { \$_.CommandLine -like '*nr-ui-preview*chrome-profile*' } | ForEach-Object { try { Stop-Process -Id \$_.ProcessId -Force -ErrorAction Stop } catch {} }" >/dev/null 2>&1
}

# SIZE=375x667 ./shot.sh ...：换一台手机的尺寸，文件名带上 @375x667。
W=390; H=844; QUERY=""; SUFFIX=""
if [ -n "$SIZE" ]; then W="${SIZE%x*}"; H="${SIZE#*x}"; QUERY="?w=$W&h=$H"; SUFFIX="@$SIZE"; fi

for name in "$@"; do
  scene="$name$SUFFIX"
  prof="$TMP_BASE/chrome-profile-$$-$RANDOM"
  url="file:///$(cygpath -m "$PWD")/index.html$QUERY#$name"
  rm -f "out/$scene.png"
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --mute-audio \
    --no-first-run --no-default-browser-check --allow-file-access-from-files --disable-extensions --disable-background-networking \
    --user-data-dir="$(cygpath -m "$prof")" \
    --window-size="$W,$H" --force-device-scale-factor=2 --virtual-time-budget=5000 \
    --screenshot="$(cygpath -m "$PWD/out/$scene.png")" "$url" >/dev/null 2>&1 &
  for _ in $(seq 1 150); do [ -s "out/$scene.png" ] && break; sleep 1; done
  sleep 2
  kill_mine
  rm -rf "$prof" 2>/dev/null
  if [ -s "out/$scene.png" ]; then echo "ok $scene"; else echo "FAILED $scene"; fi
done
