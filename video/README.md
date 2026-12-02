# Pi Rune film: animatic

A personal 76-second film about what the app is for: it does the waiting, so the time goes back to you and your craft. This folder holds the timed animatic.

## Direction

- **Canvas:** one flat grey canvas for the whole film, one centred window that changes shape with each scene, hard cuts.
- **Voice:** Pep Guardiola, in Catalan, from his speech at the Parlament de Catalunya on 8 September 2011. Six passages about loving your craft and getting to work; the picture is cut to his words.
- **Words on screen:** typed, a character at a time. They are ours and answer what he says.
- **Look:** type and base colours follow `docs/index.html`. Shapes and colours come from Barcelona: the Eixample's cut-corner blocks, the four tiled chimneys on the Casa Batlló roof, the sunbursts of the Sagrada Família vault. The palette is bone and sandstone, the chimneys' rose and grey, a little terracotta and one sage.
- **The app:** shown in its dark theme, for contrast with the canvas.

## Flow

| Time | Window | He says (Catalan) | Typed |
|---|---|---|---|
| 0.0–9.0 | White card | "Jo només tinc una cosa que m'imputo. Estimo el meu ofici. Tinc passió pel meu ofici, creieu-me, l'adoro." | "You started because you love the craft." |
| 9.0–15.6 | White card filling with everything we wait on, then cut clean | "He après que els retrets i les excuses no serveixen absolutament per res." | "waiting on the build…" then "Subtract the waiting." |
| 15.6–20.0 | The four Casa Batlló chimneys, one each for the mark, Rust, your pi, your sessions | "…la passió que sento pel meu ofici, que imagino que és la mateixa que tenen vostès en les seves professions…" | "What is left is time to create." |
| 20.0–28.6 | The Eixample from above: we start inside one block, one session; the pull-back shows 39, numbered with the digits of π, each taking a tile colour and a sunburst as it finishes. One block stays open. | "…metgesses, forners, professors d'escola, paletes com era el meu pare…" | in the open block: "Time to create." |
| 28.6–36.6 | The app, recorded: close on the prompt being typed, then the whole window at work | "…i jo reivindico l'amor per aquest ofici." | (the prompt, typed in the app) |
| 36.6–40.2 | Sessions (drawn): one starts, two subsessions nest under it, all finish | "Al final, tot es redueix a instants…" | the new session's title |
| 40.2–45.6 | Inbox (drawn): the agents write to each other; the last message is for you | "…sempre hi ha un moment que ens fa joia." | each message |
| 45.6–49.4 | Review (drawn): the new lines typed into a split diff | | the code |
| 49.4–53.0 | Terminal (drawn): the same session from the shell | | `pi --session …` |
| 53.0–56.4 | Four portrait cards: Eixample plan, Casa Batlló facade, the chimneys, the mark | | |
| 56.4–61.6 | Vows, then the manifesto page for a second | "Jo només vull fer el meu ofici, que tant estimo, el millor possible." | "I will not… / I will create." |
| 61.6–67.2 | Looking up into the Sagrada Família vault | "I no oblideu mai que si ens aixequem ben d'hora, ben d'hora, ben d'hora…" | subtitle: "If we get up early. Really early." |
| 67.2–76.5 | White card, then the mark | "…i no hi ha retrets, no hi ha excuses, i ens posem a pencar, som un país imparable. Creieu-me que som imparables." | "Create. And keep creating." |

The inbox, sessions, review and terminal scenes are drawn for the film in the app's dark colours; they are not recordings. The inbox in particular shows something the app does not have as a screen today.

## Build

```sh
video/record-app.sh           # records the app's scripted demo (dark) and cuts the two app shots
video/audio.sh                # downloads the speech and builds .cache/audio.wav
node video/render.cjs         # writes video/out/animatic.mp4
node video/render.cjs --still 12.5
node video/render.cjs --mute
```

- `record-app.sh` needs a built `opencode-desktop` (`BIN=…`, default `target/dev-fast/opencode-desktop`) and a GPU or a software Vulkan driver. It runs `--scene demo` offscreen with `--video`.
- `render.cjs` needs `ffmpeg` and Playwright's Chromium.
- Open `animatic.html` in a browser to play the picture live (space pauses, arrows scrub).
- Scene lengths in `animatic.html` and clip times in `audio.sh` are cut to each other: change one and move the other.

## Not in git

`.cache/` and `out/` are ignored, because the borrowed material is not ours to publish:

- `.cache/speech/` and `.cache/audio.wav`: TV3's recording of the speech (3cat.cat video 3678250).
- `.cache/photos/ceiling.jpg` (Sagrada Família vault, 16:9), `batllo.jpg` (Casa Batlló facade) and `chimneys.jpg` (the roof chimneys): three photos you place there by hand.
- `.cache/app/` and `.cache/live/`: the app recording, rebuilt by `record-app.sh`.

The rendered file contains all of them, so it stays local too.
