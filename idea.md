# `do-until`: a Claude Code convergence-loop tool

## The idea

Run a "do this, then check it, then do again if not converged" loop natively inside a Claude Code session. The same Claude session does both the action and the check (single-model). A Stop hook reads a state file between turns and decides whether to let the agent stop or block it with a new prompt. The loop ends when the agent reports `approve` or hits a max-iteration cap.

This is for tasks that aren't done in one shot:
- "Fix all lint warnings until clean"
- "Make all the tests pass"
- "Address every finding in this PR"
- "Refactor X until type errors are gone"
- "Apply all suggestions from a code review"

Today users hand-run these by manually re-prompting Claude after each pass. `do-until` automates the re-prompting.

## Why not the built-in `/loop`?

`/loop` is time-based. It re-fires on an interval (`ScheduleWakeup` or `CronCreate` under the hood). What we want is condition-based: keep going until the agent itself reports the goal is met.

## Why not just write a Stop hook?

You can. The primitive is there: Claude Code Stop hooks can return `{"decision": "block", "reason": "..."}` to force the agent to keep going. The problem is that every use case has to reinvent the state model, the verdict protocol, the max-iteration cap, the findings propagation, and the install ergonomics. `do-until` packages all of that into one install.

## Design guardrails (deliberate choices)

The decisions below have been made carefully. Several of them will look like oversights, bad practice, or "obvious places to simplify" to a fresh reader. They are not. Each has a recorded reason, often grounded in empirical findings that contradict the docs. **If you find yourself reaching for one of these "improvements," re-read the linked section before changing anything.**

