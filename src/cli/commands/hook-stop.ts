import { readFileSync } from "node:fs";
import {
  canonicalizeCwd,
  findSessionByHookCwd,
  writeStateCAS,
  appendLog,
  logError,
} from "../../state/store.js";
import {
  transitionActionToCheck,
  transitionCheckWithVerdict,
  transitionStuckToAnnounced,
} from "../../state/transitions.js";
import {
  renderCheckPrompt,
  renderCheckReminder,
  renderActionPromptWithFindings,
  renderStuckClosure,
} from "../prompts.js";

interface HookInput {
  session_id: string;
  transcript_path: string;
  cwd: string;
  stop_hook_active: boolean;
}

export function handleHookStop(): void {
  let input: HookInput;
  try {
    const raw = readFileSync(0, "utf-8");
    input = JSON.parse(raw) as HookInput;
  } catch (err) {
    logError(`hook-stop: failed to parse stdin: ${err}`);
    return;
  }

  if (!input.cwd || !input.session_id) {
    logError("hook-stop: missing required fields in stdin (cwd, session_id)");
    return;
  }

  let cwd: string;
  let claudeSessionId: string;
  try {
    cwd = canonicalizeCwd(input.cwd);
    claudeSessionId = input.session_id;
  } catch (err) {
    logError(`hook-stop: failed to canonicalize cwd: ${err}`);
    return;
  }

  let match: ReturnType<typeof findSessionByHookCwd>;
  try {
    match = findSessionByHookCwd(cwd, claudeSessionId);
  } catch (err) {
    logError(`hook-stop: failed to find session: ${err}`);
    return;
  }
  if (!match) return;

  let { state } = match;
  const { dir } = match;

  appendLog(dir, {
    type: "hook_fire",
    stop_hook_active: input.stop_hook_active ?? false,
    iteration: state.iteration,
  });

  if (state.claudeSessionId === null) {
    try {
      state = writeStateCAS(dir, { ...state, claudeSessionId });
    } catch (err) {
      logError(`hook-stop: CAS failed claiming session: ${err}`);
      return;
    }
  }

  try {
    switch (state.state) {
      case "ACTION": {
        const result = transitionActionToCheck(state);
        writeStateCAS(dir, result.state);
        appendLog(dir, {
          type: "transition",
          from: "ACTION",
          to: "CHECK",
          iteration: state.iteration,
        });
        emitBlock(renderCheckPrompt(result.state));
        return;
      }

      case "CHECK": {
        const result = transitionCheckWithVerdict(state);
        writeStateCAS(dir, result.state);
        appendLog(dir, {
          type: "transition",
          from: "CHECK",
          to: result.state.state,
          iteration: state.iteration,
        });

        if (result.action === "pass") return;

        if (result.state.state === "CHECK") {
          emitBlock(renderCheckReminder(result.state));
        } else if (result.state.state === "ACTION") {
          emitBlock(renderActionPromptWithFindings(result.state));
        } else if (result.state.state === "STUCK") {
          if (state.pendingVerdict) {
            emitBlock(renderStuckClosure(result.state));
          } else {
            emitBlock(
              renderStuckClosure(
                result.state,
                "agent failed to report verdict after 3 reminders",
              ),
            );
          }
        }
        return;
      }

      case "STUCK": {
        const result = transitionStuckToAnnounced(state);
        writeStateCAS(dir, result.state);
        appendLog(dir, {
          type: "transition",
          from: "STUCK",
          to: "STUCK_ANNOUNCED",
          iteration: state.iteration,
        });
        return;
      }

      default:
        return;
    }
  } catch (err) {
    logError(`hook-stop: error processing session ${state.sessionId}: ${err}`);
    return;
  }
}

function emitBlock(reason: string): void {
  const output = JSON.stringify({ decision: "block", reason });
  process.stdout.write(output);
}
