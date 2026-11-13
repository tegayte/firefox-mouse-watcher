#!/usr/bin/env bash
# Собирает TestBor Inspector для Firefox и Chrome из одного исходника.
#
#   ./build.sh            # обе сборки
#   ./build.sh firefox    # только Firefox
#   ./build.sh chrome     # только Chrome
#
# Результат: builds/testbor-inspector-<browser>-v<версия>.zip
# Версия берётся из manifests/<browser>.json. Старые сборки того же браузера
# удаляются, чтобы в builds/ всегда лежала только актуальная версия.
# Нужен только python3.
set -euo pipefail

HERE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SRC="$HERE/src"
OUT_DIR="$HERE/builds"

targets=("$@")
if [[ ${#targets[@]} -eq 0 ]]; then
    targets=(firefox chrome)
fi

mkdir -p "$OUT_DIR"

for browser in "${targets[@]}"; do
    manifest="$HERE/manifests/$browser.json"
    if [[ ! -f "$manifest" ]]; then
        echo "ERROR: нет манифеста $manifest (ожидается firefox или chrome)" >&2
        exit 1
    fi

    version="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$manifest")"
    out="$OUT_DIR/testbor-inspector-$browser-v$version.zip"

    rm -f "$OUT_DIR"/testbor-inspector-"$browser"-v*.zip

    python3 - "$SRC" "$manifest" "$out" <<'PY'
import os, sys, zipfile

src, manifest, out = sys.argv[1:4]

with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    # manifest.json лежит в корне архива, как ждут Firefox и Chrome
    z.write(manifest, "manifest.json")
    for root, dirs, files in os.walk(src):
        dirs.sort()
        for name in sorted(files):
            path = os.path.join(root, name)
            z.write(path, os.path.relpath(path, src))
PY

    echo "OK  $out"
done
