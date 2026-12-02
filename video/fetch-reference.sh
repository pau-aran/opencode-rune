#!/usr/bin/env bash
# Downloads the reference video and cuts the live-action shots the animatic
# borrows from it. Everything lands in video/.cache/ (gitignored).
# Needs: yt-dlp, ffmpeg.
set -euo pipefail
cd "$(dirname "$0")"

REF_URL="https://x.com/raunofreiberg/status/2125641835003654572"
CACHE=.cache
REF="$CACHE/ref.mp4"
mkdir -p "$CACHE/live"

if [ ! -f "$REF" ]; then
  if [ -n "${REF_FILE:-}" ]; then cp "$REF_FILE" "$REF"; else yt-dlp -q -o "$REF" "$REF_URL"; fi
fi

# name | start | end | crop (w:h:x:y in the 3840x2160 source) | output size
# tree and man are cropped above the baked-in subtitle so ours can replace it.
shots=(
  "bear|0|5.8667|2664:1439:588:360|1332:720"
  "tree|25.9333|30.5|2786:1231:527:379|1394:616"
  "man|30.5|37.1|2786:1231:527:379|1394:616"
)

manifest="window.LIVE = {"
for shot in "${shots[@]}"; do
  IFS='|' read -r name start end crop size <<<"$shot"
  dir="$CACHE/live/$name"
  rm -rf "$dir" && mkdir -p "$dir"
  ffmpeg -v error -ss "$start" -to "$end" -i "$REF" \
    -vf "fps=30,crop=$crop,scale=$size" -q:v 2 "$dir/%04d.jpg"
  count=$(find "$dir" -name '*.jpg' | wc -l | tr -d ' ')
  manifest+=" $name: $count,"
  echo "$name: $count frames"
done
echo "$manifest };" >"$CACHE/live/manifest.js"

# Scratch audio: the reference track, kept only because the cuts match it.
ffmpeg -v error -y -i "$REF" -vn -c:a copy "$CACHE/ref-audio.m4a"
echo "done"
