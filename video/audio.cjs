#!/usr/bin/env node
// Builds the film's sound into video/.cache/audio.wav: the score under the
// whole film, and Guardiola's passages placed exactly where animatic.html
// types them (it reads the clip times from the page, so the two cannot drift).
// The music dips while he speaks and fades in and out with the picture.
// Needs: playwright (chromium), curl, ffmpeg.
const { chromium } = require("playwright");
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const dir = __dirname;
const speech = path.join(dir, ".cache", "speech", "guardiola.mp4");
// TV3, 3cat.cat video 3678250: the speech at the Parlament, 8 September 2011.
const speechUrl = "https://mp4-down-high-int.3catvideos.cat/6/2/1315507962526.mp4";

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto("file://" + path.join(dir, "animatic.html"));
  const { clips, duration, music } = await page.evaluate(() => ({
    clips: Object.values(window.CLIPS), duration: window.DURATION, music: window.MUSIC.file,
  }));
  await browser.close();

  fs.mkdirSync(path.dirname(speech), { recursive: true });
  if (!fs.existsSync(speech)) execFileSync("curl", ["-sS", "-A", "Mozilla/5.0", "-o", speech, speechUrl]);

  const parts = clips.map((c, i) => {
    const len = c.to - c.from;
    return `[0:a]atrim=${c.from}:${c.to},asetpts=PTS-STARTPTS,highpass=f=90,` +
      `afade=t=in:d=0.08,afade=t=out:st=${(len - 0.18).toFixed(3)}:d=0.18,adelay=${Math.round(c.at * 1000)}:all=1[c${i}]`;
  });
  const filter = [
    ...parts,
    `${clips.map((_, i) => `[c${i}]`).join("")}amix=inputs=${clips.length}:normalize=0,` +
      `acompressor=threshold=-22dB:ratio=3:attack=15:release=200:makeup=5,apad=whole_dur=${duration},asplit[voice][key]`,
    `[1:a]atrim=0:${duration},afade=t=in:d=2,afade=t=out:st=${(duration - 5).toFixed(2)}:d=5,volume=0.9[score]`,
    `[score][key]sidechaincompress=threshold=0.02:ratio=5:attack=120:release=900[under]`,
    `[under][voice]amix=inputs=2:normalize=0,alimiter=limit=0.92[out]`,
  ].join(";");
  const out = path.join(dir, ".cache", "audio.wav");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-i", speech, "-i", path.join(dir, music),
    "-filter_complex", filter, "-map", "[out]", "-ac", "2", "-ar", "48000", "-t", String(duration), out], { stdio: "inherit" });
  console.log(out);
})().catch((err) => { console.error(err); process.exit(1); });
