#!/usr/bin/env bash
# Records the app's own scripted demo (`--scene demo`: an agent adds dark mode
# to a settings page) offscreen, once in each theme, then cuts the three shots
# the film uses into video/.cache/live/. The demo plays the same every run, so
# the light and dark takes line up frame for frame.
# Needs: a built opencode-desktop (BIN), ffmpeg, a GPU or a software Vulkan driver.
set -euo pipefail
cd "$(dirname "$0")/.."

BIN=${BIN:-target/dev-fast/opencode-desktop}
CACHE=video/.cache
mkdir -p "$CACHE/app" "$CACHE/live"

for theme in light dark; do
  [ -s "$CACHE/app/demo-$theme.mp4" ] && continue
  "$BIN" --fixture apps/desktop/assets/fixture.json --scene demo \
    --size 1296x810 --scale 1.5 --theme "$theme" --fps 30 --duration 64 \
    --video "$CACHE/app/demo-$theme.mp4"
done

# name | take | from | to (seconds of the demo) | length in the film | filter
shots=(
  "app_type|light|1.0|8.4|3.4|crop=1380:460:564:756,scale=1320:440"
  "app_work|light|9.0|34.0|4.6|scale=1296:810"
  "app_dark|dark|34.0|60.0|4.4|scale=1296:810"
)
for shot in "${shots[@]}"; do
  IFS='|' read -r name take from to len filter <<<"$shot"
  dir="$CACHE/live/$name"
  rm -rf "$dir" && mkdir -p "$dir"
  speed=$(awk "BEGIN { print ($to - $from) / $len }")
  ffmpeg -v error -ss "$from" -to "$to" -i "$CACHE/app/demo-$take.mp4" \
    -vf "setpts=PTS/$speed,fps=30,$filter" -q:v 2 "$dir/%04d.jpg"
  echo "$name: $(find "$dir" -name '*.jpg' | wc -l | tr -d ' ') frames at ${speed}x"
done

# Frame counts for animatic.html.
{
  printf 'window.LIVE = {'
  for dir in "$CACHE"/live/*/; do
    printf ' %s: %s,' "$(basename "$dir")" "$(find "$dir" -name '*.jpg' | wc -l | tr -d ' ')"
  done
  echo ' };'
} >"$CACHE/live/manifest.js"
