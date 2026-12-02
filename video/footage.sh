#!/usr/bin/env bash
# Downloads the live shots (four from Mixkit under its free licence, one from
# the reference film) and cuts them into video/.cache/live/.
# Needs: curl, ffmpeg, yt-dlp.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p .cache/footage .cache/live

# name | Mixkit video id | quality | start | seconds
shots=(
  "live2|1669|1080|1.0|3.8"    # flour falling in slow motion on a round of dough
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

# The opening shot is the chef's close-up from The Bear, as it appears in the
# reference film (personal use only). It is cut out of that film's frame above
# its burnt-in subtitle and slowed a little so it lasts until "Estimo".
ref=.cache/footage/ref.mp4
[ -s "$ref" ] || yt-dlp -q -o "$ref" "https://x.com/raunofreiberg/status/2125641835003654572"
rm -rf .cache/live/live1 && mkdir -p .cache/live/live1
ffmpeg -v error -ss 0.05 -t 2.8 -i "$ref" \
  -vf "setpts=1.5*PTS,fps=30,crop=2664:1270:588:360,scale=1332:-2" -q:v 2 .cache/live/live1/%04d.jpg

# Frame counts for animatic.html.
{
  printf 'window.LIVE = {'
  for dir in .cache/live/*/; do
    printf ' %s: %s,' "$(basename "$dir")" "$(find "$dir" -name '*.jpg' | wc -l | tr -d ' ')"
  done
  echo ' };'
} >.cache/live/manifest.js
cat .cache/live/manifest.js
