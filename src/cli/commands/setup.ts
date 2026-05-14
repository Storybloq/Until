import { mkdirSync } from "node:fs";
import { installSlashCommand, removeSlashCommand } from "../../install/slash-command.js";
import {
  installWrapper,
  removeWrapper,
  registerStopHook,
  removeStopHook,
  detectConflictingSyncStopHooks,
} from "../../install/stop-hook.js";
import { untilRoot } from "../../state/store.js";

export function handleSetup(args: string[]): void {
  const remove = args.includes("--remove");

  if (remove) {
    const hookResult = removeStopHook();
    if (hookResult === "removed") {
      process.stdout.write("Stop hook removed from settings.json\n");
    }

    const wrapperRemoved = removeWrapper();
    if (wrapperRemoved) {
      process.stdout.write("Wrapper script removed\n");
    }

    const commandRemoved = removeSlashCommand();
    if (commandRemoved) {
      process.stdout.write("Slash command removed\n");
    }

    if (hookResult !== "removed" && !wrapperRemoved && !commandRemoved) {
      process.stdout.write("Nothing to remove (already clean).\n");
    } else {
      process.stdout.write("do-until uninstalled.\n");
    }
    return;
  }

  mkdirSync(untilRoot(), { recursive: true });

  const cmdResult = installSlashCommand();
  process.stdout.write(`Slash command ${cmdResult} at ~/.claude/commands/until.md\n`);

  installWrapper();
  process.stdout.write("Wrapper script installed at ~/.until/bin/do-until-hook-stop\n");

  const hookResult = registerStopHook();
  switch (hookResult) {
    case "registered":
      process.stdout.write("Stop hook registered in ~/.claude/settings.json\n");
      break;
    case "exists":
      process.stdout.write("Stop hook already registered\n");
      break;
    case "skipped":
      break;
  }

  const conflicts = detectConflictingSyncStopHooks();
  if (conflicts.length > 0) {
    process.stderr.write(
      "\nWarning: detected other synchronous Stop hooks that may conflict:\n",
    );
    for (const c of conflicts) {
      process.stderr.write(`  ${c}\n`);
    }
    process.stderr.write(
      "If loops behave oddly, check these hooks. See 'do-until status' for details.\n",
    );
  }

  process.stdout.write("\nDone! Type /until in Claude Code to start a convergence loop.\n");
}
