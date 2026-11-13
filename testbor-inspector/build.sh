#!/usr/bin/env bash
# Собирает zip-архивы TestBor Inspector для Firefox и Chrome из одного исходника.
#
#   ./build.sh            # обе сборки
#   ./build.sh firefox    # только Firefox
#   ./build.sh chrome     # только Chrome
#
# Результат: dist/testbor-inspector-<browser>-v<версия>.zip
# Версия берётся из manifest.<browser>.json. Нужен только python3.
set -euo pipefail

HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SRC="$HERE/src"
DIST="$HERE/dist"

targets=("$@")
if [[ ${#targets[@]} -eq 0 ]]; then
    targets=(firefox chrome)
fi

mkdir -p "$DIST"

for browser in "${targets[@]}"; do
    manifest="$HERE/manifest.$browser.json"
    if [[ ! -f "$manifest" ]]; then
        echo "ERROR: нет манифеста $manifest (ожидается firefox или chrome)" >&2
        exit 1
    fi

    version="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$manifest")"
    out="$DIST/testbor-inspector-$browser-v$version.zip"

    python3 - "$SRC" "$manifest" "$out" <<'PY'
import os, sys, zipfile

src, manifest, out = sys.argv[1:4]

with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    # manifest.json лежит в корне архива, как ждут Firefox и Chrome
    z.write(manifest, "manifest.json")
    for root, _dirs, files in os.walk(src):
        for name in sorted(files):
            path = os.path.join(root, name)
            z.write(path, os.path.relpath(path, src))
PY

    echo "OK  $out"
done
