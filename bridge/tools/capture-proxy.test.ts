import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const upstream = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname
    if (path === "/api/event") {
      const frames = ['data: {"type":"server.connected","data":{}}\n\n', ": heartbeat\n\n"]
      return new Response(frames.join(""), { headers: { "content-type": "text/event-stream" } })
    }
    return Response.json({ data: { password: "hunter2", nested: [{ apiKey: "sk-1" }], name: "kept" } })
  },
})

const log = join(mkdtempSync(join(tmpdir(), "capture-proxy-")), "out.jsonl")
let proxy: Bun.Subprocess<"ignore", "pipe", "inherit">
let base = ""

beforeAll(async () => {
  proxy = Bun.spawn(["bun", join(import.meta.dir, "capture-proxy.ts"), "--out", log, "--port", "0", "--upstream", upstream.url.href], {
    stdout: "pipe",
  })
  const reader = proxy.stdout.getReader()
  const { value } = await reader.read()
  base = new TextDecoder().decode(value).match(/http:\/\/127\.0\.0\.1:\d+/)![0]
  reader.releaseLock()
})

afterAll(() => {
  proxy.kill()
  upstream.stop(true)
})

const lines = () =>
  readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))

test("forwards the response unchanged but logs credentials redacted", async () => {
  const res = await fetch(`${base}/api/session?limit=1`, { headers: { authorization: "Basic b3BlbmNvZGU6eA==" } })
  expect(((await res.json()) as { data: { password: string } }).data.password).toBe("hunter2")

  const entry = lines().find((l) => l.path === "/api/session")
  expect(entry.query).toEqual({ limit: "1" })
  expect(entry.reqHeaders.authorization).toBe("[redacted]")
  expect(entry.resBody.data).toEqual({ password: "[redacted]", nested: [{ apiKey: "[redacted]" }], name: "kept" })
  expect(readFileSync(log, "utf8")).not.toContain("hunter2")
})

test("logs each SSE frame and comment as its own line", async () => {
  const body = await (await fetch(`${base}/api/event`)).text()
  expect(body).toContain("server.connected")

  const sse = lines().filter((l) => l.kind === "sse")
  expect(sse.map((l) => l.frame?.type ?? l.raw)).toEqual(["server.connected", ": heartbeat"])
})
