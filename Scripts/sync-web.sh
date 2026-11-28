#!/usr/bin/env bash
# 把网页端源码同步进原生工程。
# 用法：Scripts/sync-web.sh [网页源码目录]（默认 ../bookreader）
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${1:-$HERE/../bookreader}"

if [ ! -f "$SRC/index.html" ]; then
  echo "找不到网页源码：$SRC/index.html"
  exit 1
fi

DEST="$HERE/JingYue/web"
rm -rf "$DEST"
mkdir -p "$DEST"

cp "$SRC/index.html" "$SRC/app.css" "$SRC/manifest.webmanifest" "$DEST/"
cp -R "$SRC/js" "$SRC/vendor" "$SRC/icons" "$DEST/"

echo "已同步 $SRC -> $DEST"
