# Starting point: do-until v1 design is implementation-ready

## Where we are

`idea.md` (in this repo's root) is the v1 source of truth. It has been through:
- Two rounds of Codex independent review (15 findings v1, 8 findings v2; all material findings addressed)
- An empirical spike on Claude Code 2.1.141 that confirmed the core loop mechanism and corrected the Stop hook output schema
- A working state machine spec with revision-counter CAS, path-boundary cwd matching, file-based arg passing, and full failure-mode taxonomy

No code yet. `.story/` was just scaffolded by `storybloq init`. The handover you're reading is the only artifact besides the design doc.

## What the spike verified (2026-05-13, Claude Code 2.1.141)

- Stop hooks re-fire after `decision: block`. A single `claude -p` invocation drove a 4-turn loop in 9.4s for $0.04.
- Top-level `reason` field is the agent context-injection field for Stop hooks. NOT `hookSpecificOutput.additionalContext` (the schema rejects it for Stop hooks with a validation error). This corrected an early-design assumption that would have failed on first execution.
- `stopReason` does NOT inject context. When sent alone the agent gets a confused-block and gives up. When sent alongside `reason`, the agent follows `reason` and ignores `stopReason`. Likely just display/telemetry.
- `stop_hook_active` flag is provided in stdin; `false` on first fire, `true` on every subsequent fire after a block. Informational only.
- `session_id` and `transcript_path` are stable across turns within a Claude Code session. The design uses `session_id` (as `claudeSessionId`) for ownership.
- Multi-hook composition: sync-vs-async works (Storybloq's async `hook-status` ran alongside the spike's sync hook without conflict). Sync-vs-sync is not yet characterized; v1 stance is install+warn, not refuse.

Spike artifacts (settings.json + hook script + log) live in `/tmp/until-spike/` on the dev machine where the spike ran.

## What is open and not yet resolved by the spec

- JSON output cap behavior exactly at the 10K boundary. Spike outputs were ~200 chars. Render functions defensively truncate to 9K.
- `session_id` behavior across `claude --continue` / `claude --fork-session`. Documented as v1 limitation with `do-until status --reclaim` as manual recovery.
- Stop hook default timeout. Wrapper enforces a 2s ceiling regardless.

## What is next: implement v1 per `idea.md`

Suggested build sequence (each step independently testable):

1. Repo setup: `package.json`, `tsup`, `vitest`, license, README skeleton.
2. Pure state machine at `src/state/transitions.ts` with unit tests. No I/O.
3. State store at `src/state/store.ts`: atomic write (tmp + fsync + rename), revision-counter CAS, quarantine on corrupt JSON, session scan with symmetric overlap at `start` and asymmetric longest-ancestor at the hook.
4. CLI commands: `setup`, `start`, `report`, `status`, `cancel`, `hook-stop`. File-based arg passing for `start` and `report`.
5. Install code: slash command writer, `~/.claude/settings.json` identifier-scoped merge into nested `Stop[].hooks[]`, absolute-path wrapper at `~/.until/bin/do-until-hook-stop` with a 2s kill timeout around the Node child.
6. End-to-end smoke test by hand with `claude -p` (same harness as the spike).
7. README, npm publish as `do-until`.

## Reference architecture (do not re-derive)

Pattern is borrowed from Storybloq's autonomous mode. Specific files to read:
- `storybloq/src/autonomous/state-machine.ts` (pure-function transitions; sideEffects as descriptors)
- `storybloq/src/autonomous/session.ts` (atomic write helpers; readSession; sessionDir)
- `storybloq/src/autonomous/session-types.ts` (Zod schema with `schemaVersion` and discriminated unions; add `revision`, `toolVersion`, `updatedAt` for do-until)
- `storybloq/src/cli/commands/setup-skill.ts` (the hook registration block; the nested `Stop[].hooks[]` merge pattern is battle-tested there)

What NOT to lift from Storybloq: `.story/` artifact layer (tickets, issues, handovers, lessons), phase/roadmap, MCP server, inbox watcher / IPC. do-until is intentionally narrower.

## Open design choices (decide on first push)

- Default `--max` value: 5 (likely fine; could go to 3 for safer-burn default)
- License: PolyForm Noncommercial 1.0.0 (matches Storybloq) vs MIT (broadest adoption). Recommend PolyForm-NC for consistency with the rest of the bricks.

## Codex session for continuity

If you re-run the Codex review on the implementation, pass `session_id: 019e23d4-3756-7243-9219-946b83872347` to `mcp__codex-bridge__review_plan` or `review_code` to give the reviewer the full design-review history.
