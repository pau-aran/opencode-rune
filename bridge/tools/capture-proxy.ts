// Logging reverse proxy: Rune -> this proxy -> a real OpenCode server.
// Appends one JSON line per HTTP exchange, per SSE frame and per WebSocket message. `ms` is when
// the line was written (an HTTP line: when its response arrived); `reqMs` is when a request came in.
// Usage: bun tools/capture-proxy.ts --out contract/capture/boot.jsonl [--port 4321] [--upstream http://127.0.0.1:4320]
import { appendFileSync, mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { parseArgs } from "node:util"
import type { ServerWebSocket } from "bun"

const { values } = parseArgs({
  options: {
    out: { type: "string" },
    port: { type: "string", default: "4321" },
    upstream: { type: "string", default: "http://127.0.0.1:4320" },
  },
})
if (!values.out) throw new Error("--out <file.jsonl> is required")
const out = values.out
const upstream = new URL(values.upstream)
mkdirSync(dirname(out), { recursive: true })

const started = performance.now()
const BODY_LIMIT = 256 * 1024
const SECRET_KEY = /^(password|secret|token|api[-_]?key|authorization|access[-_]?token|refresh[-_]?token|credentials?|key)$/i
const SECRET_HEADERS = new Set(["authorization", "proxy-authorization", "cookie", "set-cookie"])
let nextId = 1

function log(entry: Record<string, unknown>) {
  const line = { t: new Date().toISOString(), ms: Math.round(performance.now() - started), ...entry }
  appendFileSync(out, JSON.stringify(line) + "\n")
}

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact)
  if (value === null || typeof value !== "object") return value
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) && typeof v === "string" ? "[redacted]" : redact(v)]),
  )
}

// JSON bodies are logged parsed (and redacted), text as a string, binary as its size.
function bodyForLog(bytes: Uint8Array, contentType: string | null): unknown {
  if (bytes.length === 0) return undefined
  const textual = !contentType || /json|text|xml|javascript|x-www-form-urlencoded/.test(contentType)
  if (!textual) return { binary: bytes.length }
  const text = new TextDecoder().decode(bytes.length > BODY_LIMIT ? bytes.subarray(0, BODY_LIMIT) : bytes)
  if (bytes.length > BODY_LIMIT) return { truncated: bytes.length, text }
  try {
    return redact(JSON.parse(text))
  } catch {
    return text
  }
}

function headersForLog(headers: Headers) {
  return Object.fromEntries([...headers].map(([k, v]) => [k, SECRET_HEADERS.has(k) ? "[redacted]" : v]))
}

function queryForLog(url: URL) {
  return url.search ? Object.fromEntries(url.searchParams) : undefined
}

// Splits an SSE byte stream into frames and logs each, passing every byte through unchanged.
function sseTap(id: number, path: string) {
  const decoder = new TextDecoder()
  let buffer = ""
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      controller.enqueue(chunk)
      buffer += decoder.decode(chunk, { stream: true }).replace(/\r\n/g, "\n")
      let end = buffer.indexOf("\n\n")
      while (end !== -1) {
        logFrame(id, path, buffer.slice(0, end))
        buffer = buffer.slice(end + 2)
        end = buffer.indexOf("\n\n")
      }
    },
    flush() {
      if (buffer.trim()) logFrame(id, path, buffer)
      log({ kind: "sse-end", id, path })
    },
  })
}

function logFrame(id: number, path: string, raw: string) {
  const data = raw
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).replace(/^ /, ""))
    .join("\n")
  if (!data) return log({ kind: "sse", id, path, raw })
  try {
    log({ kind: "sse", id, path, frame: redact(JSON.parse(data)) })
  } catch {
    log({ kind: "sse", id, path, raw })
  }
}

type Socket = { id: number; path: string; target: string; protocols: string[]; up: WebSocket; pending: (string | Buffer)[] }

function wsData(message: string | ArrayBuffer | Uint8Array | Buffer) {
  if (typeof message === "string") return { text: message.length > BODY_LIMIT ? message.slice(0, BODY_LIMIT) : message }
  const bytes = message instanceof ArrayBuffer ? new Uint8Array(message) : message
  return { binary: bytes.byteLength, base64: Buffer.from(bytes.subarray(0, 4096)).toString("base64") }
}

