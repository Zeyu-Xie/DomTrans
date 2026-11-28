#!/bin/sh
# Packs extension/ into dist/domtrans-<version>.zip for the Chrome Web Store.
# manifest.json ends up at the root of the zip, as the store requires.
set -e
cd "$(dirname "$0")/.."

VERSION=$(python3 -c "import json;print(json.load(open('extension/manifest.json'))['version'])")
OUT="dist/domtrans-$VERSION.zip"

mkdir -p dist
rm -f "$OUT"
(cd extension && zip -r -X -q "../$OUT" . -x '.*' -x '*/.*' -x '__MACOSX/*')

echo "Created $OUT"
unzip -l "$OUT"
