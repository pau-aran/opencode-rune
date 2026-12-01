import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { runGit } from "./git";

function liveGitChildren(): number {
  const out = Bun.spawnSync(["ps", "--ppid", String(process.pid), "-o", "comm="]).stdout.toString();
  return out.split("\n").filter((name) => name.trim() === "git").length;
}

describe("runGit", () => {
  test.skipIf(process.platform === "win32")("runs at most eight git processes at once and awaits every one", async () => {
    let peak = 0;
    const sampler = setInterval(() => { peak = Math.max(peak, liveGitChildren()); }, 20);
    const results = await Promise.all(
      Array.from({ length: 24 }, () => runGit(tmpdir(), ["-c", "alias.hold=!sleep 0.2", "hold"])),
    );
    clearInterval(sampler);

    expect(results.every((result) => result.ok)).toBe(true);
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(8);
    expect(liveGitChildren()).toBe(0);
  });
});
