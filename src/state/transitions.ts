import type { UntilState, UntilStateName } from "./types.js";

const TRANSITIONS: Record<UntilStateName, readonly UntilStateName[]> = {
  ACTION: ["CHECK"],
  CHECK: ["ACTION", "DONE", "STUCK", "CHECK"],
  DONE: [],
  STUCK: ["STUCK_ANNOUNCED"],
  STUCK_ANNOUNCED: [],
};

export function isValidTransition(
  from: UntilStateName,
  to: UntilStateName,
): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}

export function assertTransition(
  from: UntilStateName,
  to: UntilStateName,
): void {
  if (!isValidTransition(from, to)) {
    throw new Error(`Invalid state transition: ${from} → ${to}`);
  }
}

export function isTerminal(state: UntilStateName): boolean {
  const targets = TRANSITIONS[state];
  return !targets || targets.length === 0;
}

export function isActive(state: UntilStateName): boolean {
  return !isTerminal(state);
}

export interface TransitionResult {
  state: UntilState;
  action: "block" | "pass";
}

export function transitionActionToCheck(state: UntilState): TransitionResult {
  if (state.state !== "ACTION") {
    throw new Error(`Expected ACTION state, got ${state.state}`);
  }
  return {
    state: {
      ...state,
      state: "CHECK",
      reminderCount: 0,
    },
    action: "block",
  };
}

export function transitionCheckWithVerdict(state: UntilState): TransitionResult {
  if (state.state !== "CHECK") {
    throw new Error(`Expected CHECK state, got ${state.state}`);
  }

  if (!state.pendingVerdict) {
    const nextReminder = state.reminderCount + 1;
    if (nextReminder > 3) {
      assertTransition("CHECK", "STUCK");
      return {
        state: {
          ...state,
          state: "STUCK",
          reminderCount: nextReminder,
          pendingVerdict: null,
        },
        action: "block",
      };
    }
    return {
      state: { ...state, reminderCount: nextReminder },
      action: "block",
    };
  }

  const verdict = state.pendingVerdict.verdict;
  const historyEntry = {
    iteration: state.iteration,
    verdict: state.pendingVerdict.verdict,
    findings: state.pendingVerdict.findings,
    ts: state.pendingVerdict.reportedAt,
  };
  const history = [...state.history, historyEntry].slice(-20);

  if (verdict === "approve") {
    assertTransition("CHECK", "DONE");
    return {
      state: {
        ...state,
        state: "DONE",
        pendingVerdict: null,
        history,
      },
      action: "pass",
    };
  }

  if (state.iteration >= state.maxIterations) {
    assertTransition("CHECK", "STUCK");
    return {
      state: {
        ...state,
        state: "STUCK",
        pendingVerdict: null,
        history,
      },
      action: "block",
    };
  }

  assertTransition("CHECK", "ACTION");
  return {
    state: {
      ...state,
      state: "ACTION",
      iteration: state.iteration + 1,
      pendingVerdict: null,
      history,
    },
    action: "block",
  };
}

export function transitionStuckToAnnounced(
  state: UntilState,
): TransitionResult {
  assertTransition(state.state, "STUCK_ANNOUNCED");
  return {
    state: { ...state, state: "STUCK_ANNOUNCED" },
    action: "pass",
  };
}
