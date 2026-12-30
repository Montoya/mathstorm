#!/usr/bin/env bash
# Stage a static Pages upload using only standard shell utilities.
set -euo pipefail
output=${1:-_site}
grep -Fq '<base href="./web/">' index.html
test -f web/game/manifest.json
test -f web/game/TMSDATA.DAT
test -f web/game/tms.js
mkdir -p "$output/web/game"
sed 's|<head>|<head><meta name="game-asset-encoding" content="gzip">|' index.html > "$output/index.html"
cp web/*.js web/*.css "$output/web/"
cp web/game/tms.js web/game/AUTO256.BMP web/game/TMSCD.ICO "$output/web/game/"
for file in web/game/*.DAT web/game/*.WAV web/game/*.SMK web/game/*.bin web/game/*.json; do
  gzip -4 -n -c "$file" > "$output/web/game/${file##*/}.gz"
done
