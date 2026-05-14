import {
  deleteSession,
  pruneAllTerminal,
  readState,
  sessionDir,
  canonicalizeCwd,
  scanSessions,
} from "../../state/store.js";
import { ACTIVE_STATES } from "../../state/types.js";

export function handleCancel(args: string[]): void {
  let sessionId: string | undefined;
  let allDone = false;

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--session":
        sessionId = args[++i];
        break;
      case "--all-done":
        allDone = true;
        break;
    }
  }

  if (allDone) {
    const count = pruneAllTerminal();
    process.stdout.write(`Pruned ${count} terminal session(s).\n`);
    return;
  }

  if (!sessionId) {
    const cwd = canonicalizeCwd(process.cwd());
    const active = scanSessions().filter(
      (s) =>
        ACTIVE_STATES.has(s.state.state) &&
        (s.state.cwd === cwd ||
          cwd.startsWith(s.state.cwd + "/") ||
          s.state.cwd.startsWith(cwd + "/")),
    );
    if (active.length === 0) {
      process.stderr.write("No active sessions in this directory.\n");
    } else {
      process.stderr.write("Active sessions (specify --session <id>):\n");
      for (const s of active) {
        process.stderr.write(`  ${s.state.sessionId}  ${s.state.state}\n`);
      }
    }
    process.exitCode = 1;
    return;
  }

  const dir = sessionDir(sessionId);
  const state = readState(dir);
  if (!state) {
    process.stderr.write(`Session ${sessionId} not found.\n`);
    process.exitCode = 1;
    return;
  }

  deleteSession(sessionId);
  process.stdout.write(`Cancelled session ${sessionId}.\n`);
}
