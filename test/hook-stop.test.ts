import { describe, it, expect } from "vitest";
import type { UntilState } from "../src/state/types.js";
import { SCHEMA_VERSION } from "../src/state/types.js";
import {
  transitionActionToCheck,
  transitionCheckWithVerdict,
  transitionStuckToAnnounced,
} from "../src/state/transitions.js";
import {
  renderCheckPrompt,
  renderActionPromptWithFindings,
} from "../src/cli/prompts.js";

function makeState(overrides: Partial<UntilState> = {}): UntilState {
  return {
    schemaVersion: SCHEMA_VERSION,
    toolVersion: "0.1.0",
    revision: 1,
    sessionId: "hook-test-session",
    cwd: "/tmp/hook-test",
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

describe("hook-stop integration (unit-level)", () => {
  it("ACTION → CHECK produces a block with check prompt", () => {
    const state = makeState({ state: "ACTION" });
    const result = transitionActionToCheck(state);
    expect(result.state.state).toBe("CHECK");
    expect(result.action).toBe("block");

    const prompt = renderCheckPrompt(result.state);
    expect(prompt).toContain("[do-until]");
    expect(prompt).toContain("Verify your work");
    expect(prompt).toContain("do-until report");
    expect(prompt).toContain("hook-test-session");
  });

  it("CHECK with approve → DONE produces pass", () => {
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
    expect(result.action).toBe("pass");
  });

  it("CHECK with request_changes → ACTION produces block with findings", () => {
    const state = makeState({
      state: "CHECK",
      iteration: 1,
      maxIterations: 5,
      pendingVerdict: {
        verdict: "request_changes",
        findings: ["src/foo.ts:42 unused var"],
        reportedAt: "2026-01-01T00:01:00.000Z",
      },
    });
    const result = transitionCheckWithVerdict(state);
    expect(result.state.state).toBe("ACTION");
    expect(result.state.iteration).toBe(2);
    expect(result.action).toBe("block");

    const prompt = renderActionPromptWithFindings(result.state);
    expect(prompt).toContain("iteration 2/5");
    expect(prompt).toContain("src/foo.ts:42 unused var");
  });

  it("STUCK → STUCK_ANNOUNCED produces pass", () => {
    const state = makeState({ state: "STUCK" });
    const result = transitionStuckToAnnounced(state);
    expect(result.state.state).toBe("STUCK_ANNOUNCED");
    expect(result.action).toBe("pass");
  });

  it("block output is valid JSON under 10K chars", () => {
    const state = makeState({
      state: "CHECK",
      actionPrompt: "A".repeat(2000),
    });
    const prompt = renderCheckPrompt(state);
    const output = JSON.stringify({ decision: "block", reason: prompt });
    expect(output.length).toBeLessThan(10000);
    const parsed = JSON.parse(output);
    expect(parsed.decision).toBe("block");
    expect(parsed.reason.length).toBeGreaterThan(0);
  });
});
