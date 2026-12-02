#!/usr/bin/env node
// Renders animatic.html frame by frame into video/out/animatic.mp4.
//   node video/render.cjs                 full render
//   node video/render.cjs --still 12.5    one frame, to out/still-12.50.png
//   node video/render.cjs --mute          picture only
// Needs: playwright (chromium), ffmpeg, and video/.cache (record-app.sh, audio.sh, photos).
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const dir = __dirname;
const out = path.join(dir, "out");
const audio = path.join(dir, ".cache", "audio.wav");
const args = process.argv.slice(2);
const still = args.includes("--still") ? Number(args[args.indexOf("--still") + 1]) : null;
const mute = args.includes("--mute") || !fs.existsSync(audio);

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await page.goto("file://" + path.join(dir, "animatic.html"));
  await page.evaluate(() => document.fonts.ready);
  const { duration, fps } = await page.evaluate(() => ({ duration: window.DURATION, fps: window.FPS }));

  if (still !== null) {
    await page.evaluate((t) => window.seek(t), still);
    const file = path.join(out, `still-${still.toFixed(2)}.png`);
    await page.screenshot({ path: file });
    console.log(file);
    await browser.close();
    return;
  }

  const target = path.join(out, "animatic.mp4");
  const ff = spawn("ffmpeg", [
    "-v", "error", "-y",
    "-f", "image2pipe", "-framerate", String(fps), "-c:v", "mjpeg", "-i", "-",
    ...(mute ? [] : ["-i", audio]),
    "-c:v", "libx264", "-preset", "medium", "-crf", "17", "-pix_fmt", "yuv420p",
    ...(mute ? [] : ["-c:a", "aac", "-b:a", "160k", "-af", "apad"]),
    "-t", String(duration), "-movflags", "+faststart", target,
  ], { stdio: ["pipe", "inherit", "inherit"] });
  const done = new Promise((resolve, reject) => {
    ff.on("close", (code) => (code === 0 ? resolve() : reject(new Error("ffmpeg exited " + code))));
  });

  const frames = Math.round(duration * fps);
  for (let i = 0; i < frames; i++) {
    await page.evaluate((t) => window.seek(t), i / fps);
    const shot = await page.screenshot({ type: "jpeg", quality: 96 });
    if (!ff.stdin.write(shot)) await new Promise((r) => ff.stdin.once("drain", r));
    if (i % 150 === 0) console.log(`${(i / fps).toFixed(0)}s / ${duration}s`);
  }
  ff.stdin.end();
  await done;
  await browser.close();
  console.log(target);
})().catch((err) => { console.error(err); process.exit(1); });
