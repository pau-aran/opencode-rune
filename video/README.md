# Pi Rune film: animatic

A personal 87-second film about what the app is for: it does the waiting, so the time goes back to you and your craft. This folder holds the timed animatic.

## Direction

- **Canvas:** one flat grey canvas for the whole film, one centred window that changes shape with each scene. Every scene eases in from the canvas and back out to it.
- **Voice:** Pep Guardiola, in Catalan, from his speech at the Parlament de Catalunya on 8 September 2011. Six passages about loving your craft and getting to work.
- **Words on screen:** his words in English, typed as he says them. On footage and the dark app they are yellow subtitles; on white cards they are the card. Only the last line, "Create. And keep creating.", is ours, typed after he has finished.
- **Music:** "Staring at the Night Sky" (Mixkit), a slow sustained piece close to the reference film's score. It runs under everything, dips while he speaks, and scene cuts snap to its pulse.
- **Look:** type and base colours follow `docs/index.html`. Shapes and colours come from Barcelona: the Eixample's cut-corner blocks, the four tiled chimneys on the Casa Batlló roof, the sunbursts of the Sagrada Família vault. The palette is bone and sandstone, the chimneys' rose and grey, a little terracotta and one sage.
- **The app:** shown in its dark theme, for contrast with the canvas.

## Flow

| Time | Window | He says, typed in English |
|---|---|---|
| 0.0–3.8 | Live: a potter turning a finished pot in his hand, looking it over | "I only claim one thing." |
| 3.8–9.4 | Live: hands closing around a pot on the wheel (the cut lands on "Estimo") | "I love my craft. I have a passion for it. Believe me, I adore it." |
| 9.4–16.2 | White card fills with everything we wait on, then cuts clean | "I learned that blame and excuses are worth absolutely nothing." |
| 16.2–20.8 | The four Casa Batlló chimneys: the mark, Rust, your pi, your sessions | "I say it for the passion I feel for my craft. The same, I imagine, you feel in yours." |
| 20.8–29.5 | The Eixample from above: one block, one session; the pull-back shows 39, each taking a tile colour and a sunburst as it finishes. One block stays open: "Time to create." | "Everyone. Doctors, bakers, schoolteachers, bricklayers, like my father." |
| 29.5–37.6 | The app, recorded: close on the prompt, then the whole window at work | "Everyone has a moment in their craft. And I stand up for the love of the craft." |
| 37.6–50.1 | Drawn: sessions with subsessions, the agents' inbox, a diff being typed | "In the end, it all comes down to moments… There is always a moment that brings us joy." |
| 50.1–57.2 | Drawn: `pi --session` in the terminal; then four portrait cards (Eixample plan, Casa Batlló facade, the chimneys, the mark) | (music) |
| 57.2–62.3 | The vows | "I only want to do my craft, which I love so much, as well as I can." |
| 62.3–67.9 | Looking up into the Sagrada Família vault | "And never forget: if we get up early, really early, early, early," |
| 67.9–71.8 | White card (the cut lands on "i no hi ha retrets") | "with no blame, no excuses, and we get to work," |
| 71.8–79.3 | Live: a field of daisies (the cut lands on "som un país imparable") | "we are unstoppable. Believe me, we are unstoppable." |
| 79.3–87.4 | White card, then the mark, then fade out | ours: "Create. And keep creating." |

The inbox, sessions, review and terminal scenes are drawn for the film in the app's dark colours; they are not recordings. The inbox in particular shows something the app does not have as a screen today.

## Build

```sh
video/record-app.sh           # records the app's scripted demo (dark) and cuts the two app shots
video/footage.sh              # downloads the three live shots and cuts them
node video/audio.cjs          # downloads the speech, mixes it with the score into .cache/audio.wav
node video/render.cjs         # writes video/out/animatic.mp4
node video/render.cjs --still 12.5
node video/render.cjs --mute
```

- `record-app.sh` needs a built `opencode-desktop` (`BIN=…`, default `target/dev-fast/opencode-desktop`) and a GPU or a software Vulkan driver. It runs `--scene demo` offscreen with `--video`.
- `audio.cjs` and `render.cjs` need `ffmpeg` and Playwright's Chromium. `audio.cjs` reads the clip times from `animatic.html`, so sound and typed words cannot drift apart.
- The score goes in `.cache/music/m168.mp3` (`https://assets.mixkit.co/music/168/168.mp3`); its beat grid is in `music.js`.
- Open `animatic.html` in a browser to play the picture live (space pauses, arrows scrub).

## Not in git

`.cache/` and `out/` are ignored, because the borrowed material is not ours to publish:

- `.cache/speech/` and `.cache/audio.wav`: TV3's recording of the speech (3cat.cat video 3678250).
- `.cache/music/` and `.cache/footage/`: the score and the three live shots, from Mixkit under its free licence (personal use).
- `.cache/photos/ceiling.jpg` (Sagrada Família vault, 16:9), `batllo.jpg` (Casa Batlló facade) and `chimneys.jpg` (the roof chimneys): three photos you place there by hand.
- `.cache/app/` and `.cache/live/`: the app recording, rebuilt by `record-app.sh`.

The rendered file contains all of them, so it stays local too.
