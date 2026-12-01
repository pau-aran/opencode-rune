// Prints the endpoints and event types seen in contract/capture/*.jsonl, with the scenarios that
// hit each, as Markdown tables: the raw inventory behind contract/endpoints.md.
// Usage: bun tools/summarize-capture.ts [contract/capture]
import { readdirSync, readFileSync } from "node:fs"
import { basename, join } from "node:path"

const dir = process.argv[2] ?? "contract/capture"
const ORDER = ["boot", "project", "session", "interrupt", "model", "workspace"]

type Line = {
  kind: string
  method?: string
  path?: string
  query?: Record<string, string>
  status?: number
  contentType?: string | null
  frame?: { type?: string }
}

// Session, message, PTY and other ids become placeholders; a file path after fs/read becomes {path}.
function route(path: string) {
  return path
    .replace(/\/(ses|msg|prt|pty_persistent|pty|job|wrk)_[A-Za-z0-9]+/g, (_, p) => `/{${p}ID}`)
    .replace(/^(\/api\/fs\/read)\/.+$/, "$1/{path}")
    .replace(/\/[0-9a-f]{40}(?=\/|$)/g, "/{projectID}")
}

const endpoints = new Map<string, { scenarios: Set<string>; statuses: Set<string>; queries: Set<string>; types: Set<string> }>()
const events = new Map<string, Set<string>>()

const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"))
for (const file of files) {
  const scenario = basename(file, ".jsonl")
  for (const raw of readFileSync(join(dir, file), "utf8").split("\n")) {
    if (!raw) continue
    const line = JSON.parse(raw) as Line
    if (line.kind === "http" || line.kind === "ws-open") {
      const key = `${line.kind === "ws-open" ? "WS" : line.method} ${route(line.path!)}`
      const entry = endpoints.get(key) ?? { scenarios: new Set(), statuses: new Set(), queries: new Set(), types: new Set() }
      entry.scenarios.add(scenario)
      if (line.status) entry.statuses.add(String(line.status))
      if (line.contentType) entry.types.add(line.contentType.split(";")[0]!)
      for (const q of Object.keys(line.query ?? {})) entry.queries.add(q)
      endpoints.set(key, entry)
    }
    if (line.kind === "sse" && line.frame?.type) {
      const seen = events.get(line.frame.type) ?? new Set()
      seen.add(scenario)
      events.set(line.frame.type, seen)
    }
  }
}

const sorted = (s: Set<string>) => [...s].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b) || a.localeCompare(b)).join(", ")

console.log("| Endpoint | Scenarios | Status | Content type | Query keys |\n|---|---|---|---|---|")
for (const [key, e] of [...endpoints].sort(([a], [b]) => a.split(" ")[1]!.localeCompare(b.split(" ")[1]!))) {
  console.log(`| \`${key}\` | ${sorted(e.scenarios)} | ${[...e.statuses].join(", ")} | ${[...e.types].join(", ")} | ${[...e.queries].join(", ")} |`)
}
console.log("\n| Event | Scenarios |\n|---|---|")
for (const [type, s] of [...events].sort(([a], [b]) => a.localeCompare(b))) console.log(`| \`${type}\` | ${sorted(s)} |`)
