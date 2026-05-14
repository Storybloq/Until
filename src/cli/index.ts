import { handleSetup } from "./commands/setup.js";
import { handleStart } from "./commands/start.js";
import { handleReport } from "./commands/report.js";
import { handleStatus } from "./commands/status.js";
import { handleCancel } from "./commands/cancel.js";
import { handleHookStop } from "./commands/hook-stop.js";
import { VERSION } from "../version.js";

const [command, ...args] = process.argv.slice(2);

switch (command) {
  case "setup":
    handleSetup(args);
    break;
  case "start":
    handleStart(args);
    break;
  case "report":
    handleReport(args);
    break;
  case "status":
    handleStatus(args);
    break;
  case "cancel":
    handleCancel(args);
    break;
  case "hook-stop":
    handleHookStop();
    break;
  case "--version":
  case "-v":
    process.stdout.write(`do-until ${VERSION}\n`);
    break;
  case "--help":
  case "-h":
  case undefined:
    process.stdout.write(`do-until ${VERSION}

Usage:
  do-until setup [--remove]           Install/uninstall slash command and Stop hook
  do-until start --action-file <path> [--check-file <path>] [--max N]
  do-until report --session <id> --verdict approve|request_changes [--findings-file <path>|--findings-stdin]
  do-until status [--session <id>] [--reclaim]
  do-until cancel --session <id>
  do-until cancel --all-done          Prune all terminal sessions
  do-until hook-stop                  (internal) Called by Stop hook wrapper
`);
    break;
  default:
    process.stderr.write(`Unknown command: ${command}\nRun "do-until --help" for usage.\n`);
    process.exitCode = 1;
}