| Choice | Why | Where it's discussed |
|---|---|---|
| Stop hook context injection uses TOP-LEVEL `reason`, NOT `hookSpecificOutput.additionalContext` | The Claude Code schema does not include a Stop variant in `hookSpecificOutput`; returning it causes the entire output to be rejected with a validation error. The field name `reason` is misleading (it reads like a label) but `reason` IS what the agent reads on its next turn. Verified empirically on Claude Code 2.1.141. | Empirical verification; Stop hook decision logic |
| `stopReason` field is documented elsewhere but NOT used here | Empirically: when sent alone, the agent receives a block without instruction and gives up. When sent alongside `reason`, the agent follows `reason` and ignores `stopReason`. Likely a UI/telemetry field. Do not add it. | Empirical verification |
| `decision: block` is invalid without a NON-EMPTY `reason` | An empty/missing `reason` puts the agent in a confused state where it knows something blocked it but has no instruction. `render_*` functions ASSERT `reason` is non-empty; on assertion failure, log + pass through rather than send a malformed block. | Failure modes; Stop hook decision logic |
| `cwd` matching uses TWO different rules: symmetric at `start`, asymmetric at the hook | They have different jobs. `start` is doing collision detection (forbid nested loops in overlapping file trees). The hook is doing session resolution given a cwd (longest ancestor + claudeSessionId discrimination). Unifying these breaks one of the two. | State lifecycle |
| User text NEVER traverses a shell | Quoting, backticks, `$()`, newlines, and metacharacters are common in real prompts (lint findings literally contain shell syntax). File-based passing via `--action-file` and `--findings-file` is the ONLY injection-free path. Do not replace with `--action "..."`, env-var passing, or naive stdin piping. | Slash command argument parsing |
| Slash command lives at `~/.claude/commands/`, NOT `~/.claude/skills/` | Skills' `!command` syntax (which would let us pre-execute `do-until start` deterministically) is itself shell-interpolated. Moving paths just relocates the shell-injection problem. The file-based design fixes it regardless of path. Do not move to `skills/` without redesigning the arg-passing. | Slash command execution: soft-contract caveat |
| Stop hook is registered SYNCHRONOUSLY (no `async: true` in settings.json) | Async hooks run alongside but do NOT drive `decision: block`. The whole loop depends on the hook blocking. Setting `async: true` silently breaks the loop. | Components |
| `revision` counter is for CAS only, NOT ordering | Each write reads on-disk revision, compares to in-memory, increments, writes. Mismatch = abort. `revision` is NOT a logical clock; do not use it for event ordering, UI, or sourcing. Use `history[].ts` (ISO timestamps) for ordering. | State file shape; Stop hook decision logic |
| Corrupt state files are QUARANTINED, not deleted | "Clean up by deleting" loses the only evidence of why corruption happened. Renaming to `state.corrupt.<ts>.json` keeps it inspectable via `do-until status`. Disk cost is trivial. | Failure modes |
| Single-model in v1 (no `--reviewer codex` flag) | The agent grades its own work. README anchors examples on falsifiable checks (`lint` exits 0, tests pass). Cross-model review fits cleanly as a v1.1 `--reviewer` flag built on the same state machine. Adding it in v1 doubles the install surface (codex-bridge dependency) before demand is established. | Honest concerns; Scope |
| State lives in `~/.until/`, not in the project's `.git/` or `.story/` | Same do-until session may target a non-git, non-project directory. Global per-user session pool; per-Claude-window ownership via `claudeSessionId`. Tying state to project boundary adds coupling without paying for itself. | Scope; State lifecycle |
| No MCP server in v1 | Same primitives could be re-exposed as MCP tools. They will not be in v1 because Bash + state-file is enough, and MCP adds install steps (registering do-until's MCP server in Claude Code settings) without unlocking anything the loop actually needs. | Scope |
| `pendingVerdict` is FIRST-WRITE-WINS | If the agent calls `report --verdict approve` then `report --verdict request_changes` in the same turn, the second call errors. The first verdict stands. Prevents oscillation mid-turn. | CLI commands |
| Hook process timeout (5 seconds) is enforced by the WRAPPER, NOT inside the Node CLI | A Node-internal timeout cannot recover from Node itself hanging (event-loop starvation, blocking FS call on a stuck mount). The wrapper script spawns Node with an external SIGTERM timer. Moving the timeout inside Node defeats the purpose. | Components; Failure modes |
| `stop_hook_active` flag from stdin is observed but NOT consumed | Logged for debugging (so you can confirm a continuation chain). The state machine does NOT depend on it for correctness. Do not branch on it. | Stop hook decision logic |
| Other top-level Stop hook output fields (`continue`, `suppressOutput`, `systemMessage`, `terminalSequence`) are unused | Considered during the spike. `continue` and `suppressOutput` could be useful for UX polish (e.g., hide the block notice from the user). v1 does not need them; revisit in v1.1 if user complaints surface. | Stop hook decision logic |

## State machine

```
                       /until "..."
                            │
                            ▼
                  ┌────────────────┐
              ┌──▶│     ACTION     │
              │   └───────┬────────┘
              │           │ turn ends (Stop hook fires)
              │           ▼
              │   ┌────────────────┐
              │   │     CHECK      │
              │   └───────┬────────┘
              │              │ turn ends after `do-until report --verdict X`
              │              ▼
              │     ┌────────────────┐
              │     │ verdict check  │
              │     └─┬────────────┬─┘
              │       │            │
              │  request_changes   │  approve
              │   (iter < max)     │
              │       │            ▼
              └───────┘       ┌────────┐
                              │  DONE  │
                iter ≥ max:   └────────┘
                       │
                       ▼
                  ┌────────┐
                  │ STUCK  │ ──▶ (blocks once with closure,
                  └────────┘      then STUCK_ANNOUNCED → pass through)
```

## User experience

```
$ /until "Fix all lint warnings"

(slash command body runs; agent's first tool calls:)
  Bash  mkdir -p "$HOME/.until/tmp" && STAGE=$(mktemp -d "$HOME/.until/tmp/XXXXXX")
  -> STAGE=/Users/foo/.until/tmp/abc123      (mode 0700; user-only)
  Write $STAGE/action.txt -> "Fix all lint warnings"
  Write $STAGE/check.txt  -> <default check prompt>
  Bash  do-until start --action-file $STAGE/action.txt \
                       --check-file  $STAGE/check.txt --max 5
  -> "session: a1b2c3"
  (start reads files, copies into state.json, removes $STAGE)

[do-until] session a1b2c3, iteration 1/5
[do-until] working: Fix all lint warnings

(agent edits files for a few turns, then naturally ends turn)

(Stop hook fires; agent's next turn opens with:)
[do-until] Verify your work on iteration 1/5. The goal: Fix all lint warnings.
When done, call ONE of:
  do-until report --session a1b2c3 --verdict approve
  do-until report --session a1b2c3 --verdict request_changes --findings-file <path>

(agent runs `npm run lint`, finds 2 warnings, calls:)
$ FSTAGE=$(mktemp -d "$HOME/.until/tmp.XXXXXX")
$ printf 'src/foo.ts:42 unused var\nsrc/bar.ts:13 missing semi\n' > $FSTAGE/findings.txt
$ do-until report --session a1b2c3 --verdict request_changes --findings-file $FSTAGE/findings.txt

(agent ends turn. Stop hook reads verdict, iter < cap, blocks with:)
[do-until] iteration 2/5. The goal: Fix all lint warnings. Address these findings:
  - src/foo.ts:42 unused var
  - src/bar.ts:13 missing semi
(then the agent resumes work)

(loop continues until `approve` or iter hits 5)
```

## Components

| Component | Lives at | Job |
|---|---|---|
| CLI binary | `$(npm bin -g)/do-until` | `start`, `report`, `status`, `cancel`, `setup`, `hook-stop` |
| Slash command | `~/.claude/commands/until.md` (user-scope) or `.claude/commands/until.md` (project-scope). Future-proof alternative: `~/.claude/skills/until/SKILL.md` | Parses `/until` input, calls `do-until start`, prints action prompt |
| Stop hook | `~/.claude/settings.json` -> `Stop[].hooks[]` (nested: `{ matcher: "", hooks: [{ type: "command", command: "..." }] }`) | Delegates to `~/.until/bin/do-until-hook-stop` (absolute-path wrapper). Reads state, returns `{"decision": "block", "reason": "<full next-turn prompt>"}` or no output to pass through. Never uses `hookSpecificOutput` (Claude Code's schema does not accept it for Stop hooks; see spike results below). Registered synchronously (no `async: true`) so that `decision: block` drives the agent. The wrapper enforces a 5-second SIGTERM timeout on the underlying Node process: on timeout, the wrapper kills the child, logs to `~/.until/last-error.log`, and exits 0 (pass through). 5s rather than 2s leaves margin for cold-filesystem scans and CAS retries on a loaded machine; the agent is between turns either way so the user-visible cost of a longer cap is invisible. |
| State file | `~/.until/sessions/<session-id>/state.json` | Session state, keyed by do-until session ID; ownership claimed via `claudeSessionId` (Claude Code's `session_id`) on first Stop hook fire |
| Session log | `~/.until/sessions/<session-id>/log.jsonl` | Append-only audit trail for `do-until status` |

## State file shape

```ts
type UntilState = {
  schemaVersion: 1;                           // bump on breaking changes; CLI errors on mismatch
  toolVersion: string;                        // do-until version that wrote this state (e.g. "0.1.0")
  revision: number;                           // monotonic counter; incremented on every write. Used for CAS on concurrent writes.
  sessionId: string;                          // do-until session id; also the directory name
  cwd: string;                                // canonicalized absolute path (storage key for cwd-scoped matching)
  claudeSessionId: string | null;             // Claude Code session_id from hook stdin; claimed on first Stop hook fire. Equivalent identity to transcript_path; we use session_id because it is shorter and stable.
  createdAt: string;                          // ISO timestamp
  updatedAt: string;                          // ISO timestamp of last write
  state: "ACTION"                             // agent is in the action phase
       | "CHECK"                              // agent is in the check/verify phase
       | "DONE"                               // terminal: converged
       | "STUCK"                              // terminal: max iterations hit; closure delivered, awaiting next turn
       | "STUCK_ANNOUNCED";                   // terminal: closure acknowledged
  iteration: number;                          // 1-indexed
  maxIterations: number;                      // default 5
  reminderCount: number;                      // times CHECK fired without a verdict; resets on each new CHECK entry
  actionPrompt: string;                       // user-supplied; passed in via --action-file (never via shell args)
  checkPrompt: string;                        // user-supplied or default template; passed via --check-file
  pendingVerdict?: {                          // written by `do-until report`; first write wins -
    verdict: "approve" | "request_changes";   // subsequent calls in the same turn error out
    findings: string[];                       // one finding per element; from --findings-file (newline-split, trimmed, empties skipped) or --findings-stdin. v1 does NOT support multi-line findings; agent collapses to "; " or single-line JSON.
    reportedAt: string;
  };
  history: Array<{                            // capped at 20 entries in state.json; full audit in log.jsonl
    iteration: number;
    verdict: "approve" | "request_changes";
    findings: string[];                       // same shape as pendingVerdict.findings
    ts: string;
  }>;
};
```

## CLI commands

| Command | Behavior |
|---|---|
| `do-until setup` | Installs slash command at `~/.claude/commands/until.md`, registers Stop hook via identifier-scoped merge into the nested `Stop[].hooks[]` structure (walks into the `hooks` array within each Stop entry, locates by command string containing `do-until-hook-stop`, appends or updates without clobbering siblings like Storybloq's). Registers the hook synchronously (no `async: true`) so `decision: block` drives the agent. Creates `~/.until/`, writes `~/.until/bin/do-until-hook-stop` wrapper with absolute interpreter path. Validates PATH and warns if the binary isn't reachable. Detects conflicting project-scope (`.claude/settings.json`) Stop hooks in cwd and reports them. Idempotent. |
| `do-until setup --remove` | Removes the Stop hook entry from `settings.json` (only its own entry, leaving other hooks intact), deletes the slash command file and `~/.until/bin/do-until-hook-stop`. Idempotent. |
| `do-until start --action-file <path> [--check-file <path>] [--max 5]` | Precondition: verifies the Stop hook is registered in `~/.claude/settings.json`; aborts with "run `do-until setup` first" if missing. Reads action and optional check from file paths. **User text NEVER flows through shell args** (avoids injection on quotes, backticks, `$()`, newlines). Canonicalizes cwd (resolves symlinks). Scans active sessions ({ACTION, CHECK, STUCK}) for cwd overlap in **either direction** (existing.cwd contains new cwd, OR new cwd contains existing.cwd, OR equal); if any: errors with the blocking session id. Symmetric overlap rule forbids nested loops in v1 (both /repo and /repo/subpkg cannot have active sessions simultaneously); unrelated paths and sibling subpaths (`/repo/pkgA` + `/repo/pkgB`) are allowed. Prunes terminal sessions per retention. Generates a session ID. Writes state file atomically (`O_CREAT\|O_EXCL`) as `ACTION`, `iteration: 1`, `revision: 1`, `claudeSessionId: null`. Prints `session: <id>` to stdout (diagnostic only; the Stop hook re-supplies the exact `report` invocation in every check prompt). Rejects `--max 0` (`--max 1` is valid: single action + single check, no loop). After successfully reading the action/check files, if both paths live under `~/.until/tmp/`, `do-until start` removes the shared parent staging directory; files outside `~/.until/tmp/` are left in place. |
| `do-until report --session <id> --verdict approve\|request_changes [--findings-file <path>\|--findings-stdin]` | Requires explicit `--session <id>` (the Stop hook renders the exact invocation including the session id into the agent's check prompt). Findings come from a file or stdin, never shell args. **Findings file format (v1):** one finding per line; lines are trimmed; empty lines are skipped. Multi-line findings are NOT supported in v1; the agent collapses internal newlines to `; ` or wraps in single-line JSON if it needs to capture multi-line output (e.g., a test stack trace). Reasoning: keeps render-into-prompt logic trivial and avoids per-line/JSON ambiguity at the CLI boundary. Validates the session is in `CHECK` state (otherwise errors). **First write wins:** if `pendingVerdict` already exists for this iteration, errors. Uses revision-counter CAS: reads state, compares revision, increments, atomically writes; on revision mismatch (concurrent write), throws immediately. No retry — revisions are monotonic, so a second read cannot recover a stale in-memory revision. |
| `do-until status [--session <id>]` | Pretty-prints session state plus last few history entries. Without `--session`, lists all sessions for the canonicalized cwd (active first, then most-recent terminal). Detects orphaned sessions (claimed `claudeSessionId` but the corresponding Claude transcript file is missing on disk) and prompts the user to release. Verifies the Stop hook is registered in `settings.json`; warns loudly if missing with "run `do-until setup` to repair." Surfaces any quarantined corrupt state files (`state.corrupt.<ts>.json`) under each session directory. |
| `do-until status --session <id> --reclaim` | Clears `claudeSessionId` on an orphaned session, allowing the next Stop hook fire from any window to re-claim it. |
| `do-until cancel --session <id>` | Removes the named session's state file and session log. Stop hook will pass through cleanly on next turn for that Claude Code window. Without `--session`, errors and prints the active sessions in this cwd so the user can pick. |
| `do-until cancel --all-done` | Prunes all terminal sessions (`DONE`, `STUCK_ANNOUNCED`) globally. Leaves active sessions untouched. |
| `do-until hook-stop` | (Internal) Called via `~/.until/bin/do-until-hook-stop`. Reads `session_id`, `transcript_path`, `cwd`, and `stop_hook_active` from stdin JSON. Matches sessions by path-boundary cwd containment (state.cwd equals input.cwd, or input.cwd starts with state.cwd plus `/`), prefers longest match, errors on tie. Returns `{"decision": "block", "reason": "<full agent prompt>"}` or no output to pass through. On any error: logs to `~/.until/last-error.log` and passes through (never traps the agent). |

## State lifecycle

States by category:

- **Active** (matched by the hook; blocks new `start` in the same cwd): `ACTION`, `CHECK`, `STUCK`
- **Terminal** (ignored by the hook; allowed for a new `start` in the same cwd): `DONE`, `STUCK_ANNOUNCED`

Retention:

- Keep the 10 most recent terminal sessions per canonicalized cwd.
- Older terminal sessions are pruned during `do-until start` and `do-until setup`.
- `do-until cancel --all-done` prunes all terminal sessions globally.

`do-until start` sequence in a cwd:

1. Canonicalize cwd (resolve symlinks, normalize).
2. Scan `~/.until/sessions/*/state.json` for cwd OVERLAP using a symmetric
   path-boundary rule: a session overlaps the new cwd when (state.cwd == new cwd)
   OR (new cwd starts with state.cwd + "/") OR (state.cwd starts with new cwd + "/").
3. If any overlapping session is in `{ACTION, CHECK, STUCK}`: error with the
   blocking session id ("active session `<id>` in `<state.cwd>` overlaps new cwd
   `<new cwd>`; run `do-until cancel --session <id>` to start a new one").
4. Prune overlapping terminal sessions beyond the retention cap.
5. Create a new session directory with `O_CREAT|O_EXCL` on `state.json`.

The symmetric overlap rule means nested loops (`/repo` and `/repo/subpkg`
simultaneously) are not permitted in v1. They would be editing overlapping
file trees and the two loops' checks could mask each other's findings.
Sibling subpaths (`/repo/pkgA` and `/repo/pkgB`) are allowed because their
file trees do not overlap. If a user genuinely needs nested loops, v1.1 can
add an `--allow-nested` flag.

The Stop hook uses a DIFFERENT (asymmetric, ancestor-only) match rule because
once sessions exist, the hook is resolving "which session does this turn-end
belong to?" given the current cwd. Longest ancestor match + claudeSessionId
discrimination handles that. See the Stop hook decision logic section.

`do-until report` and `do-until cancel` always require an explicit `--session <id>`
because cwd-based resolution alone can be ambiguous (retained terminal sessions,
races with concurrent `start`). The session id is rendered into every Stop-hook
check prompt, so the agent always has it on hand.

## Stop hook decision logic

```
On every Stop hook fire:
  input = JSON.parse(stdin)
  # input fields (verified empirically):
  #   session_id, transcript_path, cwd, permission_mode,
  #   hook_event_name="Stop", stop_hook_active, last_assistant_message

  # Hook output format for Stop hooks (verified empirically on Claude Code 2.1.141):
  #   { "decision": "block", "reason": "<full next-turn prompt>" }
  #
  # The `reason` field is what the agent reads on its next turn. Despite the
  # name, this is the context-injection field for Stop hooks. Confirmed by
  # spike: agent reliably says exactly what `reason` instructs.
  #
  # DO NOT use `hookSpecificOutput.additionalContext` for Stop hooks. The
  # schema does not include a Stop variant; the entire output is rejected
  # with a validation error and the hook is treated as if it had no opinion.
  #
  # `stopReason` field exists but does NOT inject context (separate spike).
  # It is probably for UI/telemetry. Do-until ignores it.
  #
  # `reason` is REQUIRED when returning `decision: block`. A block with no
  # reason puts the agent in a confused state ("a hook blocked me but didn't
  # tell me what to do") and it may give up.
  block(promptText) = { decision: "block", reason: promptText }

  # `stop_hook_active` is informational: false on first fire, true on every
  # fire after a `decision: block`. The state machine doesn't depend on it
  # but it's logged for debugging.

  # Match sessions by path-boundary cwd containment, longest match wins.
  # NOT a string prefix match (which would match /repo/app against /repo/application).
  cwd = canonicalize(input.cwd)   // resolve symlinks, normalize
  matches = scan ~/.until/sessions/*/state.json
    where (state.cwd == cwd OR cwd startsWith state.cwd + "/")
    and state.state in {ACTION, CHECK, STUCK}

  if no matches:
    pass through (no active do-until session for this cwd)

  if multiple matches:
    sort by length(state.cwd) descending
    if matches[0].cwd length == matches[1].cwd length:
      log "ambiguous session match: " + ids of matching sessions
      pass through  // never guess
    state = matches[0]
  else:
    state = matches[0]

  # Session ownership: bind to one Claude Code session on first contact.
  if state.claudeSessionId == null:
    state.claudeSessionId = input.session_id
    bump_revision_and_write(state)   // CAS; on conflict log + pass through
  else if state.claudeSessionId != input.session_id:
    pass through (different Claude Code session - not our loop)

  # All `reason` strings must be self-contained: preamble, original action
  # prompt, iteration count, recent findings, AND the exact `do-until report`
  # invocation (including --session <id>). The agent may be post-compaction
  # with zero memory of the loop.
  #
  # Output budget: render_* functions truncate to 9,000 chars defensively
  # (Claude Code's 10,000-char global JSON cap). See "Hook output budget" below.

  switch state.state:

    case ACTION:
      # Agent just finished an action turn. Push to check phase.
      state.state = CHECK
      state.reminderCount = 0
      bump_revision_and_write(state)
      return block(render_check_prompt(state))
      # render_check_prompt includes: preamble, original action prompt,
      # iteration N/max, the check instructions, AND the exact invocation:
      #   do-until report --session <id> --verdict approve
      # or:
      #   do-until report --session <id> --verdict request_changes --findings-file <path>

    case CHECK:
      if not state.pendingVerdict:
        state.reminderCount += 1
        if state.reminderCount > 3:
          state.state = STUCK
          bump_revision_and_write(state)
          return block(render_stuck_closure(state,
            cause: "agent failed to report verdict after 3 reminders"))
        bump_revision_and_write(state)
        return block(render_check_reminder(state))

      verdict = state.pendingVerdict.verdict
      state.history.push({...state.pendingVerdict, iteration: state.iteration})
      if state.history.length > 20: state.history = state.history.slice(-20)
      state.pendingVerdict = null

      if verdict == "approve":
        state.state = DONE
        bump_revision_and_write(state)
        pass through (loop is done, let the agent stop)

      if state.iteration >= state.maxIterations:
        state.state = STUCK
        bump_revision_and_write(state)
        return block(render_stuck_closure(state))

      # request_changes path: loop again
      state.iteration += 1
      state.state = ACTION
      bump_revision_and_write(state)
      return block(render_action_prompt_with_findings(state))

    case STUCK:
      # The post-mortem closure block was delivered on the prior hook fire.
      # On THIS fire, the agent has either written a post-mortem in the
      # blocked turn or ignored the request. Either way, we transition to
      # the terminal state and let the agent stop. The post-mortem is a
      # courtesy ask, NOT a hard requirement; compliance is not enforced.
      state.state = STUCK_ANNOUNCED
      bump_revision_and_write(state)
      pass through

    # DONE and STUCK_ANNOUNCED are filtered above (not in the match set).
    # If somehow reached, pass through silently.

  # Write discipline:
  #   bump_revision_and_write(state) =
  #     1. Read on-disk state.json
  #     2. If on-disk revision != memory-loaded revision, CAS conflict:
  #        log to ~/.until/last-error.log, throw. Caller (hook-stop)
  #        catches, logs, and passes through. No retry — revisions are
  #        monotonic, so a re-read cannot recover a stale in-memory value.
  #     3. state.revision += 1; state.updatedAt = now()
  #     4. Write state.json.tmp, fdatasync, rename atomically.
  #
  # Corrupt state file (JSON parse fails):
  #   Quarantine: rename to state.corrupt.<ISO-timestamp>.json (preserves evidence).
  #   Log to ~/.until/last-error.log. Pass through.
  #   Do NOT delete. `do-until status` surfaces quarantined files.
  #
  # Any other exception: log + pass through. Never trap the agent.
```

## Hook output budget

Claude Code caps Stop hook JSON output at 10,000 characters globally (per docs).
The render functions that produce `reason` enforce a 9,000-char defensive budget.
Allocation within that budget:

- Preamble (you are in a do-until convergence loop; here is the goal): ~250 chars
- Original action prompt: up to 800 chars (truncate with ellipsis if longer; full
  text is preserved in `state.json` and accessible via `do-until status`)
- Iteration counter + state metadata (iter N/max, last verdict, etc.): ~150 chars
- The exact `do-until report --session <id> --verdict ...` invocation: ~250 chars
- Findings from the most recent iteration: the remaining ~7,500 chars

When findings exceed the budget, truncate with a tail marker:
`[... N more findings; see "do-until status --session <id>" for full list]`.

The agent works with a summary of recent findings inside the loop. The full
historical set lives in `state.json` (capped at 20 entries by the design) and
`log.jsonl` (full audit, no cap, gitignored).

## Slash command body

`~/.claude/commands/until.md`:

```markdown
Run a convergence loop for the user's request.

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
      mkdir -p "$HOME/.until" && STAGE=$(mktemp -d "$HOME/.until/tmp.XXXXXX") && echo "STAGE=$STAGE"
      Read the printed value after STAGE=; call it <STAGE> in the next steps.
      The directory is created with mode 0700 (user-only).

   b. Use the Write tool to save the parsed action text (raw, no escaping) to
      `<STAGE>/action.txt`.

   c. Use the Write tool to save the check text (raw, no escaping) to
      `<STAGE>/check.txt`.

   d. Use the Bash tool to run:
      do-until start --action-file <STAGE>/action.txt --check-file <STAGE>/check.txt --max <N>

   File-based arg passing (instead of `--action "..."`) keeps user text completely
   off the shell command line, so quotes, backticks, `$(...)`, newlines, and other
   metacharacters are handled literally. `do-until start` removes <STAGE> after
   reading the files.

   If step 2d returns non-zero, STOP IMMEDIATELY and report the exact error.
   Do not begin working on the action.

3. Print the action prompt to the user and begin working. The session id is
   recorded in state.json and the Stop hook re-supplies the exact
   `do-until report --session <id> --verdict ...` invocation in every check
   prompt; you do not need to memorize it.

Iteration 1's prompt is the raw action text. Iterations 2..N include a preamble,
findings from the previous iteration, and the iteration count. The Stop hook
delivers these into your context automatically. You do not loop manually.

After this turn, the Stop hook drives the rest of the loop. You will be re-prompted
automatically with the check phase, then back to action if request_changes is
reported, until either approve is reported or max iterations is hit.

User input: $ARGUMENTS
```

## Slash command argument parsing

The agent (not a shell) does the parsing on `$ARGUMENTS`. This matters because
shell-quoting semantics never apply: the user types `/until "Fix the $WHATEVER bug"`
and the agent reads the literal string, including `$WHATEVER`, before writing it
to `/tmp/do-until-action.txt` via the Write tool.

Parsing rules the agent follows:

1. Scan tokens left to right. Recognized flags (`--max N`, `--check "..."`) are
   consumed.
2. Once a non-flag token is encountered, stop scanning for flags. Everything from
   that token onward is the **action text**.
3. Quotes around the action text are optional and stripped if present.

Examples:
- `/until Fix all lint warnings` -> action: `"Fix all lint warnings"`, max: 5
- `/until --max 3 Fix all lint warnings` -> action: `"Fix all lint warnings"`, max: 3
- `/until --max 3 --check "npm run lint" Fix all lint warnings` -> action: `"Fix all lint warnings"`, max: 3, check: `"npm run lint"`
- `/until Fix all --check warnings` -> action: `"Fix all --check warnings"`, max: 5 (`--check` is NOT consumed because it follows a non-flag token)

The parser does not support `=` syntax (`--max=3`) or combined short flags. Flags
must precede the action text.

Because the action text never traverses a shell (the agent writes it to a file
with the Write tool, then `do-until start` reads the file), values containing
quotes, backticks, `$(...)`, newlines, `;`, `|`, or any other shell metacharacters
are handled literally. This is the core reason the design uses `--action-file`
instead of `--action "..."`.

## Verdict honesty is a check-prompt-engineering problem

The single-model design means the agent grades its own work. This is fine when the check enforces falsifiable evidence, and a real problem when it doesn't.

**Good checks** (falsifiable, mechanical):
- `npm run lint` exits 0
- `tsc --noEmit` produces 0 errors
- `grep -r "TODO" src/` returns nothing
- Test suite passes
- A specific string is absent from build output

**Bad checks** (subjective, correlated):
- "This code looks well-designed"
- "I think this is correct"
- "The refactoring improves readability"
- "All edge cases are handled"

The default check prompt already pushes falsifiability ("Identify the most falsifiable evidence that the action succeeded..."). The README should anchor every example around falsifiable evidence. This is the single biggest correctness lever in the tool: getting users to write falsifiable check prompts matters more than any state-machine refinement.

When no falsifiable check exists for a task, `do-until` is the wrong tool. Say so in the README.

## Failure modes

All failure modes follow one rule: **never block the agent due to a `do-until`-internal error.** A broken loop that silently stops is better than a broken loop that traps the agent in an infinite re-prompt.

All state file writes use atomic write (write to `.tmp`, `fsync`, rename). `do-until start` uses `O_CREAT|O_EXCL` for create-or-fail semantics. Despite this, the table below covers residual failure scenarios.

| Failure | Behavior |
|---|---|
| `do-until` binary not on PATH at hook fire time | `~/.until/bin/do-until-hook-stop` is a self-contained wrapper written by `do-until setup` with an absolute interpreter path. The Stop hook points here, not at the bare `do-until` command. `do-until setup` validates PATH at install time and warns if the binary isn't reachable. |
| Hook process hangs (disk I/O, lock contention, runaway logic) | Wrapper enforces a 5-second SIGTERM timeout on the underlying Node process. On timeout: kill the child, append a TIMEOUT entry to `~/.until/last-error.log`, exit 0 (pass through). Cap chosen with margin for cold-filesystem session scans + CAS retries; not user-facing (agent is between turns). Defense in depth against any failure mode that violates the "never trap the agent" invariant via hang rather than exception. |
| State file is corrupt JSON | Quarantine: rename to `state.corrupt.<ISO-timestamp>.json` (preserves evidence). Log to `~/.until/last-error.log`. Pass through. Do NOT delete. `do-until status` surfaces quarantined files so they can be inspected and removed. |
| Revision-counter CAS conflict (concurrent write) | Log to `~/.until/last-error.log` with the in-memory and on-disk revision values. Pass through. The loop stalls until the user re-pings the agent, at which point the next turn-end re-fires the hook on a fresh read. No silent corruption. |
| Disk write fails during state transition | Log to `~/.until/last-error.log`, pass through. The loop may stall but won't trap the agent. |
| Hook output exceeds 10,000-char cap | `render_*` functions enforce a 9,000-char defensive budget (see "Hook output budget"). If exceeded due to a bug, Claude Code drops the output and the agent stops; recoverable by re-pinging. |
| `decision: block` returned with empty or missing `reason` | The agent gets stuck in a confused state ("a hook blocked me but didn't tell me what to do") and may give up. Render functions ASSERT `reason` is non-empty and at least ~50 chars; on assertion failure, log and pass through rather than block. |
| `do-until report` called but no matching session or wrong state | Exit non-zero with a clear error message to stderr (e.g., "session <id> not found", "session is in DONE state, cannot report"). Agent sees the error output and can adjust. |
| `do-until hook-stop` itself throws | The wrapper catches top-level exceptions, logs to `~/.until/last-error.log`, and exits 0 (pass through). |
| Schema version mismatch | State file is quarantined (same as corrupt JSON) and a specific message is logged: "file has vX, current is vY. Run cancel to clear it." The session becomes invisible to the hook (pass through) and to `do-until status` until the quarantined file is inspected. Migration is not provided in v1. |
| Same-cwd path-boundary tie (two sessions with identical canonicalized cwds) | Should not happen if `start` enforces "no active session in this cwd" correctly. If it does (race during start), log + pass through. User recovers via `do-until status` and `do-until cancel --session <id>`. |

## Naming

The CLI binary is **`do-until`**. The slash command is **`/until`**.

`until` is a bash keyword (`until <cond>; do ...; done`). A binary named `until` syntax-errors in `bash -c "until report --verdict approve"`: the parser interprets `until` as the start of a loop statement and waits for the body. This is the default behavior of any bash invocation, not a rare edge case. Since the Claude Code Bash tool runs `bash -c "..."`, every agent invocation of the CLI would break.

`do-until` has no shell conflict. The slash command stays `/until` because Claude Code parses slash commands directly, no shell is involved. The split is a minor naming surprise that the README explains in one paragraph: type `/until` in Claude Code, type `do-until` in bash.

Alternative names considered:
- `until`: shell keyword conflict makes it unusable as a binary name
- `cycle`: no conflict, but doesn't convey the convergence-loop semantics
- `converge`: good fit but less memorable
- `loop`: already taken by Claude Code's time-based `/loop`

## Scope

**In scope:**
- `do-until setup` (idempotent install: slash command + Stop hook + state dir + PATH wrapper; detects conflicting sync Stop hooks)
- `do-until setup --remove` (idempotent uninstall: removes hook entry, slash command, wrapper)
- `do-until start --action-file <path> [--check-file <path>] --max 5` (file-based arg passing; with hook-registration precondition check; with active-session collision detection)
- `do-until report --session <id> --verdict approve|request_changes [--findings-file <path>|--findings-stdin]` (session id required; findings via file or stdin)
- `do-until status [--session <id>]` (pretty-prints state + history, detects orphaned sessions and missing hooks, surfaces quarantined corrupt state)
- `do-until status --session <id> --reclaim` (releases orphaned claudeSessionId)
- `do-until cancel --session <id>` (clears state file and session log for one session)
- `do-until cancel --all-done` (prunes terminal sessions globally)
- `do-until hook-stop` (internal, called via absolute-path wrapper)
- State file at `~/.until/sessions/<session-id>/state.json` with `schemaVersion`, `revision`, `toolVersion`, `claudeSessionId`
- History log at `~/.until/sessions/<session-id>/log.jsonl` (full audit trail; cleared on cancel)
- Quarantine for corrupt state files (rename to `state.corrupt.<ts>.json`; do NOT delete)
- Symmetric cwd overlap check at `start` (forbids nested active sessions); asymmetric longest-ancestor + claudeSessionId resolution at the Stop hook
- Revision-counter CAS on every state write
- 5-second wrapper SIGTERM timeout on the Stop hook (kill child + pass through on timeout)
- Staging dir under `~/.until/tmp/` (mode 0700) for action/check/findings file passing; removed by `do-until start` after read
- Custom check prompt via `--check-file`

**Out of scope:**
- MCP server: Bash + state file is enough; MCP adds install complexity without unlocking anything
- Cross-model check (Codex reviewing Claude's fix): single-model by design in v1
- Multiple concurrent active sessions with overlapping cwds: rejected at `start`; v1 forbids nested loops (use `--allow-nested` in v1.1 if demand exists)
- Web UI / dashboard
- Auto-resume across Claude Code restarts (out: session_id may change on `claude --continue`)
- Per-iteration timeout
- Non-Claude-Code client support
- Schema migration: a `schemaVersion` mismatch errors with "run cancel"

## Repo layout sketch

```
do-until/
├── package.json                          # do-until
├── README.md
├── LICENSE
├── src/
│   ├── cli/
│   │   ├── index.ts                      # entry, dispatch on subcommand
│   │   ├── commands/
│   │   │   ├── setup.ts
│   │   │   ├── start.ts
│   │   │   ├── report.ts
│   │   │   ├── status.ts
│   │   │   ├── cancel.ts
│   │   │   └── hook-stop.ts
│   │   └── prompts.ts                    # render_check_prompt, render_check_reminder, render_action_prompt_with_findings, render_stuck_closure
│   ├── state/
│   │   ├── types.ts                      # UntilState type
│   │   ├── store.ts                      # read/write/scan helpers
│   │   └── transitions.ts                # pure state machine logic (unit-testable)
│   └── install/
│       ├── slash-command.ts              # writes ~/.claude/commands/until.md
│       └── stop-hook.ts                  # merges ~/.claude/settings.json
├── test/
│   ├── transitions.test.ts               # state machine, no I/O
│   ├── hook-stop.test.ts                 # CLI integration test
│   └── e2e/                              # optional: scripted Claude Code session
└── tsup.config.ts                        # bundle to dist/cli.js with shebang
```

## Slash command execution: soft-contract caveat

The slash command body at `~/.claude/commands/until.md` is text that becomes the
agent's prompt. The agent decides whether to perform the Write + Bash calls in
step 2. If it fumbles (skips the step, mis-parses `$ARGUMENTS`, miswrites a path),
no session is created and the Stop hook passes through silently. The loop never
engages.

Mitigations in the design:
- Emphatic language ("You MUST do these tool calls as your FIRST actions").
- User text flows through file paths, not shell args - completely eliminates the
  shell-injection failure mode that would otherwise be the most likely fumble.
- `do-until start` validates hook registration and returns non-zero on missing.
- `do-until start` requires `--action-file` to exist and be readable; a missed
  Write tool call produces a clean failure rather than a corrupted session.
- The slash command instructs the agent to stop on non-zero exit.

Considered and rejected for v1: `!command` pre-execution syntax. Claude Code
docs document `!command` only for skills at `~/.claude/skills/<name>/SKILL.md`,
not for slash commands at `~/.claude/commands/<name>.md`. Moving to a skill
would unlock deterministic pre-execution, but `!command` is itself shell-interpolated,
so the shell-injection problem just relocates. The file-based design eliminates
the injection class entirely without moving paths.

Verdict for v1: stay at `commands/`, file-based arg passing, trust the agent to
obey the four-step "first action" instruction. The most dangerous failure modes
(injection, hook missing) are foreclosed by structure; remaining failure modes
("agent skips the start call entirely") produce silent no-ops with a `do-until status`
quickly revealing the absence of a session.

If empirical use shows the agent reliably misses the file-write step, revisit:
- Move to `~/.claude/skills/until/SKILL.md` and use `!command` with stdin
  redirection (avoiding env-var interpolation of user text).
- Or install as a single-tool MCP server (`until_start`) - forces structured
  arg passing and removes the agent's chance to fumble.

## Empirical verification (confirmed)

Tested on Claude Code 2.1.141 via headless `claude -p` in `/tmp/until-spike` on 2026-05-13.

**Stop hook re-fires after `decision: block`** - CONFIRMED.
A single `claude -p` invocation drove a 4-turn loop (3 blocks + 1 pass-through)
in 9.4 seconds for $0.04 in API costs. The hook fired exactly 4 times, the
counter advanced each fire, and the agent responded with the exact phrase the
hook's `reason` field instructed it to say on each iteration. The "loop primitive"
works.

**Context injection uses top-level `reason` field, NOT `hookSpecificOutput.additionalContext`** - CONFIRMED (with correction to prior design).
The first run of the spike used `hookSpecificOutput.additionalContext` (as the
doc previously specified). Claude Code rejected it:
```
Hook JSON output validation failed - hookSpecificOutput is missing required field "hookEventName"
```
The schema dump in that error lists `hookSpecificOutput` variants only for
`PreToolUse`, `UserPromptSubmit`, `PostToolUse`, and `PostToolBatch`. There is
no Stop variant. For Stop hooks, the top-level `reason` field IS the agent's
next-turn context. The design now uses `reason` exclusively.

**`stopReason` vs `reason` semantics** - CONFIRMED via separate spike.
Returning `stopReason` only (no `reason`) causes the agent to receive the block
WITHOUT any instruction. It says something like "It looks like a configured hook
blocked something. Since my response was just text as you requested, I can't
adjust to work around this." So `stopReason` does NOT inject context into the
agent. When both `reason` and `stopReason` are returned with different text,
the agent follows `reason` and ignores `stopReason`. Conclusion: `reason` is the
agent-facing field; `stopReason` is for something else (probably user-display
label or telemetry). Do-until uses only `reason`.

A practical corollary: `decision: block` WITHOUT a non-empty `reason` puts the
agent in a confused state. The render functions assert `reason` is non-empty.

**`stop_hook_active` flag is provided in hook stdin** - CONFIRMED.
First fire: `false`. All subsequent fires after a block: `true`. The design uses
this informationally; the state machine doesn't depend on it for correctness.

**`session_id` and `transcript_path` are stable across turns** - CONFIRMED within
the same Claude Code session. All 4 fires in the spike reported identical values.
The `session_id` (UUID; also the suffix of `transcript_path`) is the cleaner
identity key and is what `claudeSessionId` in state.json stores.

**Multi-hook composition** - CONFIRMED with caveat.
A user-level async Stop hook (Storybloq's `hook-status`, registered with
`async: true`) ran in parallel with the spike's synchronous hook on every
turn-end. No conflict; both completed independently. CAVEAT: only synchronous
(non-async) hooks drive `decision: block`. Async hooks run alongside but do
not influence the agent's flow. `do-until-hook-stop` is registered without
`async: true`.

**Schema validation is strict but graceful** - CONFIRMED.
A malformed hook output (wrong field name, missing required field) is logged
as a validation error and treated as if the hook had no opinion. The agent
proceeds with its normal stop, preserving the "never trap the agent" invariant
even when the hook itself emits bad JSON. Do-until still implements its own
exception-catching wrapper for defense in depth.

## Empirical questions still open (test before relying on)

**JSON output cap behavior at the 10K boundary.** The docs note a 10,000-char
global cap on hook output. Spike outputs were small (~200 chars). Write a hook
that emits exactly 10,001 chars of `reason` and observe whether the whole
output is rejected, the field is truncated, or some other behavior occurs. Render
functions truncate to ~9,000 chars defensively in the meantime.

**`session_id` behavior across `claude --continue` and `claude --fork-session`.**
If the user resumes or forks the conversation, does `session_id` stay the same
or change? If it changes, our ownership claim blocks the resumed window from
continuing the loop, and `do-until status --reclaim` is the manual recovery path.
Documented as a known limitation in v1.

**Stop hook timeout.** Claude Code lists `timeout` as a common field for hooks
but doesn't document the Stop default. If the hook hangs (e.g., a disk write
that blocks), what happens? Observed in the spike: hooks completed in ~50ms.
A pathological hook could hang for longer; the wrapper's 5s SIGTERM cap is
the active defense.

### Resolution plan

| Question | When to resolve | Why that timing |
|---|---|---|
| 10K boundary truncation | EARLY, during `state/store.ts` + `cli/prompts.ts` work | Gates the `render_*` budget. The defensive 9K cap is fine as a starting point but real behavior at the boundary (truncate vs reject) decides whether the cap can be tightened or needs more margin. 15-minute bench: hook script that emits exactly 10001 chars of `reason` and observes Claude Code's response in stream-json output. |
| `claude --continue` / `--fork-session` | DEFER | Documented as v1 known limitation. `do-until status --reclaim` is the manual recovery path. Test only if a user reports the limitation as painful in practice. |
| Stop hook hang cap | RESOLVED by design | The wrapper's 5s external SIGTERM is the cap; no separate test needed. If a user reports timeouts on real loops, bench and consider raising. |

None of these block starting implementation. The first one is the only test worth running before the render functions are finalized; the others are documented or already addressed by structural choices.

## Honest concerns

1. **Stop-hook composability.** `do-until setup` uses identifier-scoped merge: read `settings.json`, locate entries by command identifier (`do-until-hook-stop`), append or update without clobbering sibling hooks. Pattern borrowed from Storybloq's `setup-skill.ts`. Spike confirmed sync-vs-async composition: a user-level async Stop hook (Storybloq's `hook-status`, `async: true`) and a synchronous spike hook both fired on every turn-end without conflict. Async hooks run alongside but do not influence `decision: block`. The sync-vs-sync case (two tools both returning `decision: block`) is not characterized empirically. v1 stance: install regardless, but `do-until setup` scans existing Stop hook entries and prints a loud warning if any other sync block-capable hook is detected. `do-until status` surfaces the conflicting hook so the user can investigate if loops behave oddly. If a real conflict materializes in practice, v1.1 adds a `setup --strict` flag that refuses on conflict.

2. **Verdict honesty under single-model.** The agent is grading its own work. For falsifiable checks ("did `npm run lint` exit 0?") this is fine. For subjective checks ("is this code well-designed?") it's correlated review: the model evaluates its own output through the same priors that produced it. README should be honest about this: convergence quality scales with how falsifiable the check is.

3. **`/until` is a soft command, not a kernel.** If the user types something else mid-loop, the loop still fires (Stop hook intervenes regardless). That's desired behavior but might surprise users. `do-until status` should be loud and easy to find.

4. **~~PATH fragility for the hook.~~** Resolved: `do-until setup` writes `~/.until/bin/do-until-hook-stop` with an absolute interpreter path. The Stop hook points there, not at the bare `do-until` binary. `setup` validates PATH at install time and warns. See Failure modes section.

5. **~~Wrong hook output schema.~~** Resolved: the design uses top-level `reason` for Stop hook context injection. Previously the design specified `hookSpecificOutput.additionalContext`, which Claude Code rejects with a validation error for Stop hooks. Confirmed by spike on Claude Code 2.1.141.

6. **Privacy posture.** State files and `log.jsonl` contain user prompts, agent findings, and possibly code snippets. All data stays local: no telemetry, no cloud sync, no analytics. `do-until cancel --session <id>` clears both the state file and the session log. This promise should be explicit in the README.

7. **Interaction with Claude Code's `stop_hook_active` flag.** Claude Code sets `stop_hook_active: true` on every Stop hook fire after a block. This is its built-in infinite-loop guard. The do-until iteration cap (default 5) is a smaller bound and triggers first, so this should not affect normal operation. If Claude Code ever rejects a block due to its own internal cap (not observed in the spike), the state stays open and `do-until status` will surface a stuck session.

8. **Single-model only.** v1 has no path to cross-model review (Codex reviewing Claude). That's the right call for v1 simplicity but means review-loop use cases where the check should be performed by a different model are out of scope. The architectural note at the end of this doc describes the broader pattern; cross-model review fits cleanly as a future `--reviewer codex` flag built on the same state machine.

## Open design choices

1. **Default `--max` value.** 5 feels right. Could go 3 for safer-default-burn.
2. **License.** MIT for broadest adoption, or copyleft/source-available for Storybloq-style strategy?

## Why this could land well

- **Concrete, broad use cases.** Fix-until-lint-clean, fix-until-tests-pass, fix-until-typecheck-passes, address-all-review-findings. Every Claude Code user has done one of these manually.
- **Tiny adoption tax.** Just `npm install -g do-until && do-until setup`. No ticket model, no project structure, no rituals.
- **Tiny surface.** State machine + one CLI + one Stop hook.
- **Composable.** Plays nicely with Storybloq (a Storybloq autonomous run could use `do-until` for the inner write-tests-and-fix loop, in theory) but doesn't depend on it.
- **Differentiated from hook-template repos.** Existing Claude Code hook packages on npm and gists are "here's a hook, customize it." `do-until` packages the state machine, the verdict protocol, the iteration cap, and the install into one command: convergence as a feature, not a recipe.

## Implementation patterns to borrow from Storybloq

| Storybloq file | What to borrow | Why |
|---|---|---|
| `src/autonomous/state-machine.ts` | Pure-function transition pattern: `processAdvance(state, event)` returns `{newState, sideEffects}`. Side effects are descriptors, not invocations. | Lets `transitions.test.ts` be I/O-free. |
| `src/autonomous/session-types.ts` | Zod-typed state schema with `schemaVersion`, `revision`, `toolVersion`, and discriminated unions on `state`. | Parse on read, error loudly on mismatch. `revision` doubles as the CAS token. |
| `src/autonomous/session.ts` | `readSession(dir)`, `sessionDir(root, sessionId)`, atomic write pattern (tmp + fsync + rename). | Exactly what `state/store.ts` needs. Extend with revision-counter CAS for `bump_revision_and_write`. |
| `src/cli/commands/setup-skill.ts` (hook registration block) | Settings.json merge: read, walk into the nested `Stop[].hooks[]` structure, locate-by-identifier, append-or-update, write atomically. Idempotent reinstall. | The single most fragile install step. Battle-tested in Storybloq. Schema verified: `{ matcher, hooks: [{ type, command }] }`, not flat. |
| `src/autonomous/resume-marker.ts` (concept) | Self-contained re-prompt so the agent can pick up cold. | Informs block-reason content: the agent might be post-compaction; assume zero memory of the loop. Render directly into the top-level `reason` field. |

**What NOT to lift:** The `.story/` artifact layer (tickets, issues, handovers, lessons), phase/roadmap derived properties, inbox watcher / IPC, MCP server.

## Architectural note

`do-until` is a specialization of a broader pattern: **Stop-hook-driven state machines for agent loops.** Both `do-until` and Storybloq autonomous mode use:
- State file at a known path
- Stop hook reads state, decides block-or-pass, transitions state
- Agent reports via CLI (or MCP), hook consumes the report
- "Never trap the agent" invariant

Don't generalize prematurely. But naming the pattern in the README helps anyone building the next instance (review-iterate, multi-step-refactor, etc.) recognize they're walking a known path.
