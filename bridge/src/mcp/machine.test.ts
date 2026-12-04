import { describe, expect, test } from "bun:test";
import { initialMachine, step } from "./machine";
import { attemptStep, type AttemptState } from "./oauth";

const tools = [{ name: "execute_sql", inputSchema: { type: "object" } }];

describe("MCP server machine", () => {
  test("starts from the stored credential", () => {
    expect(initialMachine(undefined).state).toEqual({ type: "signed-out" });
    expect(initialMachine({ enabled: true }).state).toEqual({ type: "idle" });
    expect(initialMachine({ enabled: false }).state).toEqual({ type: "disabled" });
  });

  test("connects lazily and closes on disconnect", () => {
    const machine = initialMachine(undefined);
    expect(step(machine, { type: "need", retry: true })).toEqual([]);
    expect(step(machine, { type: "credential-saved", enabled: true })).toEqual([{ type: "changed" }]);
    expect(step(machine, { type: "need", retry: false })).toEqual([{ type: "open", attempt: 1 }, { type: "changed" }]);
    expect(machine.state).toEqual({ type: "connecting", attempt: 1 });
    step(machine, { type: "opened", attempt: 1, tools });
    expect(machine.state).toEqual({ type: "connected", attempt: 1, tools });
    expect(step(machine, { type: "credential-removed" })).toEqual([{ type: "close", attempt: 1 }, { type: "changed" }]);
    expect(machine.state).toEqual({ type: "signed-out" });
  });

  test("the switch saves itself and closes the client", () => {
    const machine = initialMachine({ enabled: true });
    step(machine, { type: "need", retry: false });
    step(machine, { type: "opened", attempt: 1, tools });
    expect(step(machine, { type: "disable" })).toEqual([{ type: "close", attempt: 1 }, { type: "save-switch", enabled: false }, { type: "changed" }]);
    expect(step(machine, { type: "need", retry: true })).toEqual([]);
    expect(step(machine, { type: "enable" })).toEqual([{ type: "save-switch", enabled: true }, { type: "changed" }]);
    expect(machine.state).toEqual({ type: "idle" });
  });

  test("a late answer for an old attempt closes its client", () => {
    const machine = initialMachine({ enabled: true });
    step(machine, { type: "need", retry: false });
    step(machine, { type: "disable" });
    expect(step(machine, { type: "opened", attempt: 1, tools })).toEqual([{ type: "close", attempt: 1 }]);
    expect(machine.state).toEqual({ type: "disabled" });
  });

  test("an auth failure waits for a new sign-in; others retry on need", () => {
    const machine = initialMachine({ enabled: true });
    step(machine, { type: "need", retry: false });
    step(machine, { type: "open-failed", attempt: 1, error: "down", auth: false });
    expect(step(machine, { type: "need", retry: false })).toEqual([]);
    expect(step(machine, { type: "need", retry: true })).toEqual([{ type: "open", attempt: 2 }, { type: "changed" }]);
    step(machine, { type: "opened", attempt: 2, tools });
    step(machine, { type: "lost", attempt: 2, error: "expired", auth: true });
    expect(machine.state).toEqual({ type: "failed", error: "expired", auth: true });
    expect(step(machine, { type: "need", retry: true })).toEqual([]);
    step(machine, { type: "credential-saved", enabled: true });
    expect(machine.state).toEqual({ type: "idle" });
  });

  test("a dropped connection reopens on the next need", () => {
    const machine = initialMachine({ enabled: true });
    step(machine, { type: "need", retry: false });
    step(machine, { type: "opened", attempt: 1, tools });
    expect(step(machine, { type: "lost", attempt: 1, error: "reset", auth: false })).toEqual([{ type: "close", attempt: 1 }, { type: "changed" }]);
    expect(step(machine, { type: "need", retry: false })).toEqual([{ type: "open", attempt: 2 }, { type: "changed" }]);
  });

  test("shutdown closes the open client", () => {
    const machine = initialMachine({ enabled: true });
    step(machine, { type: "need", retry: false });
    step(machine, { type: "opened", attempt: 1, tools });
    expect(step(machine, { type: "shutdown" })).toEqual([{ type: "close", attempt: 1 }]);
  });
});

describe("OAuth attempt machine", () => {
  test("exchanges one code, then settles", () => {
    const attempt: { state: AttemptState } = { state: { type: "waiting" } };
    expect(attemptStep(attempt, { type: "code", code: "c1" })).toEqual([{ type: "exchange", code: "c1" }]);
    expect(attemptStep(attempt, { type: "code", code: "c2" })).toEqual([]);
    expect(attemptStep(attempt, { type: "exchanged" })).toEqual([{ type: "stop" }]);
    expect(attempt.state).toEqual({ type: "complete" });
    expect(attemptStep(attempt, { type: "cancel" })).toEqual([]);
  });

  test("expires or is cancelled while waiting", () => {
    const attempt: { state: AttemptState } = { state: { type: "waiting" } };
    expect(attemptStep(attempt, { type: "expire" })).toEqual([{ type: "stop" }]);
    expect(attempt.state).toEqual({ type: "expired" });
    const other: { state: AttemptState } = { state: { type: "waiting" } };
    attemptStep(other, { type: "cancel" });
    expect(other.state).toEqual({ type: "cancelled" });
  });
});
