import type { JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage, ToolCall } from "@earendil-works/pi-ai";
import type { EventData } from "../events";
import type { components } from "../opencode-api";
import { openCodeEditMetadata } from "./edit-metadata";
import {
  openCodeAssistant, openCodeFinish, openCodeStepError, openCodeToolOutput, openCodeUsage,
} from "./session-history";

type Schemas = components["schemas"];
type Assistant = Schemas["Session.Message.Assistant"];
type StructuredError = Schemas["Session.StructuredError"];
type StreamUpdate = Extract<JsonAgentSessionEvent, { type: "message_update" }>["assistantMessageEvent"];
type SessionEventType = { [T in Extract<keyof Schemas, `session.${string}`>]: EventData<T> extends never ? never : T }[Extract<keyof Schemas, `session.${string}`>];

/** A translated payload; the runtime supplies delivery time and durable sequence. */
export type TranslatedSessionEvent = {
  [T in SessionEventType]: { type: T; data: EventData<T> }
}[SessionEventType];

type Block = { type: "text" | "reasoning"; ordinal: number; text: string }
  | { type: "tool"; id: string; text: string };
type Step = { assistant: Assistant; blocks: Map<number, Block>; tools: Map<string, ToolCall["arguments"] | undefined>; text: number; reasoning: number };
type BetweenSteps = { type: "between"; previous?: { assistantMessageID: string; error: StructuredError } };
type StepState = BetweenSteps
  | { type: "streaming"; step: Step }
  | { type: "executing"; step: Step };

/** Explicit execution and assistant-step state for one Pi prompt. */
export type SessionStreamState = { type: "idle" } | { type: "running"; stepState: StepState; usage: ReturnType<typeof openCodeUsage> };

/** Inputs from HTTP admission, Pi RPC responses, or Pi's JSONL event stream. */
export type SessionStreamInput = { type: "admitted"; usage: ReturnType<typeof openCodeUsage> }
  | { type: "pi"; event: JsonAgentSessionEvent; now: number; nextAssistantID: string }
  | { type: "unavailable"; error: StructuredError }
  | { type: "handled"; inboxID: string; outcome: "succeeded" | "interrupted" }
  | { type: "aborted" };

/** Project an open assistant header without replaying still-in-flight deltas in HTTP pages. */
export function openStreamingAssistant(state: SessionStreamState): Assistant | undefined {
  if (state.type === "idle" || state.stepState.type === "between") return;
  return state.stepState.step.assistant;
}

/** Apply one execution input, returning the ordered SSE effects without doing any I/O. */
export function stepSessionStream(state: SessionStreamState, sessionID: string, input: SessionStreamInput) {
  const events: TranslatedSessionEvent[] = [];
  const run = { sessionID };
  const current = openStreamingAssistant(state);
  if (input.type === "admitted") {
    events.push({ type: "session.execution.started", data: run }, { type: "session.instructions.updated", data: { ...run, delta: {} } });
    return { events, state: { type: "running", stepState: { type: "between" }, usage: input.usage } satisfies SessionStreamState };
  }
  if (state.type === "idle") return { events, state };
  if (input.type === "pi" && input.event.type !== "agent_settled") {
    return { events, state: stepPiEvent(state, run, input, events) };
  }
  if (input.type === "handled") events.push({ type: "session.inbox.cancelled", data: { ...run, inboxID: input.inboxID } });
  const aborted = input.type === "aborted" || (input.type === "handled" && input.outcome === "interrupted")
    || (input.type === "pi" && input.event.type === "agent_settled" && input.event.aborted);
  const error = input.type === "unavailable" ? input.error
    : state.stepState.type === "between" ? state.stepState.previous?.error : undefined;
  if (state.stepState.type === "streaming") closeStream(state.stepState.step, run, events);
  if (current) events.push({ type: "session.step.failed", data: {
    ...run, assistantMessageID: current.id, error: error ?? { type: "aborted", message: "Step interrupted" },
  } });
  events.push(aborted ? { type: "session.execution.interrupted", data: { ...run, reason: "user" } }
    : error ? { type: "session.execution.failed", data: { ...run, error } }
    : { type: "session.execution.succeeded", data: run });
  return { events, state: { type: "idle" } satisfies SessionStreamState };
}

