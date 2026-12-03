import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { EventBus } from "../events";
import type { components } from "../opencode-api";
import { resolveRealDirectory } from "./git";
import { defaultShellCommand, type ShellPreference } from "./shell";

type Schemas = components["schemas"];
export type PersistentPtyInfo = Schemas["PersistentPty.Info"];
export type PersistentPtySnapshot = Schemas["PersistentPty.Snapshot"];
export type PersistentPtyCreateInput = Schemas["PersistentPty.CreateInput"];
export type PersistentPtyUpdateInput = Schemas["PersistentPty.UpdateInput"];

const MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const MAX_CHECKPOINT_BYTES = 64 * 1024;
const TICKET_TTL_MS = 60_000;

export interface PtySocketData {
  ptyID: string;
  attachmentID: string;
  cursor: number;
  observer: boolean;
  takeover: boolean;
}

interface PtyClient {
  ws: Bun.ServerWebSocket<PtySocketData>;
  attachmentID: string;
  observer: boolean;
}

interface ManagedPty {
  id: string;
  sessionID: string;
  title: string;
  defaultTitle: string;
  userTitle: string | null;
  command: string;
  args: string[];
  cwd: string;
  status: "running" | "exited";
  pid: number;
  exitCode?: number;
  foregroundProcess: string | null;
  cols: number;
  rows: number;
  proc: Bun.Subprocess;
  buffer: OutputBuffer;
  clients: Set<PtyClient>;
  controller?: string;
  generation: number;
}

interface TicketRecord {
  ptyID: string;
  expiresAt: number;
}

/** Manages persistent PTY sessions backed by `Bun.Terminal` (POSIX PTY / Windows ConPTY). */
export class PersistentPtyManager {
  private ptys = new Map<string, ManagedPty>();
  private tickets = new Map<string, TicketRecord>();
  private exiting = new Set<Promise<unknown>>();
  private counter = 0;

  constructor(
    private events: EventBus,
    private shell?: ShellPreference,
  ) {}

  /** List all persistent PTYs belonging to `sessionID`. */
  listForSession(sessionID: string): PersistentPtyInfo[] {
    const out: PersistentPtyInfo[] = [];
    for (const pty of this.ptys.values()) {
      if (pty.sessionID === sessionID) out.push(toInfo(pty));
    }
    return out;
  }

  /** Return metadata for one persistent PTY, or `undefined` if unknown. */
  get(ptyID: string): PersistentPtyInfo | undefined {
    const pty = this.ptys.get(ptyID);
    return pty ? toInfo(pty) : undefined;
  }

  /** Spawn a new persistent PTY attached to `sessionID`. */
  async create(sessionID: string, input: PersistentPtyCreateInput): Promise<PersistentPtyInfo> {
    const command = input.command?.trim() || (await defaultShellCommand(this.shell?.get()));
    const args = input.args ?? [];
    const cwd = await resolveRealDirectory(input.cwd?.trim() || process.cwd());
    const cols = Math.max(1, input.size?.cols ?? 80);
    const rows = Math.max(1, input.size?.rows ?? 24);
    const id = `pty_persistent_${Date.now()}${++this.counter}`;
    const defaultTitle = input.title || "Terminal";
    const buffer = new OutputBuffer(MAX_BUFFER_BYTES);

    let managed: ManagedPty | undefined;
    const proc = Bun.spawn([command, ...args], {
      cwd,
      env: {
        ...process.env,
        TERM: "xterm-256color",
        COLORTERM: "truecolor",
        ...input.env,
      },
      terminal: {
        cols,
        rows,
        name: "xterm-256color",
        data(_terminal, chunk) {
          const copy = new Uint8Array(chunk);
          buffer.append(copy);
          if (!managed) return;
          for (const client of managed.clients) {
            client.ws.sendBinary(copy);
          }
        },
      },
    });

    managed = {
      id,
      sessionID,
      title: defaultTitle,
      defaultTitle,
      userTitle: null,
      command,
      args,
      cwd,
      status: "running",
      pid: proc.pid,
      foregroundProcess: basename(command),
      cols,
      rows,
      proc,
      buffer,
      clients: new Set(),
      generation: 0,
    };
    this.ptys.set(id, managed);

    void proc.exited.then((code) => {
      if (!managed || managed.status === "exited") return;
      managed.status = "exited";
      managed.exitCode = code;
      managed.foregroundProcess = null;
      const msg = JSON.stringify({ type: "exited", exitCode: code });
      for (const client of managed.clients) client.ws.sendText(msg);
      safeCloseTerminal(managed.proc.terminal);
      if (this.ptys.has(id)) {
        this.events.publish("persistent-pty.updated", { sessionID, terminal: toInfo(managed) });
      }
    });

    const info = toInfo(managed);
    this.events.publish("persistent-pty.added", { sessionID, terminal: info });
    return info;
  }

