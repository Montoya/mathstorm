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
cp web/*.js web/*.css web/treasure-mathstorm.jpg "$output/web/"
cp web/game/tms.js web/game/AUTO256.BMP web/game/TMSCD.ICO "$output/web/game/"
for file in web/game/*.SMK web/game/*.bin web/game/*.json; do
  gzip -4 -n -c "$file" > "$output/web/game/${file##*/}.gz"
done
# Slice the existing read-only resource archives and music streams. No
# transformation of their content is needed, and the index retains lengths.
chunk_size=1048576
# The optional pre-encoded music is shipped alongside the byte-exact WAV
# chunks. Browsers request only the variant their decoder can use.
if [ -f web/game/music/index.json ]; then
  mkdir -p "$output/web/game/music"
  for file in web/game/music/*.mp3; do
    gzip -4 -n -c "$file" > "$output/web/game/music/${file##*/}.gz"
  done
fi
{
  printf '{"chunkSize":%s,"files":{' "$chunk_size"
  separator=''
  for file in web/game/*.DAT web/game/*.WAV; do
    name=${file##*/}
    length=$(wc -c < "$file" | tr -d '[:space:]')
    printf '%s"%s":%s' "$separator" "$name" "$length"
    separator=','
    for (( i=0; i*chunk_size<length; i++ )); do
      dd if="$file" bs="$chunk_size" skip="$i" count=1 2>/dev/null |
        gzip -4 -n -c > "$output/web/game/$name.part$i.gz"
    done
  done
  printf '},"music":'
  if [ -f web/game/music/index.json ]; then
    cat web/game/music/index.json
  else
    printf '{}'
  fi
  printf '}\n'
} | gzip -4 -n -c > "$output/web/game/asset-index.json.gz"
