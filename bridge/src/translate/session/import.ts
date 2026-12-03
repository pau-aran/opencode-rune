import { randomBytes } from "node:crypto";
import {
  CURRENT_SESSION_VERSION,
  type CompactionEntry,
  type ModelChangeEntry,
  type SessionEntry,
  type SessionHeader,
  type SessionInfoEntry,
  type SessionMessageEntry,
} from "@earendil-works/pi-coding-agent";
import type {
  AssistantMessage,
  ImageContent,
  JsonObject,
  JsonValue,
  ModelThinkingLevel,
  StopReason,
  TextContent,
  ThinkingContent,
  ToolCall,
  ToolResultMessage,
  Usage,
  UserMessage,
} from "@earendil-works/pi-ai";

const THINKING_LEVELS = new Set<ModelThinkingLevel>(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

/** Pi v3 JSONL session file and optional message-ID aliases reconstructed from an OpenCode export. */
export type ImportedPiSession = {
  header: SessionHeader;
  entries: SessionEntry[];
  aliases: Map<string, string>;
  jsonl: string;
};

/**
 * Translate an exported OpenCode `{ info, messages }` transcript into Pi's v3 JSONL format.
 * Only settled transcript content is written; `idle` markers are omitted because `toOpenCodeMessages`
 * re-synthesizes them from non-`toolUse` assistant messages on read.
 */
export function buildPiSessionImport(
  sessionID: string,
  directory: string,
  info: Record<string, unknown>,
  messages: readonly unknown[],
): ImportedPiSession {
  const createdAt = resolveCreatedAt(info, messages);
  const header: SessionHeader = {
    type: "session",
    version: CURRENT_SESSION_VERSION,
    id: sessionID,
    timestamp: toIso(createdAt),
    cwd: directory,
  };

  const entries: SessionEntry[] = [];
  const aliases = new Map<string, string>();
  const usedEntryIds = new Set<string>();
  const usedMessageIds = new Set<string>();
  let parentId: string | null = null;
  let lastTime = createdAt;

  const nextId = (): string => {
    while (true) {
      const candidate = randomBytes(4).toString("hex");
      if (!usedEntryIds.has(candidate)) {
        usedEntryIds.add(candidate);
        return candidate;
      }
    }
  };

  const push = <T extends SessionEntry>(entry: T): T => {
    entries.push(entry);
    parentId = entry.id;
    return entry;
  };

  const recordAlias = (entryId: string, rawId: unknown): void => {
    if (typeof rawId === "string" && rawId && !usedMessageIds.has(rawId)) {
      usedMessageIds.add(rawId);
      aliases.set(entryId, rawId);
    }
  };

  const title = typeof info.title === "string" ? info.title.trim() : "";
  if (title) {
    push<SessionInfoEntry>({ type: "session_info", id: nextId(), parentId, timestamp: toIso(createdAt), name: title });
  }

  for (const raw of messages) {
    if (!isRecord(raw) || typeof raw.type !== "string") continue;
    const time = isRecord(raw.time) ? raw.time : undefined;
    const created = finiteMs(time?.created) ?? lastTime;
    const completed = finiteMs(time?.completed) ?? created;
    lastTime = Math.max(lastTime, completed, created);

    switch (raw.type) {
      case "user": {
        const entry = push<SessionMessageEntry>({
          type: "message",
          id: nextId(),
          parentId,
          timestamp: toIso(created),
          message: toPiUserMessage(raw, created),
        });
        recordAlias(entry.id, raw.id);
        break;
      }
      case "assistant": {
        const { assistant, toolResults } = toPiAssistantMessages(raw, created, completed, nextId);
        const entry = push<SessionMessageEntry>({
          type: "message",
          id: nextId(),
          parentId,
          timestamp: toIso(completed),
          message: assistant,
        });
        recordAlias(entry.id, raw.id);
        for (const result of toolResults) {
          push<SessionMessageEntry>({
            type: "message",
            id: nextId(),
            parentId,
            timestamp: toIso(result.timestamp),
            message: result,
          });
        }
        break;
      }
      case "shell": {
        const entry = push<SessionMessageEntry>({
          type: "message",
          id: nextId(),
          parentId,
          timestamp: toIso(completed),
          message: toPiBashMessage(raw, created),
        });
        recordAlias(entry.id, raw.id);
        break;
      }
      case "compaction": {
        if (typeof raw.summary !== "string") break;
        const id = nextId();
        push<CompactionEntry>({
          type: "compaction",
          id,
          parentId,
          timestamp: toIso(created),
          summary: raw.summary,
          firstKeptEntryId: id,
          tokensBefore: 0,
        });
        break;
      }
      case "model-switched": {
        const model = isRecord(raw.model) ? raw.model : undefined;
        if (typeof model?.providerID === "string" && typeof model?.id === "string" && model.providerID && model.id) {
          push<ModelChangeEntry>({
            type: "model_change",
            id: nextId(),
            parentId,
            timestamp: toIso(created),
            provider: model.providerID,
            modelId: model.id,
          });
        }
        break;
      }
    }
  }

  const jsonl = `${[header, ...entries].map(entry => JSON.stringify(entry)).join("\n")}\n`;
  return { header, entries, aliases, jsonl };
}

function toPiUserMessage(raw: Record<string, unknown>, timestamp: number): UserMessage {
  const text = typeof raw.text === "string" ? raw.text : "";
  const images = toPiImages(raw.files);
  if (!images.length) return { role: "user", content: text, timestamp };
  const content: (TextContent | ImageContent)[] = [];
  if (text) content.push({ type: "text", text });
  content.push(...images);
  return { role: "user", content, timestamp };
}

function toPiImages(files: unknown): ImageContent[] {
  if (!Array.isArray(files)) return [];
  const images: ImageContent[] = [];
  for (const file of files) {
    if (!isRecord(file)) continue;
    if (typeof file.data === "string" && file.data && typeof file.mime === "string" && file.mime.startsWith("image/")) {
      images.push({ type: "image", data: file.data, mimeType: file.mime });
      continue;
    }
    if (typeof file.uri === "string") {
      const match = /^data:(image\/[\w.+-]+)(?:;[^,]*)?;base64,(.+)$/s.exec(file.uri);
      if (match?.[1] && match[2]) images.push({ type: "image", data: match[2], mimeType: match[1] });
    }
  }
  return images;
}

function toPiAssistantMessages(
  raw: Record<string, unknown>,
  created: number,
  completed: number,
  nextId: () => string,
): { assistant: AssistantMessage; toolResults: ToolResultMessage[] } {
  const content: (TextContent | ThinkingContent | ToolCall)[] = [];
  const toolResults: ToolResultMessage[] = [];
  const blocks = Array.isArray(raw.content) ? raw.content : [];

  for (const block of blocks) {
    if (!isRecord(block) || typeof block.type !== "string") continue;
    if (block.type === "text" && typeof block.text === "string") {
      content.push({ type: "text", text: block.text });
    } else if (block.type === "reasoning" && typeof block.text === "string") {
      content.push({ type: "thinking", thinking: block.text });
    } else if (block.type === "tool" && typeof block.name === "string") {
      const id = typeof block.id === "string" && block.id ? block.id : nextId();
      const state = isRecord(block.state) ? block.state : undefined;
      const args = toJsonObject(state?.input);
      content.push({ type: "toolCall", id, name: block.name, arguments: args });
      toolResults.push(toPiToolResult(id, block.name, block, state, completed));
    }
  }

  const model = isRecord(raw.model) ? raw.model : undefined;
  const provider = typeof model?.providerID === "string" && model.providerID ? model.providerID : "imported";
  const modelId = typeof model?.id === "string" && model.id ? model.id : "unknown";
  const thinkingLevel = parseThinkingLevel(model?.variant);
  const { stopReason, errorMessage } = toPiStopReason(raw, toolResults.length > 0);
  const rawStopReason = typeof raw.rawFinish === "string" ? raw.rawFinish : undefined;

  const assistant: AssistantMessage = {
    role: "assistant",
    content,
    api: "imported",
    provider,
    model: modelId,
    ...(thinkingLevel ? { thinkingLevel } : {}),
    usage: toPiUsage(raw.tokens, raw.cost),
    stopReason,
    ...(errorMessage ? { errorMessage } : {}),
    ...(rawStopReason ? { rawStopReason } : {}),
    timestamp: created,
  };
  return { assistant, toolResults };
}

function toPiToolResult(
  toolCallId: string,
  toolName: string,
  block: Record<string, unknown>,
  state: Record<string, unknown> | undefined,
  fallbackTime: number,
): ToolResultMessage {
  const time = isRecord(block.time) ? block.time : undefined;
  const timestamp = finiteMs(time?.completed) ?? fallbackTime;
  const isError = state?.status === "error";
  const text = extractToolOutput(state, isError);
  const details = extractEditPatch(toolName, state);
  return {
    role: "toolResult",
    toolCallId,
    toolName,
    content: [{ type: "text", text }],
    ...(details ? { details } : {}),
    isError,
    timestamp,
  };
}

function extractToolOutput(state: Record<string, unknown> | undefined, isError: boolean): string {
  if (Array.isArray(state?.content)) {
    const parts = state.content.flatMap((part: unknown) =>
      isRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : [],
    );
    if (parts.length) return parts.join("\n");
  }
  if (typeof state?.content === "string") return state.content;
  if (isError && isRecord(state?.error) && typeof state.error.message === "string") return state.error.message;
  return "";
}

function extractEditPatch(toolName: string, state: Record<string, unknown> | undefined): { patch: string } | undefined {
  if (toolName !== "edit" || !isRecord(state?.metadata) || !Array.isArray(state.metadata.files)) return;
  const first = state.metadata.files[0];
  if (isRecord(first) && typeof first.patch === "string" && first.patch) return { patch: first.patch };
}

function toPiUsage(rawTokens: unknown, rawCost: unknown): Usage {
  const tokens = isRecord(rawTokens) ? rawTokens : undefined;
  const cache = isRecord(tokens?.cache) ? tokens.cache : undefined;
  const input = finiteNumber(tokens?.input) ?? 0;
  const reasoning = finiteNumber(tokens?.reasoning) ?? 0;
  // Pi includes reasoning in output (`openCodeUsage` subtracts it back out on read).
  const output = (finiteNumber(tokens?.output) ?? 0) + reasoning;
  const cacheRead = finiteNumber(cache?.read) ?? 0;
  const cacheWrite = finiteNumber(cache?.write) ?? 0;
  const total = finiteNumber(rawCost) ?? 0;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    ...(reasoning > 0 ? { reasoning } : {}),
    totalTokens: input + output + cacheRead + cacheWrite,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total },
  };
}

