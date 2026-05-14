# v1 implementation complete — ready for e2e smoke test and publish

## What was built

Full do-until v1 implementation per idea.md, covering build sequence steps 1–5:

1. **Repo setup**: package.json (MIT license), tsup (ESM bundle to dist/cli.js with shebang), vitest, tsconfig
2. **Pure state machine** (`src/state/transitions.ts`): ACTION→CHECK→DONE/STUCK flow as pure functions returning `{state, action: "block"|"pass"}`. Transition table, `isTerminal`/`isActive` helpers. 26 unit tests covering every edge (approve, request_changes, max iterations, reminder cap at 3, history cap at 20).
3. **State store** (`src/state/store.ts`): Atomic writes (fdatasync + rename), revision-counter CAS (monotonic, no retry — fails cleanly on mismatch), quarantine for corrupt JSON AND Zod failures (schema version mismatch gets a specific logged message), session scanning, symmetric cwd overlap at `start`, asymmetric longest-ancestor at hook, UUID-validated session IDs (path traversal guard). 15 unit tests.
4. **CLI commands**: `setup`, `start`, `report`, `status`, `cancel`, `hook-stop` — all per idea.md spec. File-based arg passing (`--action-file`, `--findings-file`), `--max` validated as positive integer, first-write-wins on pendingVerdict, staging dir cleanup with path-boundary check.
5. **Install code**: Slash command at `~/.claude/commands/until.md`, settings.json identifier-scoped merge into nested `Stop[].hooks[]`, absolute-path wrapper at `~/.until/bin/do-until-hook-stop` with 5s child-kill timeout (kills child, not self). CLI path resolved from module location (survives npm global install). Conflict detection for other sync Stop hooks (warns per v1 stance).
6. **Prompt rendering** (`src/cli/prompts.ts`): 9K budget. Report invocation placed before check prompt so it's never truncated. Findings budget computed per render function (~7,800 chars for action findings). `stop_hook_active` logged on every hook fire.

## Review rounds

- **Codex review** (session `019e23d4-3756-7243-9219-946b83872347`): 1 critical (path traversal via unvalidated sessionId), 8 major findings. All addressed in the initial commit.
- **External review**: 2 real defects, 3 minor cleanups. Fixed in second commit: Zod failures now quarantine, createSession fsyncs, dead CAS retry removed, stop_hook_active logged, findings budget per-render.
- **Self-review**: Verified all load-bearing design decisions against idea.md. No additional critical/major issues. Noted prompt render order deviation (report before check) is a pragmatic tradeoff that prevents truncation of the critical report command.

## What is NOT done (steps 6–7 from build sequence)

- **Step 6: e2e smoke test** — needs a hand-run `claude -p` session (same harness as the spike). Install via `npm link`, run `do-until setup`, invoke `/until "Fix all lint warnings"` against a repo with deliberate lint issues, observe the loop.
- **Step 7: README polish + npm publish** — README has the basics but should be expanded with real examples after the smoke test confirms the loop works end-to-end.

## Open empirical question to test during smoke test

- **10K boundary truncation**: The spec's defensive 9K cap is in place, but real behavior at exactly 10,001 chars of `reason` has not been observed. Quick bench: hook that emits exactly 10,001 chars and observe Claude Code's response. This gates whether the cap can be tightened.

## Test suite

46 tests across 3 files, all passing:
- `test/transitions.test.ts` (26): state machine transitions, terminal/active classification
- `test/store.test.ts` (15): read/write/CAS, cwd overlap/containment, quarantine, append log
- `test/hook-stop.test.ts` (5): transition+render integration, output budget verification

## Commits this session

- `937e026` feat: implement v1 — state machine, store, CLI, install, tests
- `0fbe5b0` fix: address review findings — quarantine Zod failures, fdatasync on create, remove dead CAS retry