function stepPiEvent(state: Extract<SessionStreamState, { type: "running" }>, run: { sessionID: string }, input: Extract<SessionStreamInput, { type: "pi" }>, events: TranslatedSessionEvent[]): SessionStreamState {
  const { event } = input;
  const current = state.stepState;
  if (event.type === "message_start" && event.message.role === "assistant") {
    const assistant = openCodeAssistant(input.nextAssistantID, event.message);
    const step: Step = { assistant, blocks: new Map(), tools: new Map(), text: 0, reasoning: 0 };
    events.push({ type: "session.step.started", data: { ...run, assistantMessageID: assistant.id, agent: assistant.agent, model: assistant.model, started: assistant.time.created } });
    return { ...state, stepState: { type: "streaming", step } };
  }
  if (current.type === "between") {
    if (event.type === "auto_retry_start" && current.previous) events.push({ type: "session.retry.scheduled", data: {
      ...run, ...current.previous, attempt: event.attempt, at: input.now + event.delayMs,
    } });
    translateCompaction(run, event, events);
    return state;
  }
  const step = current.type === "streaming" ? { ...current.step, blocks: new Map(current.step.blocks), tools: new Map(current.step.tools) } : current.step;
  if (current.type === "streaming" && event.type === "message_update") {
    updateBlock(step, { ...run, assistantMessageID: step.assistant.id }, event.assistantMessageEvent, events);
    return { ...state, stepState: { type: "streaming", step } };
  }
  if (current.type === "streaming" && event.type === "message_end" && event.message.role === "assistant") {
    closeStream(step, run, events);
    if (event.message.stopReason !== "aborted") events.push({ type: "session.step.streamed", data: { ...run, assistantMessageID: step.assistant.id } });
    return { ...state, stepState: { type: "executing", step } };
  }
  if (event.type === "turn_end" && event.message.role === "assistant") return endStep(state, run, step, event.message, events);
  translateToolExecution(step, run, event, events);
  return state;
}

function endStep(state: Extract<SessionStreamState, { type: "running" }>, run: { sessionID: string }, step: Step, message: AssistantMessage, events: TranslatedSessionEvent[]): SessionStreamState {
  const data = { ...run, assistantMessageID: step.assistant.id };
  const usage = openCodeUsage(message.usage);
  const error = openCodeStepError(message);
  if (error) events.push({ type: "session.step.failed", data: { ...data, error, ...usage } });
  else events.push({ type: "session.step.ended", data: { ...data, finish: openCodeFinish(message), rawFinish: message.rawStopReason, ...usage } });
  const previous = state.usage;
  const total = { cost: previous.cost + usage.cost, tokens: {
    input: previous.tokens.input + usage.tokens.input, output: previous.tokens.output + usage.tokens.output,
    reasoning: previous.tokens.reasoning + usage.tokens.reasoning, cache: {
      read: previous.tokens.cache.read + usage.tokens.cache.read, write: previous.tokens.cache.write + usage.tokens.cache.write,
    },
  } };
  if (!error) events.push({ type: "session.usage.updated", data: { ...run, ...total } });
  return { ...state, usage: total, stepState: { type: "between", previous: error && { assistantMessageID: data.assistantMessageID, error } } };
}

type StepAddress = { sessionID: string; assistantMessageID: string };

function updateBlock(step: Step, data: StepAddress, update: StreamUpdate, events: TranslatedSessionEvent[]): void {
  if (!("contentIndex" in update)) return;
  const index = update.contentIndex;
  if (step.text + step.reasoning + step.tools.size === 0) events.push({ type: "session.step.first-token", data });
  const block = step.blocks.get(index);
  switch (update.type) {
    case "text_start": case "thinking_start": {
      const type = update.type === "text_start" ? "text" : "reasoning";
      const ordinal = step[type]++;
      step.blocks.set(index, { type, ordinal, text: "" });
      events.push({ type: type === "text" ? "session.text.started" : "session.reasoning.started", data: { ...data, ordinal } });
      break;
    }
    case "toolcall_start":
      step.tools.set(update.id, undefined);
      startTool(data, update.id, update.toolName, events);
      step.blocks.set(index, { type: "tool", id: update.id, text: "" });
      break;
    case "text_delta": case "thinking_delta": case "toolcall_delta":
      if (block) appendDelta(step, data, index, block, update.delta, events);
      break;
    case "text_end": case "thinking_end":
      if (block && block.type !== "tool") endText(data, { ...block, text: update.content }, events);
      step.blocks.delete(index);
      break;
    case "toolcall_end":
      callTool(step, data, update.toolCall, block?.text, events);
      step.blocks.delete(index);
      break;
  }
}