function toPiStopReason(raw: Record<string, unknown>, hasToolCalls: boolean): { stopReason: StopReason; errorMessage?: string } {
  if (isRecord(raw.error)) {
    if (raw.error.type === "aborted") return { stopReason: "aborted" };
    const message = typeof raw.error.message === "string" && raw.error.message ? raw.error.message : "Imported model error";
    return { stopReason: "error", errorMessage: message };
  }
  switch (raw.finish) {
    case "tool-calls": return { stopReason: "toolUse" };
    case "length": return { stopReason: "length" };
    case "error": return { stopReason: "error", errorMessage: "Imported model error" };
    case "stop": return { stopReason: "stop" };
    default: return { stopReason: hasToolCalls ? "toolUse" : "stop" };
  }
}

function toPiBashMessage(raw: Record<string, unknown>, timestamp: number): SessionMessageEntry["message"] {
  const out = isRecord(raw.output) ? raw.output : undefined;
  return {
    role: "bashExecution",
    command: typeof raw.command === "string" ? raw.command : "",
    output: typeof out?.output === "string" ? out.output : "",
    exitCode: typeof raw.exit === "number" && Number.isFinite(raw.exit) ? raw.exit : undefined,
    cancelled: raw.status === "killed" || raw.status === "timeout",
    truncated: out?.truncated === true,
    timestamp,
  };
}

function parseThinkingLevel(value: unknown): ModelThinkingLevel | undefined {
  return typeof value === "string" && THINKING_LEVELS.has(value as ModelThinkingLevel)
    ? value as ModelThinkingLevel
    : undefined;
}

function resolveCreatedAt(info: Record<string, unknown>, messages: readonly unknown[]): number {
  const infoTime = isRecord(info.time) ? finiteMs(info.time.created) : undefined;
  if (infoTime !== undefined) return infoTime;
  for (const msg of messages) {
    if (!isRecord(msg) || !isRecord(msg.time)) continue;
    const created = finiteMs(msg.time.created);
    if (created !== undefined) return created;
  }
  return Date.now();
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function finiteMs(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function toJsonObject(value: unknown): JsonObject {
  if (!isRecord(value)) return {};
  const out: JsonObject = {};
  for (const [key, item] of Object.entries(value)) {
    const json = toJsonValue(item);
    if (json !== undefined) out[key] = json;
  }
  return out;
}

function toJsonValue(value: unknown): JsonValue | undefined {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map(item => toJsonValue(item) ?? null);
  if (isRecord(value)) return toJsonObject(value);
  return undefined;
}
