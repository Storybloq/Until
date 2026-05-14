import { existsSync, mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const COMMAND_DIR = join(homedir(), ".claude", "commands");
const COMMAND_FILE = join(COMMAND_DIR, "until.md");

const SLASH_COMMAND_BODY = `Run a convergence loop for the user's request.

Usage: /until [--check "CHECK DESCRIPTION"] [--max N] <action text>

Parsing: Flags (--max, --check) must appear before the action text. Once a non-flag
token is seen, everything from that point on is the action text. Quotes around
the action text are optional and stripped if present.

Behavior:
1. Parse $ARGUMENTS yourself: separate flags (--max N, --check "..."), action text,
   and (optionally) check text. If --check is not provided, use this default:
   "Identify the most falsifiable evidence that the action succeeded (a test
   passing, a command exiting 0, an absence of a specific string in output).
   Run that check. Report approve only if the evidence supports success;
   otherwise report request_changes with concrete findings."
   If --max is not provided, default to 5.

2. You MUST do these tool calls as your FIRST actions, in this EXACT order. Do
   not do anything else until step 2d succeeds.

   a. Use the Bash tool to run:
      mkdir -p "$HOME/.until/tmp" && STAGE=$(mktemp -d "$HOME/.until/tmp/XXXXXX") && echo "STAGE=$STAGE"
      Read the printed value after STAGE=; call it <STAGE> in the next steps.
      The directory is created with mode 0700 (user-only).

   b. Use the Write tool to save the parsed action text (raw, no escaping) to
      \`<STAGE>/action.txt\`.

   c. Use the Write tool to save the check text (raw, no escaping) to
      \`<STAGE>/check.txt\`.

   d. Use the Bash tool to run:
      do-until start --action-file "<STAGE>/action.txt" --check-file "<STAGE>/check.txt" --max <N>

   File-based arg passing (instead of \`--action "..."\`) keeps user text completely
   off the shell command line, so quotes, backticks, \`$(...)\`, newlines, and other
   metacharacters are handled literally. \`do-until start\` removes <STAGE> after
   reading the files.

   If step 2d returns non-zero, STOP IMMEDIATELY and report the exact error.
   Do not begin working on the action.

3. Print the action prompt to the user and begin working. The session id is
   recorded in state.json and the Stop hook re-supplies the exact
   \`do-until report --session <id> --verdict ...\` invocation in every check
   prompt; you do not need to memorize it.

Iteration 1's prompt is the raw action text. Iterations 2..N include a preamble,
findings from the previous iteration, and the iteration count. The Stop hook
delivers these into your context automatically. You do not loop manually.

After this turn, the Stop hook drives the rest of the loop. You will be re-prompted
automatically with the check phase, then back to action if request_changes is
reported, until either approve is reported or max iterations is hit.

User input: $ARGUMENTS`;

export function installSlashCommand(): "installed" | "updated" {
  const existed = existsSync(COMMAND_FILE);
  mkdirSync(COMMAND_DIR, { recursive: true });
  writeFileSync(COMMAND_FILE, SLASH_COMMAND_BODY, "utf-8");
  return existed ? "updated" : "installed";
}

export function removeSlashCommand(): boolean {
  if (!existsSync(COMMAND_FILE)) return false;
  unlinkSync(COMMAND_FILE);
  return true;
}
