import { readFileSync, rmSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import {
  canonicalizeCwd,
  createSession,
  findActiveSessionsByCwdOverlap,
  pruneTerminalSessions,
  untilRoot,
} from "../../state/store.js";
import { VERSION } from "../../version.js";
import { renderStartBanner } from "../prompts.js";
import { verifyHookRegistered } from "../../install/stop-hook.js";

export function handleStart(args: string[]): void {
  let actionFile: string | undefined;
  let checkFile: string | undefined;
  let max = 5;

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--action-file":
        actionFile = args[++i];
        break;
      case "--check-file":
        checkFile = args[++i];
        break;
      case "--max":
        max = parseInt(args[++i]!, 10);
        break;
    }
  }

  if (!actionFile) {
    process.stderr.write("Error: --action-file is required\n");
    process.exitCode = 1;
    return;
  }

  if (!Number.isInteger(max) || max < 1) {
    process.stderr.write("Error: --max must be a positive integer\n");
    process.exitCode = 1;
    return;
  }

  if (!verifyHookRegistered()) {
    process.stderr.write(
      'Error: Stop hook not registered. Run "do-until setup" first.\n',
    );
    process.exitCode = 1;
    return;
  }

  let actionPrompt: string;
  try {
    actionPrompt = readFileSync(actionFile, "utf-8").trim();
  } catch {
    process.stderr.write(`Error: cannot read action file: ${actionFile}\n`);
    process.exitCode = 1;
    return;
  }

  if (!actionPrompt) {
    process.stderr.write("Error: action file is empty\n");
    process.exitCode = 1;
    return;
  }

  let checkPrompt =
    "Identify the most falsifiable evidence that the action succeeded (a test " +
    "passing, a command exiting 0, an absence of a specific string in output). " +
    "Run that check. Report approve only if the evidence supports success; " +
    "otherwise report request_changes with concrete findings.";

  if (checkFile) {
    try {
      const custom = readFileSync(checkFile, "utf-8").trim();
      if (custom) checkPrompt = custom;
    } catch {
      process.stderr.write(`Error: cannot read check file: ${checkFile}\n`);
      process.exitCode = 1;
      return;
    }
  }

  const cwd = canonicalizeCwd(process.cwd());

  const overlapping = findActiveSessionsByCwdOverlap(cwd);
  if (overlapping.length > 0) {
    const s = overlapping[0]!;
    process.stderr.write(
      `Error: active session ${s.state.sessionId} in ${s.state.cwd} overlaps new cwd ${cwd}; ` +
        `run "do-until cancel --session ${s.state.sessionId}" to start a new one.\n`,
    );
    process.exitCode = 1;
    return;
  }

  pruneTerminalSessions(cwd);

  const state = createSession({
    actionPrompt,
    checkPrompt,
    cwd,
    maxIterations: max,
    toolVersion: VERSION,
  });

  // Clean staging dir if both files are under ~/.until/tmp/
  const tmpRoot = canonicalizeCwd(`${untilRoot()}/tmp`);
  const canonAction = canonicalizeCwd(actionFile);
  if (canonAction === tmpRoot || canonAction.startsWith(tmpRoot + "/")) {
    const stageDir = dirname(canonAction);
    if (stageDir !== tmpRoot && stageDir.startsWith(tmpRoot + "/")) {
      const canonCheck = checkFile ? canonicalizeCwd(checkFile) : null;
      if (!canonCheck || canonCheck.startsWith(tmpRoot + "/")) {
        try {
          rmSync(stageDir, { recursive: true, force: true });
        } catch {
          // best-effort
        }
      }
    }
  }

  process.stdout.write(`session: ${state.sessionId}\n`);
  process.stdout.write(renderStartBanner(state) + "\n");
}
