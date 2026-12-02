# Pi Rune film: animatic

A personal 43-second film about what the app is for: it does the waiting, so the time goes back to you. This folder holds the timed animatic.

The structure follows a reference film by Rauno Freiberg: one flat grey canvas for the whole film, one centred window that changes shape with each source, hard cuts, yellow subtitles for the human voice and small grey type with one phrase in black for ours. Type and base colours inside the window follow `docs/index.html`. The drawn scenes take their shapes from Barcelona: the Eixample's cut-corner blocks, the broken tile of Casa Batlló, and the columns that carry the Park Güell terrace.

## Flow

| Time | Window | Text |
|---|---|---|
| 0.0–5.9 | Live: a chef at work, then a strip of tape on steel | "That's how you do better." / tape: SUBTRACT |
| 5.9–8.0 | Pillars card: three columns (the mark, Rust, your pi) carry a tiled terrace | on the terrace, typed: "time to create." |
| 8.0–16.3 | Grid: the Eixample from above. We start inside one block, one session; the pull-back shows 39 of them, numbered with the digits of π, each filling in with a street colour (sandstone, plaster, ochre, terracotta) as it finishes. An avenue crosses on the diagonal. One block stays open, like a square. | in the open block, last: "Time to create." |
| 16.3–21.0 | The app: light, terminal, dark | none |
| 21.0–23.9 | Three portrait cards: the Eixample plan, Casa Batlló in tile, the mark | none |
| 23.9–24.9 | Vow list scrolls in | "I will not babysit a terminal…" ends on "I will create." |
| 24.9–25.9 | Manifesto page, one second | four short paragraphs |
| 25.9–30.5 | Live: looking up into a tree | "Time for what matters." |
| 30.5–37.1 | Live: a man walks away through a park | "Create." then "Create. And keep creating." |
| 37.1–43.4 | Bare canvas, then the mark and the name | "Pi Rune" |

Cut times match the reference, so its audio works as a scratch track.

## Shots to film

The three live shots are placeholders cut from the reference. The ones this film wants:

- **Open:** hands setting broken tile into mortar, close.
- **Look up:** the branching columns of the Sagrada Família nave, or the column hall under the Park Güell terrace.
- **Walk away:** someone crossing a cut-corner Eixample junction, seen from far, walking out of frame.

## Build

```sh
video/fetch-reference.sh      # downloads the reference, cuts the live shots into video/.cache
node video/render.cjs         # writes video/out/animatic.mp4
node video/render.cjs --still 12.5
node video/render.cjs --mute
```

Needs `yt-dlp`, `ffmpeg` and Playwright's Chromium. Open `animatic.html` in a browser to play it live (space pauses, arrows scrub).

## Not in git

`.cache/` and `out/` are ignored. The live shots and the audio come from the reference film and are placeholders; the rendered file contains them, so it stays local too. To swap a shot, drop a 30 fps JPEG sequence into `.cache/live/<name>/` and update the count in `.cache/live/manifest.js`.
