#!/usr/bin/env bash
# Downloads the five live shots (Mixkit, free licence) and cuts them into
# video/.cache/live/. Needs: curl, ffmpeg.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p .cache/footage .cache/live

# name | Mixkit video id | quality | start | seconds
shots=(
  "live1|1669|1080|1.0|4.4"    # flour falling in slow motion on a round of dough
  "live2|36545|720|1.0|3.8"    # a chef placing the last pieces on a plate
  "live3|32085|720|2.0|3.4"    # hands closing around a pot on the wheel
  "eix|30479|720|2.0|3.8"      # a few Eixample blocks from straight above, close
  "bcn|30469|720|2.0|8.0"      # the Eixample grid from straight above, wide
)
for shot in "${shots[@]}"; do
  IFS='|' read -r name id quality start seconds <<<"$shot"
  src=".cache/footage/v$id.mp4"
  [ -s "$src" ] || curl -sS -A "Mozilla/5.0" -o "$src" "https://assets.mixkit.co/videos/$id/$id-$quality.mp4"
  rm -rf ".cache/live/$name" && mkdir -p ".cache/live/$name"
  ffmpeg -v error -ss "$start" -t "$seconds" -i "$src" \
    -vf "fps=30,scale=1332:-2,crop=1332:720" -q:v 2 ".cache/live/$name/%04d.jpg"
done

# Frame counts for animatic.html.
{
  printf 'window.LIVE = {'
  for dir in .cache/live/*/; do
    printf ' %s: %s,' "$(basename "$dir")" "$(find "$dir" -name '*.jpg' | wc -l | tr -d ' ')"
  done
  echo ' };'
} >.cache/live/manifest.js
cat .cache/live/manifest.js