  /** Rename and/or resize an existing persistent PTY. */
  update(ptyID: string, input: PersistentPtyUpdateInput): PersistentPtyInfo | undefined {
    const pty = this.ptys.get(ptyID);
    if (!pty) return undefined;

    let titleChanged = false;
    if ("title" in input) {
      if (input.title === null) {
        pty.userTitle = null;
        pty.title = pty.defaultTitle;
      } else if (typeof input.title === "string") {
        pty.userTitle = input.title;
        pty.title = input.title;
      }
      titleChanged = true;
    }

    if (input.size) {
      this.applyResize(pty, input.size.cols, input.size.rows);
    }

    const info = toInfo(pty);
    if (titleChanged) {
      const frame = JSON.stringify({ type: "title_changed", title: pty.title });
      for (const client of pty.clients) client.ws.sendText(frame);
      this.events.publish("persistent-pty.updated", { sessionID: pty.sessionID, terminal: info });
    }
    return info;
  }

  /** Terminate the shell subprocess, detach sockets, and forget `ptyID`. */
  remove(ptyID: string): boolean {
    const pty = this.ptys.get(ptyID);
    if (!pty) return false;
    this.ptys.delete(ptyID);
    this.terminate(pty, true);
    this.events.publish("persistent-pty.removed", { sessionID: pty.sessionID, ptyID });
    return true;
  }

  /** Return the current snapshot used by Rune to restore the terminal screen before attaching. */
  snapshot(ptyID: string): PersistentPtySnapshot | undefined {
    const pty = this.ptys.get(ptyID);
    if (!pty) return undefined;
    const rawTail = pty.buffer.tailBytes(MAX_CHECKPOINT_BYTES);
    const text = stripAnsi(new TextDecoder().decode(rawTail)).trim();
    return {
      info: toInfo(pty),
      text,
      checkpoint: Buffer.from(rawTail).toString("base64"),
      cursor: { x: 0, y: 0 },
    };
  }

  /** Mint a single-use WebSocket connect ticket valid for 60 seconds. */
  createConnectToken(ptyID: string): { ticket: string; expires_in: number } | undefined {
    if (!this.ptys.has(ptyID)) return undefined;
    this.pruneTickets();
    const ticket = randomUUID();
    this.tickets.set(ticket, { ptyID, expiresAt: Date.now() + TICKET_TTL_MS });
    return { ticket, expires_in: TICKET_TTL_MS / 1000 };
  }

  /** Validate and consume a single-use connect ticket for `ptyID`. */
  consumeTicket(ptyID: string, ticket: string | null): boolean {
    if (!ticket) return false;
    this.pruneTickets();
    const entry = this.tickets.get(ticket);
    if (!entry || entry.ptyID !== ptyID || entry.expiresAt <= Date.now()) return false;
    this.tickets.delete(ticket);
    return true;
  }

  /** Bun WebSocket lifecycle handler for `/api/experimental/persistent-pty/:ptyID/connect`. */
  readonly websocket: Bun.WebSocketHandler<PtySocketData> = {
    open: (ws) => this.handleOpen(ws),
    message: (ws, message) => this.handleMessage(ws, message),
    close: (ws) => this.handleClose(ws),
  };

