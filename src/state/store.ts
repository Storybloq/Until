import {
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  existsSync,
  rmSync,
  openSync,
  closeSync,
  fdatasyncSync,
  constants as fsConstants,
  appendFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { realpathSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { UntilStateSchema, SCHEMA_VERSION, ACTIVE_STATES, TERMINAL_STATES } from "./types.js";
import type { UntilState, UntilStateName, PendingVerdict } from "./types.js";

const UNTIL_ROOT = join(homedir(), ".until");
const SESSIONS_DIR = join(UNTIL_ROOT, "sessions");
const LAST_ERROR_LOG = join(UNTIL_ROOT, "last-error.log");
const TERMINAL_RETENTION = 10;

export function untilRoot(): string {
  return UNTIL_ROOT;
}

export function sessionsDir(): string {
  return SESSIONS_DIR;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function sessionDir(sessionId: string): string {
  if (!UUID_RE.test(sessionId)) {
    throw new Error(`Invalid session ID: ${sessionId}`);
  }
  return join(SESSIONS_DIR, sessionId);
}

function statePath(dir: string): string {
  return join(dir, "state.json");
}

function logPath(dir: string): string {
  return join(dir, "log.jsonl");
}

export function canonicalizeCwd(cwd: string): string {
  try {
    return realpathSync(resolve(cwd));
  } catch {
    return resolve(cwd);
  }
}

export function logError(message: string): void {
  try {
    mkdirSync(UNTIL_ROOT, { recursive: true });
    const line = `${new Date().toISOString()} ${message}\n`;
    appendFileSync(LAST_ERROR_LOG, line);
  } catch {
    // best-effort
  }
}

export function readState(dir: string): UntilState | null {
  const path = statePath(dir);
  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    quarantine(dir, "JSON parse failed");
    return null;
  }

  const result = UntilStateSchema.safeParse(parsed);
  if (!result.success) {
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.schemaVersion === "number" && obj.schemaVersion !== SCHEMA_VERSION) {
      logError(
        `Schema mismatch in ${path}: file has v${obj.schemaVersion}, current is v${SCHEMA_VERSION}. ` +
        `Run "do-until cancel --session <id>" to clear it.`,
      );
    }
    quarantine(dir, `Zod validation failed: ${result.error.issues.map((i) => i.message).join("; ")}`);
    return null;
  }
  return result.data;
}

function quarantine(dir: string, reason: string): void {
  const src = statePath(dir);
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = join(dir, `state.corrupt.${ts}.json`);
  try {
    renameSync(src, dest);
    logError(`Quarantined ${src} → ${dest}: ${reason}`);
  } catch {
    logError(`Failed to quarantine ${src}: ${reason}`);
  }
}

export function writeStateAtomic(
  dir: string,
  state: UntilState,
): UntilState {
  const path = statePath(dir);
  const updated: UntilState = {
    ...state,
    revision: state.revision + 1,
    updatedAt: new Date().toISOString(),
  };
  const content = JSON.stringify(updated, null, 2) + "\n";
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    const fd = openSync(tmp, "w");
    try {
      writeFileSync(fd, content, "utf-8");
      fdatasyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw err;
  }
  return updated;
}

export function writeStateCAS(
  dir: string,
  state: UntilState,
): UntilState {
  const onDisk = readState(dir);
  if (!onDisk) {
    throw new Error(`CAS failed: state file missing in ${dir}`);
  }
  if (onDisk.revision !== state.revision) {
    logError(
      `CAS conflict in ${dir}: memory=${state.revision} disk=${onDisk.revision}`,
    );
    throw new Error(
      `CAS conflict: expected revision ${state.revision}, found ${onDisk.revision}`,
    );
  }
  return writeStateAtomic(dir, state);
}

export function appendLog(dir: string, entry: Record<string, unknown>): void {
  try {
    const path = logPath(dir);
    const line = JSON.stringify({ ...entry, ts: new Date().toISOString() }) + "\n";
    appendFileSync(path, line, "utf-8");
  } catch {
    // best-effort
  }
}

export interface CreateSessionOpts {
  actionPrompt: string;
  checkPrompt: string;
  cwd: string;
  maxIterations: number;
  toolVersion: string;
}

export function createSession(opts: CreateSessionOpts): UntilState {
  mkdirSync(SESSIONS_DIR, { recursive: true });

  const sessionId = randomUUID();
  const dir = sessionDir(sessionId);
  mkdirSync(dir, { recursive: true });

  const now = new Date().toISOString();
  const state: UntilState = {
    schemaVersion: SCHEMA_VERSION,
    toolVersion: opts.toolVersion,
    revision: 0,
    sessionId,
    cwd: opts.cwd,
    claudeSessionId: null,
    createdAt: now,
    updatedAt: now,
    state: "ACTION",
    iteration: 1,
    maxIterations: opts.maxIterations,
    reminderCount: 0,
    actionPrompt: opts.actionPrompt,
    checkPrompt: opts.checkPrompt,
    pendingVerdict: null,
    history: [],
  };

  const path = statePath(dir);
  const fd = openSync(path, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY);
  try {
    const content = JSON.stringify({ ...state, revision: 1 }, null, 2) + "\n";
    writeFileSync(fd, content, "utf-8");
    fdatasyncSync(fd);
  } finally {
    closeSync(fd);
  }

  appendLog(dir, { type: "created", sessionId, cwd: opts.cwd });
  return { ...state, revision: 1 };
}

export function scanSessions(): Array<{ state: UntilState; dir: string }> {
  if (!existsSync(SESSIONS_DIR)) return [];

  const results: Array<{ state: UntilState; dir: string }> = [];
  let entries: ReturnType<typeof readdirSync>;
  try {
    entries = readdirSync(SESSIONS_DIR, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = join(SESSIONS_DIR, entry.name);
    const state = readState(dir);
    if (state) results.push({ state, dir });
  }
  return results;
}

export function cwdOverlaps(a: string, b: string): boolean {
  if (a === b) return true;
  return a.startsWith(b + "/") || b.startsWith(a + "/");
}

export function cwdContains(ancestor: string, descendant: string): boolean {
  if (ancestor === descendant) return true;
  return descendant.startsWith(ancestor + "/");
}

export function findActiveSessionsByCwdOverlap(
  cwd: string,
): Array<{ state: UntilState; dir: string }> {
  return scanSessions().filter(
    (s) => ACTIVE_STATES.has(s.state.state) && cwdOverlaps(s.state.cwd, cwd),
  );
}

export function findSessionByHookCwd(
  cwd: string,
  claudeSessionId: string,
  sessionScanner: () => Array<{ state: UntilState; dir: string }> = scanSessions,
): { state: UntilState; dir: string } | null {
  const active = sessionScanner().filter(
    (s) => ACTIVE_STATES.has(s.state.state) && cwdOverlaps(s.state.cwd, cwd),
  );

  if (active.length === 0) return null;

  // Longest state.cwd wins. Safe because /start rejects overlapping active
  // sessions via cwdOverlaps, so we can never have two active sessions where
  // one is an ancestor of the other.
  active.sort((a, b) => b.state.cwd.length - a.state.cwd.length);

  if (
    active.length > 1 &&
    active[0]!.state.cwd.length === active[1]!.state.cwd.length
  ) {
    logError(
      `Ambiguous session match for cwd=${cwd}: ${active
        .filter((s) => s.state.cwd.length === active[0]!.state.cwd.length)
        .map((s) => s.state.sessionId)
        .join(", ")}`,
    );
    return null;
  }

  const best = active[0]!;

  if (best.state.claudeSessionId === null) {
    return best;
  }

  if (best.state.claudeSessionId !== claudeSessionId) {
    return null;
  }

  return best;
}

export function pruneTerminalSessions(cwd: string): void {
  const terminal = scanSessions().filter(
    (s) =>
      TERMINAL_STATES.has(s.state.state) && cwdOverlaps(s.state.cwd, cwd),
  );

  terminal.sort(
    (a, b) =>
      new Date(b.state.updatedAt).getTime() -
      new Date(a.state.updatedAt).getTime(),
  );

  for (const s of terminal.slice(TERMINAL_RETENTION)) {
    try {
      rmSync(s.dir, { recursive: true, force: true });
    } catch {
      // best-effort
    }
  }
}

export function pruneAllTerminal(): number {
  const terminal = scanSessions().filter((s) =>
    TERMINAL_STATES.has(s.state.state),
  );
  let count = 0;
  for (const s of terminal) {
    try {
      rmSync(s.dir, { recursive: true, force: true });
      count++;
    } catch {
      // best-effort
    }
  }
  return count;
}

export function deleteSession(sessionId: string): void {
  const dir = sessionDir(sessionId);
  rmSync(dir, { recursive: true, force: true });
}

export function findQuarantinedFiles(dir: string): string[] {
  try {
    return readdirSync(dir).filter((f) => f.startsWith("state.corrupt."));
  } catch {
    return [];
  }
}
