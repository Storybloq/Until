# do-until

Convergence-loop tool for Claude Code. Automates "do, check, repeat" cycles using a Stop hook and state file.

```
/until "Fix all lint warnings"
```

The same Claude session does the action and the check. A Stop hook reads a state file between turns and decides whether to block the agent with a new prompt or let it stop. The loop ends when the agent reports `approve` or hits an iteration cap.

## Install

```bash
npm install -g do-until
do-until setup
```

## Usage

In Claude Code, type `/until` followed by your task:

```
/until "Make all tests pass"
/until --max 3 "Fix all TypeScript errors"
/until --check "npm run lint exits 0" "Fix lint warnings"
```

Type `do-until` in bash for CLI commands:

```bash
do-until status          # show active sessions
do-until cancel --session <id>
```

The slash command is `/until` (no shell involved). The CLI binary is `do-until` (avoids bash keyword conflict with `until`).

## How it works

1. `/until` writes action + check to temp files, calls `do-until start`
2. Agent works on the task, then naturally ends its turn
3. Stop hook fires, transitions state to CHECK, blocks the agent with a check prompt
4. Agent verifies its work, calls `do-until report --session <id> --verdict approve|request_changes`
5. If `request_changes`: loop back to step 2 with findings
6. If `approve`: let the agent stop — done

## Convergence quality

`do-until` works best with **falsifiable checks**: lint exits 0, tests pass, typecheck clean, specific string absent from output. The agent grades its own work (single-model), so subjective checks ("is this well-designed?") produce correlated review. Anchor on mechanical evidence.

## Privacy

All data stays local in `~/.until/`. No telemetry, no cloud sync. `do-until cancel --session <id>` clears state and logs.