  /** Terminate every live PTY process and wait briefly for exit so handles (e.g. Windows cwd) release. */
  async closeAll(): Promise<void> {
    for (const pty of this.ptys.values()) {
      this.terminate(pty, false);
    }
    this.ptys.clear();
    this.tickets.clear();
    if (this.exiting.size > 0) {
      await Promise.race([Promise.all([...this.exiting]), Bun.sleep(2000)]);
    }
  }

  private handleOpen(ws: Bun.ServerWebSocket<PtySocketData>): void {
    const { ptyID, attachmentID, cursor, observer, takeover } = ws.data;
    const pty = this.ptys.get(ptyID);
    if (!pty) {
      ws.close(4404, "Terminal not found");
      return;
    }

    const client: PtyClient = { ws, attachmentID, observer };
    pty.clients.add(client);

    let becameController = false;
    if (!observer && (takeover || !pty.controller)) {
      pty.controller = attachmentID;
      pty.generation += 1;
      becameController = true;
    }

    const role = !observer && pty.controller === attachmentID ? "controller" : "observer";
    const availableOffset = pty.buffer.head;
    const endOffset = pty.buffer.tail;
    const startOffset = Math.max(cursor, availableOffset);
    const truncated = cursor < availableOffset;

    ws.sendText(JSON.stringify({
      type: "attached",
      attachmentID,
      inputProtocol: 1,
      info: toInfo(pty),
      role,
      generation: pty.generation,
      replay: {
        requestedOffset: cursor,
        availableOffset,
        endOffset,
        truncated,
      },
    }));

    const replayBytes = pty.buffer.sliceFrom(startOffset);
    if (replayBytes.length > 0) ws.sendBinary(replayBytes);
    ws.sendText(JSON.stringify({ type: "replay_complete", endOffset }));

    if (becameController) {
      this.broadcastController(pty);
    }
    if (pty.status === "exited") {
      ws.sendText(JSON.stringify({ type: "exited", exitCode: pty.exitCode ?? 0 }));
    }
  }

  private handleMessage(ws: Bun.ServerWebSocket<PtySocketData>, message: string | Buffer<ArrayBuffer>): void {
    const pty = this.ptys.get(ws.data.ptyID);
    if (!pty) return;
    if (typeof message === "string") return;
    const bytes = new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
    if (bytes.length < 5) return;

    const kind = bytes[0]!;
    const cols = (bytes[1]! << 8) | bytes[2]!;
    const rows = (bytes[3]! << 8) | bytes[4]!;
    const payload = bytes.subarray(5);

    if (!ws.data.observer && pty.controller !== ws.data.attachmentID) {
      pty.controller = ws.data.attachmentID;
      pty.generation += 1;
      this.broadcastController(pty);
    }
    if (pty.controller !== ws.data.attachmentID) return;

    if (cols > 0 && rows > 0 && (cols !== pty.cols || rows !== pty.rows)) {
      this.applyResize(pty, cols, rows);
    }
    if (kind === 1 && payload.length > 0 && pty.status === "running") {
      try {
        pty.proc.terminal?.write(payload);
      } catch {
        // Ignore writes racing with subprocess exit.
      }
    }
  }

  private handleClose(ws: Bun.ServerWebSocket<PtySocketData>): void {
    const pty = this.ptys.get(ws.data.ptyID);
    if (!pty) return;
    for (const client of pty.clients) {
      if (client.ws === ws) {
        pty.clients.delete(client);
        break;
      }
    }
    if (pty.controller === ws.data.attachmentID) {
      pty.controller = undefined;
    }
  }

