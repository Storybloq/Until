import {
  canonicalizeCwd,
  scanSessions,
  readState,
  sessionDir,
  findQuarantinedFiles,
  writeStateCAS,
} from "../../state/store.js";
import { ACTIVE_STATES } from "../../state/types.js";
import { verifyHookRegistered } from "../../install/stop-hook.js";

export function handleStatus(args: string[]): void {
  let targetSession: string | undefined;
  let reclaim = false;

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--session":
        targetSession = args[++i];
        break;
      case "--reclaim":
        reclaim = true;
        break;
    }
  }

  if (!verifyHookRegistered()) {
    process.stderr.write(
      'Warning: Stop hook not registered in settings.json. Run "do-until setup" to repair.\n\n',
    );
  }

  if (targetSession) {
    showSession(targetSession, reclaim);
    return;
  }

  const cwd = canonicalizeCwd(process.cwd());
  const all = scanSessions();
  const relevant = all.filter(
    (s) => s.state.cwd === cwd || cwd.startsWith(s.state.cwd + "/") || s.state.cwd.startsWith(cwd + "/"),
  );

  if (relevant.length === 0) {
    process.stdout.write("No sessions found for this directory.\n");
    return;
  }

  const active = relevant.filter((s) => ACTIVE_STATES.has(s.state.state));
  const terminal = relevant.filter((s) => !ACTIVE_STATES.has(s.state.state));

  active.sort(
    (a, b) =>
      new Date(b.state.updatedAt).getTime() -
      new Date(a.state.updatedAt).getTime(),
  );
  terminal.sort(
    (a, b) =>
      new Date(b.state.updatedAt).getTime() -
      new Date(a.state.updatedAt).getTime(),
  );

  if (active.length > 0) {
    process.stdout.write("Active sessions:\n");
    for (const s of active) {
      printSessionLine(s.state);
    }
  }

  if (terminal.length > 0) {
    if (active.length > 0) process.stdout.write("\n");
    process.stdout.write("Terminal sessions:\n");
    for (const s of terminal.slice(0, 5)) {
      printSessionLine(s.state);
    }
    if (terminal.length > 5) {
      process.stdout.write(`  (+${terminal.length - 5} more)\n`);
    }
  }
}

function showSession(sessionId: string, reclaim: boolean): void {
  const dir = sessionDir(sessionId);
  const state = readState(dir);

  if (!state) {
    process.stderr.write(`Session ${sessionId} not found.\n`);
    process.exitCode = 1;
    return;
  }

  if (reclaim) {
    if (!state.claudeSessionId) {
      process.stdout.write("Session has no Claude session claim to clear.\n");
      return;
    }
    try {
      writeStateCAS(dir, { ...state, claudeSessionId: null });
      process.stdout.write(
        `Cleared claudeSessionId on session ${sessionId}. Next hook fire will re-claim.\n`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`Error: ${msg}\n`);
      process.exitCode = 1;
    }
    return;
  }

  process.stdout.write(`Session: ${state.sessionId}\n`);
  process.stdout.write(`State:   ${state.state}\n`);
  process.stdout.write(`Iter:    ${state.iteration}/${state.maxIterations}\n`);
  process.stdout.write(`CWD:     ${state.cwd}\n`);
  process.stdout.write(`Claude:  ${state.claudeSessionId ?? "(unclaimed)"}\n`);
  process.stdout.write(`Created: ${state.createdAt}\n`);
  process.stdout.write(`Updated: ${state.updatedAt}\n`);
  process.stdout.write(`Action:  ${state.actionPrompt}\n`);

  if (state.history.length > 0) {
    process.stdout.write("\nHistory (last 5):\n");
    for (const h of state.history.slice(-5)) {
      const findingSummary =
        h.findings.length > 0 ? ` (${h.findings.length} findings)` : "";
      process.stdout.write(
        `  iter ${h.iteration}: ${h.verdict}${findingSummary} @ ${h.ts}\n`,
      );
    }
  }

  const quarantined = findQuarantinedFiles(dir);
  if (quarantined.length > 0) {
    process.stdout.write(
      `\nQuarantined files: ${quarantined.join(", ")}\n`,
    );
  }
}

function printSessionLine(state: {
  sessionId: string;
  state: string;
  iteration: number;
  maxIterations: number;
  actionPrompt: string;
  updatedAt: string;
}): void {
  const action =
    state.actionPrompt.length > 50
      ? state.actionPrompt.slice(0, 47) + "..."
      : state.actionPrompt;
  process.stdout.write(
    `  ${state.sessionId}  ${state.state.padEnd(16)}  ${state.iteration}/${state.maxIterations}  ${action}\n`,
  );
}
