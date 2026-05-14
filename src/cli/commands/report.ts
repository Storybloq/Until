import { readFileSync } from "node:fs";
import {
  readState,
  writeStateCAS,
  sessionDir,
  appendLog,
} from "../../state/store.js";
import type { PendingVerdict } from "../../state/types.js";

export function handleReport(args: string[]): void {
  let sessionId: string | undefined;
  let verdict: string | undefined;
  let findingsFile: string | undefined;
  let findingsStdin = false;

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--session":
        sessionId = args[++i];
        break;
      case "--verdict":
        verdict = args[++i];
        break;
      case "--findings-file":
        findingsFile = args[++i];
        break;
      case "--findings-stdin":
        findingsStdin = true;
        break;
    }
  }

  if (!sessionId) {
    process.stderr.write("Error: --session is required\n");
    process.exitCode = 1;
    return;
  }

  if (verdict !== "approve" && verdict !== "request_changes") {
    process.stderr.write(
      "Error: --verdict must be 'approve' or 'request_changes'\n",
    );
    process.exitCode = 1;
    return;
  }

  const dir = sessionDir(sessionId);
  const state = readState(dir);

  if (!state) {
    process.stderr.write(`Error: session ${sessionId} not found\n`);
    process.exitCode = 1;
    return;
  }

  if (state.state !== "CHECK") {
    process.stderr.write(
      `Error: session is in ${state.state} state, cannot report (expected CHECK)\n`,
    );
    process.exitCode = 1;
    return;
  }

  if (state.pendingVerdict) {
    process.stderr.write(
      `Error: verdict already reported for this iteration (first write wins)\n`,
    );
    process.exitCode = 1;
    return;
  }

  let findings: string[] = [];
  if (findingsFile) {
    try {
      const raw = readFileSync(findingsFile, "utf-8");
      findings = raw
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
    } catch {
      process.stderr.write(
        `Error: cannot read findings file: ${findingsFile}\n`,
      );
      process.exitCode = 1;
      return;
    }
  } else if (findingsStdin) {
    try {
      const raw = readFileSync(0, "utf-8");
      findings = raw
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
    } catch {
      process.stderr.write("Error: cannot read findings from stdin\n");
      process.exitCode = 1;
      return;
    }
  }

  const pending: PendingVerdict = {
    verdict,
    findings,
    reportedAt: new Date().toISOString(),
  };

  try {
    writeStateCAS(dir, { ...state, pendingVerdict: pending });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: ${msg}\n`);
    process.exitCode = 1;
    return;
  }

  appendLog(dir, {
    type: "report",
    verdict,
    findings,
    iteration: state.iteration,
  });

  process.stdout.write(
    `Reported: ${verdict}${findings.length > 0 ? ` (${findings.length} findings)` : ""}\n`,
  );
}