const server = Bun.serve<Socket>({
  hostname: "127.0.0.1",
  port: Number(values.port),
  idleTimeout: 0,
  async fetch(req, srv) {
    const id = nextId++
    const reqMs = Math.round(performance.now() - started)
    const url = new URL(req.url)
    const target = new URL(url.pathname + url.search, upstream)
    const reqHeaders = headersForLog(req.headers)

    if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
      log({ kind: "ws-open", id, method: req.method, path: url.pathname, query: queryForLog(url), reqHeaders })
      target.protocol = upstream.protocol === "https:" ? "wss:" : "ws:"
      const protocols = (req.headers.get("sec-websocket-protocol") ?? "").split(",").map((p) => p.trim()).filter(Boolean)
      const auth = req.headers.get("authorization")
      // Made before the upgrade: Bun may run `open` before `upgrade` returns.
      const up = new WebSocket(target.href, { protocols, headers: auth ? { authorization: auth } : {} } as never)
      const data: Socket = { id, path: url.pathname, target: target.href, protocols, up, pending: [] }
      if (srv.upgrade(req, { data, headers: protocols[0] ? { "sec-websocket-protocol": protocols[0] } : undefined })) return undefined
      up.close()
      return new Response("upgrade failed", { status: 500 })
    }

    const reqBytes = new Uint8Array(await req.arrayBuffer())
    const headers = new Headers(req.headers)
    headers.delete("accept-encoding")
    headers.delete("host")
    let res: Response
    try {
      res = await fetch(target, {
        method: req.method,
        headers,
        body: reqBytes.length ? reqBytes : undefined,
        redirect: "manual",
        decompress: true,
      })
    } catch (error) {
      log({ kind: "http", id, reqMs, method: req.method, path: url.pathname, query: queryForLog(url), reqHeaders, error: String(error) })
      return Response.json({ _tag: "ProxyError", message: String(error) }, { status: 502 })
    }

    const contentType = res.headers.get("content-type")
    const resHeaders = new Headers(res.headers)
    resHeaders.delete("content-encoding")
    resHeaders.delete("content-length")
    const entry = {
      kind: "http",
      id,
      reqMs,
      method: req.method,
      path: url.pathname,
      query: queryForLog(url),
      reqHeaders,
      reqBody: bodyForLog(reqBytes, req.headers.get("content-type")),
      status: res.status,
      contentType,
      resHeaders: headersForLog(res.headers),
    }

    if (contentType?.includes("text/event-stream") && res.body) {
      log({ ...entry, streaming: true })
      return new Response(res.body.pipeThrough(sseTap(id, url.pathname)), { status: res.status, headers: resHeaders })
    }

    const resBytes = new Uint8Array(await res.arrayBuffer())
    log({ ...entry, resBody: bodyForLog(resBytes, contentType) })
    return new Response(resBytes, { status: res.status, headers: resHeaders })
  },
  websocket: {
    open(ws: ServerWebSocket<Socket>) {
      const up = ws.data.up
      up.binaryType = "arraybuffer"
      const flush = () => {
        log({ kind: "ws-up", id: ws.data.id, path: ws.data.path })
        for (const m of ws.data.pending) up.send(m)
        ws.data.pending = []
      }
      if (up.readyState === WebSocket.OPEN) flush()
      else up.onopen = flush
      up.onmessage = (e) => {
        log({ kind: "ws", id: ws.data.id, path: ws.data.path, dir: "server", ...wsData(e.data as string | ArrayBuffer) })
        ws.send(typeof e.data === "string" ? e.data : new Uint8Array(e.data as ArrayBuffer))
      }
      up.onclose = (e) => {
        log({ kind: "ws-close", id: ws.data.id, path: ws.data.path, by: "server", code: e.code, reason: e.reason })
        ws.close(e.code === 1005 || e.code === 1006 ? 1000 : e.code, e.reason)
      }
      up.onerror = () => log({ kind: "ws-error", id: ws.data.id, path: ws.data.path })
    },
    message(ws, message) {
      log({ kind: "ws", id: ws.data.id, path: ws.data.path, dir: "client", ...wsData(message) })
      const up = ws.data.up
      if (up.readyState === WebSocket.OPEN) up.send(message)
      else ws.data.pending.push(message)
    },
    close(ws, code, reason) {
      log({ kind: "ws-close", id: ws.data.id, path: ws.data.path, by: "client", code, reason })
      ws.data.up.close()
    },
  },
})

console.log(`capture-proxy ${server.url} -> ${upstream.href}, logging to ${out}`)
