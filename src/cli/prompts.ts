import type { UntilState } from "../state/types.js";

const BUDGET = 9000;
const PREAMBLE_BUDGET = 250;
const ACTION_BUDGET = 800;
const CHECK_BUDGET = 1500;
const META_BUDGET = 150;
const REPORT_BUDGET = 250;
const FINDINGS_BUDGET = BUDGET - PREAMBLE_BUDGET - ACTION_BUDGET - CHECK_BUDGET - META_BUDGET - REPORT_BUDGET;

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max - 3) + "...";
}

function reportInvocation(state: UntilState): string {
  const id = state.sessionId;
  return [
    `When done, call ONE of:`,
    `  do-until report --session ${id} --verdict approve`,
    `  do-until report --session ${id} --verdict request_changes --findings-file <path>`,
  ].join("\n");
}

function formatFindings(findings: string[], budget: number, sessionId: string): string {
  if (findings.length === 0) return "";

  const lines: string[] = [];
  let used = 0;
  let included = 0;

  for (const f of findings) {
    const line = `  - ${f}`;
    if (used + line.length + 1 > budget && included > 0) {
      const remaining = findings.length - included;
      lines.push(
        `  [... ${remaining} more findings; see "do-until status --session ${sessionId}" for full list]`,
      );
      break;
    }
    lines.push(line);
    used += line.length + 1;
    included++;
  }
  return lines.join("\n");
}

export function renderCheckPrompt(state: UntilState): string {
  const parts: string[] = [
    `[do-until] Verify your work on iteration ${state.iteration}/${state.maxIterations}. The goal: ${truncate(state.actionPrompt, ACTION_BUDGET)}.`,
    "",
    reportInvocation(state),
    "",
    truncate(state.checkPrompt, CHECK_BUDGET),
  ];
  return assertNonEmpty(parts.join("\n"));
}

export function renderCheckReminder(state: UntilState): string {
  const parts: string[] = [
    `[do-until] Reminder (${state.reminderCount}/3): You have not yet reported a verdict for iteration ${state.iteration}/${state.maxIterations}.`,
    `The goal: ${truncate(state.actionPrompt, ACTION_BUDGET)}.`,
    "",
    reportInvocation(state),
  ];
  return assertNonEmpty(parts.join("\n"));
}

export function renderActionPromptWithFindings(state: UntilState): string {
  const lastHistory = state.history[state.history.length - 1];
  const findings = lastHistory?.findings ?? [];
  const findingsText = formatFindings(findings, FINDINGS_BUDGET, state.sessionId);

  const parts: string[] = [
    `[do-until] iteration ${state.iteration}/${state.maxIterations}. The goal: ${truncate(state.actionPrompt, ACTION_BUDGET)}. Address these findings:`,
  ];
  if (findingsText) parts.push(findingsText);
  return assertNonEmpty(parts.join("\n"));
}

export function renderStuckClosure(
  state: UntilState,
  cause?: string,
): string {
  const reason =
    cause ?? `max iterations (${state.maxIterations}) reached`;
  const parts: string[] = [
    `[do-until] Loop ended: ${reason}.`,
    `The goal was: ${truncate(state.actionPrompt, ACTION_BUDGET)}.`,
    "",
    `Summarize what was accomplished, what remains, and any recommendations for the user.`,
  ];
  return assertNonEmpty(parts.join("\n"));
}

export function renderStartBanner(state: UntilState): string {
  return [
    `[do-until] session ${state.sessionId}, iteration ${state.iteration}/${state.maxIterations}`,
    `[do-until] working: ${truncate(state.actionPrompt, ACTION_BUDGET)}`,
  ].join("\n");
}

function assertNonEmpty(text: string): string {
  if (text.trim().length < 10) {
    throw new Error("render produced empty or near-empty reason text");
  }
  if (text.length > BUDGET) {
    return text.slice(0, BUDGET);
  }
  return text;
}
