# Pi Rune film: animatic

A personal film of about 80 seconds about what the app is for: it does the waiting, so the time goes back to you and your craft. This folder holds the timed animatic.

## Direction

- **Canvas:** one flat grey canvas for the whole film, one centred window that changes shape with each scene. Every scene eases in from the canvas and back out to it.
- **Voice:** Pep Guardiola, in Catalan, from his speech at the Parlament de Catalunya on 8 September 2011. Three passages about loving your craft and getting to work.
- **Words on screen:** when he speaks, his words in English, typed as he says them: yellow subtitles on footage, large black type on white. When he is silent, a few lines of ours. Nothing is typed over the app.
- **Music:** "Staring at the Night Sky" (Mixkit), a slow sustained piece close to the reference film's score. It runs under everything, dips while he speaks, and scene cuts snap to its pulse.
- **Look:** type and base colours follow `docs/index.html`. Shapes and colours come from Barcelona: the Eixample's cut-corner blocks, the four tiled chimneys on the Casa Batlló roof, the sunbursts of the Sagrada Família vault. The palette is bone and sandstone, the chimneys' rose and grey, a little terracotta and one sage.
- **The app:** shown in its dark theme, for contrast with the canvas.

## Flow

Three passages of the speech, so the music has room; the rest is music and typing.

| Scene | Window | Words |
|---|---|---|
| Opening | Live: the chef's close-up from The Bear | he says: "I only claim one thing." |
| | Live: flour falling in slow motion on a round of dough (the cut lands on "Estimo") | he says: "I love my craft. I have a passion for it." |
| | Live: hands closing around a pot on the wheel | he says: "Believe me, I adore it." |
| Waiting | White card fills with everything we wait on, then cuts clean | ours: "Subtract the waiting." |
| Pillars | The four Casa Batlló chimneys: the mark, Rust, your pi, your sessions | ours: "What is left is time to create." |
| Grid | The Eixample from above: one block, one session; the pull-back shows 39, each taking a tile colour and a sunburst as it finishes. One block stays open: "Time to create." | he says: "Everyone. Doctors, bakers, schoolteachers, bricklayers, like my father." |
| Eixample | Live: a few real Eixample blocks from straight above, close (the cut lands on "qualsevol persona") | he says: "Everyone has a moment in their craft." |
| The app | Recorded, dark: close on the prompt, then the whole window at work | none |
| Features | Drawn, dark: sessions with subsessions, the agents' inbox, a diff being typed, `pi --session` in the terminal | none |
| Cards | Casa Batlló facade, the chimneys, the mark | none |
| Vows | "I will not…" | ours: "I will create." |
| Vault | Looking up into the Sagrada Família vault | he says: "And never forget: if we get up early, really early, early, early," |
| White | (the cut lands on "i no hi ha retrets") | he says: "with no blame, no excuses, and we get to work," |
| Barcelona | Live: the Eixample grid from straight above, wide (the cut lands on "som un país imparable") | he says: "we are unstoppable. Believe me, we are unstoppable." |
| End | White card, then the mark, then fade out | ours: "Create. And keep creating." |

Scene times are computed in `animatic.html` (`window.SCENES`), since cuts snap to the music.

The inbox, sessions, review and terminal scenes are drawn for the film in the app's dark colours; they are not recordings. The inbox in particular shows something the app does not have as a screen today.

## Build

```sh
video/record-app.sh           # records the app's scripted demo (dark) and cuts the two app shots
video/footage.sh              # downloads the live shots and cuts them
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
- `.cache/music/` and `.cache/footage/`: the score and four live shots from Mixkit under its free licence (personal use), and the opening shot, which is from The Bear by way of the reference film.
- `.cache/photos/ceiling.jpg` (Sagrada Família vault, 16:9), `batllo.jpg` (Casa Batlló facade) and `chimneys.jpg` (the roof chimneys): three photos you place there by hand.
- `.cache/app/` and `.cache/live/`: the app recording, rebuilt by `record-app.sh`.

The rendered file contains all of them, so it stays local too.
