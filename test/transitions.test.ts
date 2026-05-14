import { describe, it, expect } from "vitest";
import {
  isValidTransition,
  assertTransition,
  isTerminal,
  isActive,
  transitionActionToCheck,
  transitionCheckWithVerdict,
  transitionStuckToAnnounced,
} from "../src/state/transitions.js";
import type { UntilState } from "../src/state/types.js";
import { SCHEMA_VERSION } from "../src/state/types.js";

function makeState(overrides: Partial<UntilState> = {}): UntilState {
  return {
    schemaVersion: SCHEMA_VERSION,
    toolVersion: "0.1.0",
    revision: 1,
    sessionId: "test-session",
    cwd: "/tmp/test",
    claudeSessionId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    state: "ACTION",
    iteration: 1,
    maxIterations: 5,
    reminderCount: 0,
    actionPrompt: "Fix lint warnings",
    checkPrompt: "Run npm run lint",
    pendingVerdict: null,
    history: [],
    ...overrides,
  };
}

describe("transition table", () => {
  it("allows ACTION → CHECK", () => {
    expect(isValidTransition("ACTION", "CHECK")).toBe(true);
  });

  it("forbids ACTION → DONE", () => {
    expect(isValidTransition("ACTION", "DONE")).toBe(false);
  });

  it("allows CHECK → ACTION (request_changes)", () => {
    expect(isValidTransition("CHECK", "ACTION")).toBe(true);
  });

  it("allows CHECK → DONE (approve)", () => {
    expect(isValidTransition("CHECK", "DONE")).toBe(true);
  });

  it("allows CHECK → STUCK (max iterations)", () => {
    expect(isValidTransition("CHECK", "STUCK")).toBe(true);
  });

  it("allows CHECK → CHECK (reminder)", () => {
    expect(isValidTransition("CHECK", "CHECK")).toBe(true);
  });

  it("allows STUCK → STUCK_ANNOUNCED", () => {
    expect(isValidTransition("STUCK", "STUCK_ANNOUNCED")).toBe(true);
  });

  it("forbids DONE → anything", () => {
    expect(isValidTransition("DONE", "ACTION")).toBe(false);
    expect(isValidTransition("DONE", "CHECK")).toBe(false);
  });

  it("forbids STUCK_ANNOUNCED → anything", () => {
    expect(isValidTransition("STUCK_ANNOUNCED", "ACTION")).toBe(false);
  });

  it("assertTransition throws on invalid", () => {
    expect(() => assertTransition("ACTION", "DONE")).toThrow(
      "Invalid state transition: ACTION → DONE",
    );
  });
});

describe("isTerminal / isActive", () => {
  it("DONE is terminal", () => {
    expect(isTerminal("DONE")).toBe(true);
    expect(isActive("DONE")).toBe(false);
  });

  it("STUCK_ANNOUNCED is terminal", () => {
    expect(isTerminal("STUCK_ANNOUNCED")).toBe(true);
  });

  it("ACTION is active", () => {
    expect(isTerminal("ACTION")).toBe(false);
    expect(isActive("ACTION")).toBe(true);
  });

  it("CHECK is active", () => {
    expect(isActive("CHECK")).toBe(true);
  });

  it("STUCK is active", () => {
    expect(isActive("STUCK")).toBe(true);
  });
});

describe("transitionActionToCheck", () => {
  it("moves ACTION to CHECK with reminderCount 0", () => {
    const state = makeState({ state: "ACTION" });
    const result = transitionActionToCheck(state);
    expect(result.state.state).toBe("CHECK");
    expect(result.state.reminderCount).toBe(0);
    expect(result.action).toBe("block");
  });

  it("throws from non-ACTION state", () => {
    const state = makeState({ state: "CHECK" });
    expect(() => transitionActionToCheck(state)).toThrow();
  });
});

describe("transitionCheckWithVerdict", () => {
  it("no verdict: increments reminderCount", () => {
    const state = makeState({ state: "CHECK", reminderCount: 0 });
    const result = transitionCheckWithVerdict(state);
    expect(result.state.state).toBe("CHECK");
    expect(result.state.reminderCount).toBe(1);
    expect(result.action).toBe("block");
  });

  it("no verdict after 3 reminders: STUCK", () => {
    const state = makeState({ state: "CHECK", reminderCount: 3 });
    const result = transitionCheckWithVerdict(state);
    expect(result.state.state).toBe("STUCK");
    expect(result.action).toBe("block");
  });

  it("approve verdict: DONE + pass through", () => {
    const state = makeState({
      state: "CHECK",
      pendingVerdict: {
        verdict: "approve",
        findings: [],
        reportedAt: "2026-01-01T00:01:00.000Z",
      },
    });
    const result = transitionCheckWithVerdict(state);
    expect(result.state.state).toBe("DONE");
    expect(result.state.pendingVerdict).toBeNull();
    expect(result.state.history).toHaveLength(1);
    expect(result.state.history[0]!.verdict).toBe("approve");
    expect(result.action).toBe("pass");
  });

  it("request_changes under max: ACTION + increment iteration", () => {
    const state = makeState({
      state: "CHECK",
      iteration: 2,
      maxIterations: 5,
      pendingVerdict: {
        verdict: "request_changes",
        findings: ["src/foo.ts:42 unused var"],
        reportedAt: "2026-01-01T00:01:00.000Z",
      },
    });
    const result = transitionCheckWithVerdict(state);
    expect(result.state.state).toBe("ACTION");
    expect(result.state.iteration).toBe(3);
    expect(result.state.pendingVerdict).toBeNull();
    expect(result.state.history).toHaveLength(1);
    expect(result.action).toBe("block");
  });

  it("request_changes at max: STUCK", () => {
    const state = makeState({
      state: "CHECK",
      iteration: 5,
      maxIterations: 5,
      pendingVerdict: {
        verdict: "request_changes",
        findings: ["still broken"],
        reportedAt: "2026-01-01T00:01:00.000Z",
      },
    });
    const result = transitionCheckWithVerdict(state);
    expect(result.state.state).toBe("STUCK");
    expect(result.state.pendingVerdict).toBeNull();
    expect(result.action).toBe("block");
  });

  it("history capped at 20", () => {
    const history = Array.from({ length: 20 }, (_, i) => ({
      iteration: i + 1,
      verdict: "request_changes" as const,
      findings: [`finding ${i}`],
      ts: "2026-01-01T00:00:00.000Z",
    }));
    const state = makeState({
      state: "CHECK",
      iteration: 21,
      maxIterations: 25,
      history,
      pendingVerdict: {
        verdict: "request_changes",
        findings: ["finding 20"],
        reportedAt: "2026-01-01T00:01:00.000Z",
      },
    });
    const result = transitionCheckWithVerdict(state);
    expect(result.state.history).toHaveLength(20);
    expect(result.state.history[19]!.iteration).toBe(21);
    expect(result.state.history[0]!.iteration).toBe(2);
  });

  it("throws from non-CHECK state", () => {
    const state = makeState({ state: "ACTION" });
    expect(() => transitionCheckWithVerdict(state)).toThrow(
      "Expected CHECK state",
    );
  });
});

describe("transitionStuckToAnnounced", () => {
  it("moves STUCK to STUCK_ANNOUNCED + pass through", () => {
    const state = makeState({ state: "STUCK" });
    const result = transitionStuckToAnnounced(state);
    expect(result.state.state).toBe("STUCK_ANNOUNCED");
    expect(result.action).toBe("pass");
  });

  it("throws from non-STUCK state", () => {
    const state = makeState({ state: "ACTION" });
    expect(() => transitionStuckToAnnounced(state)).toThrow();
  });
});