function appendDelta(step: Step, data: StepAddress, index: number, block: Block, delta: string, events: TranslatedSessionEvent[]) {
  step.blocks.set(index, { ...block, text: block.text + delta });
  if (block.type === "tool") events.push({ type: "session.tool.input.delta", data: { ...data, id: block.id, delta } });
  else events.push({ type: block.type === "text" ? "session.text.delta" : "session.reasoning.delta", data: { ...data, ordinal: block.ordinal, delta } });
}

function endText(data: StepAddress, block: Exclude<Block, { type: "tool" }>, events: TranslatedSessionEvent[]) {
  events.push({ type: block.type === "text" ? "session.text.ended" : "session.reasoning.ended", data: { ...data, ordinal: block.ordinal, text: block.text } });
}

function closeStream(step: Step, run: { sessionID: string }, events: TranslatedSessionEvent[]) {
  const data = { ...run, assistantMessageID: step.assistant.id };
  for (const block of step.blocks.values()) {
    if (block.type === "tool") events.push({ type: "session.tool.input.ended", data: { ...data, id: block.id, text: block.text } });
    else endText(data, block, events);
  }
}

function startTool(data: StepAddress, id: string, name: string, events: TranslatedSessionEvent[]) {
  events.push({ type: "session.tool.input.started", data: { ...data, id, name } });
}

function callTool(step: Step, data: StepAddress, call: Pick<ToolCall, "id" | "name" | "arguments">, text: string | undefined, events: TranslatedSessionEvent[]) {
  const { id, name, arguments: input } = call;
  if (!step.tools.has(id)) startTool(data, id, name, events);
  step.tools.set(id, input);
  events.push({ type: "session.tool.input.ended", data: { ...data, id, text: text || JSON.stringify(input) } });
  events.push({ type: "session.tool.called", data: { ...data, id, input, executed: true } });
}

function toolResultText(result: unknown): string {
  if (!result || typeof result !== "object" || !("content" in result) || !Array.isArray(result.content)) return "";
  return result.content.flatMap((block: unknown) => block && typeof block === "object" && "type" in block && block.type === "text"
    && "text" in block && typeof block.text === "string" ? [block.text] : []).join("\n");
}

function translateToolExecution(step: Step, run: { sessionID: string }, event: JsonAgentSessionEvent, events: TranslatedSessionEvent[]) {
  if (!("toolCallId" in event) || event.parentToolCallId) return;
  const data = { ...run, assistantMessageID: step.assistant.id, id: event.toolCallId };
  switch (event.type) {
    case "tool_execution_start":
      if (!step.tools.has(data.id)) callTool(step, data, { id: data.id, name: event.toolName, arguments: event.args }, undefined, events);
      step.tools.set(data.id, event.args);
      break;
    case "tool_execution_update": events.push({ type: "session.tool.progress", data: { ...data, metadata: { output: toolResultText(event.partialResult) } } }); break;
    case "tool_execution_end": {
      const text = toolResultText(event.result);
      const content = openCodeToolOutput(text);
      events.push(event.isError ? { type: "session.tool.failed", data: { ...data, error: { type: "tool", message: text }, content, executed: true } }
        : { type: "session.tool.success", data: {
          ...data, content, executed: true, metadata: openCodeEditMetadata(event.toolName, step.tools.get(data.id)?.path, event.result),
        } });
      break;
    }
  }
}

function translateCompaction(run: { sessionID: string }, event: JsonAgentSessionEvent, events: TranslatedSessionEvent[]) {
  if (event.type !== "compaction_start" && event.type !== "compaction_end") return;
  const reason = event.reason === "manual" ? "manual" : "auto";
  if (event.type === "compaction_start") events.push({ type: "session.compaction.started", data: { ...run, reason } });
  else if (event.result) events.push({ type: "session.compaction.ended", data: { ...run, reason, text: event.result.summary, ...openCodeUsage(event.result.usage) } });
  else events.push({ type: "session.compaction.failed", data: { ...run, reason, error: {
    type: event.aborted ? "aborted" : "compaction", message: event.errorMessage ?? "Pi compaction interrupted",
  } } });
}