  private applyResize(pty: ManagedPty, cols: number, rows: number): void {
    const nextCols = Math.max(1, cols);
    const nextRows = Math.max(1, rows);
    pty.cols = nextCols;
    pty.rows = nextRows;
    if (pty.status === "running") {
      try {
        pty.proc.terminal?.resize(nextCols, nextRows);
      } catch {
        // Ignore resize errors if the terminal already closed.
      }
    }
    const checkpoint = Buffer.from(pty.buffer.tailBytes(MAX_CHECKPOINT_BYTES)).toString("base64");
    const msg = JSON.stringify({
      type: "resized",
      cols: nextCols,
      rows: nextRows,
      generation: pty.generation,
      checkpoint,
    });
    for (const client of pty.clients) client.ws.sendText(msg);
  }

  private broadcastController(pty: ManagedPty): void {
    if (!pty.controller) return;
    const msg = JSON.stringify({
      type: "controller_changed",
      attachmentID: pty.controller,
      generation: pty.generation,
    });
    for (const client of pty.clients) client.ws.sendText(msg);
  }

  private terminate(pty: ManagedPty, notifyClose: boolean): void {
    const done = pty.proc.exited.catch(() => {}).finally(() => {
      this.exiting.delete(done);
    });
    this.exiting.add(done);
    // Kill child before closing terminal so Windows ConPTY teardown does not block.
    if (pty.status === "running") {
      try {
        pty.proc.kill();
      } catch {
        // Already exited.
      }
    }
    safeCloseTerminal(pty.proc.terminal);
    for (const client of pty.clients) {
      try {
        client.ws.close(notifyClose ? 4404 : 1001, "Terminal closed");
      } catch {
        // Already closed.
      }
    }
    pty.clients.clear();
  }

  private pruneTickets(): void {
    const now = Date.now();
    for (const [key, record] of this.tickets) {
      if (record.expiresAt <= now) this.tickets.delete(key);
    }
  }
}

class OutputBuffer {
  private chunks: Uint8Array[] = [];
  private size = 0;
  head = 0;
  tail = 0;

  constructor(private maxBytes: number) {}

  append(chunk: Uint8Array): void {
    if (chunk.length === 0) return;
    this.chunks.push(chunk);
    this.size += chunk.length;
    this.tail += chunk.length;

    while (this.size > this.maxBytes && this.chunks.length > 0) {
      const overflow = this.size - this.maxBytes;
      const first = this.chunks[0]!;
      if (first.length <= overflow) {
        this.chunks.shift();
        this.size -= first.length;
        this.head += first.length;
      } else {
        this.chunks[0] = first.subarray(overflow);
        this.size -= overflow;
        this.head += overflow;
      }
    }
  }

  sliceFrom(offset: number): Uint8Array {
    const start = Math.max(offset, this.head);
    const total = this.tail - start;
    if (total <= 0) return new Uint8Array(0);
    const out = new Uint8Array(total);
    let skip = start - this.head;
    let written = 0;
    for (const chunk of this.chunks) {
      if (skip >= chunk.length) {
        skip -= chunk.length;
        continue;
      }
      const slice = skip > 0 ? chunk.subarray(skip) : chunk;
      skip = 0;
      out.set(slice, written);
      written += slice.length;
    }
    return out;
  }

  tailBytes(maxBytes: number): Uint8Array {
    return this.sliceFrom(Math.max(this.head, this.tail - maxBytes));
  }
}

function toInfo(pty: ManagedPty): PersistentPtyInfo {
  return {
    id: pty.id,
    title: pty.title,
    command: pty.command,
    args: pty.args,
    cwd: pty.cwd,
    status: pty.status,
    pid: pty.pid,
    ...(pty.exitCode !== undefined ? { exitCode: pty.exitCode } : {}),
    sessionID: pty.sessionID,
    userTitle: pty.userTitle,
    foregroundProcess: pty.foregroundProcess,
    size: { cols: pty.cols, rows: pty.rows },
    output: { head: pty.buffer.head, tail: pty.buffer.tail },
  };
}

function safeCloseTerminal(terminal: Bun.Terminal | undefined): void {
  if (!terminal || terminal.closed) return;
  try {
    terminal.close();
  } catch {
    // Ignore double-close.
  }
}

function stripAnsi(text: string): string {
  // Strip CSI and OSC escape sequences for plain-text snapshot previews.
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "");
}
