import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, writeFileSync, existsSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  readState,
  writeStateAtomic,
  writeStateCAS,
  cwdOverlaps,
  cwdContains,
  appendLog,
  findSessionByHookCwd,
} from "../src/state/store.js";
import type { UntilState } from "../src/state/types.js";
import { SCHEMA_VERSION } from "../src/state/types.js";

function makeTmpDir(): string {
  const dir = join(tmpdir(), `do-until-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function makeState(overrides: Partial<UntilState> = {}): UntilState {
  return {
    schemaVersion: SCHEMA_VERSION,
    toolVersion: "0.1.0",
    revision: 1,
    sessionId: "test-session",
    cwd: "/tmp/test",
    claudeSessionId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    state: "ACTION",
    iteration: 1,
    maxIterations: 5,
    reminderCount: 0,
    actionPrompt: "Fix lint warnings",
    checkPrompt: "Run npm run lint",
    pendingVerdict: null,
    history: [],
    ...overrides,
  };
}

describe("readState", () => {
  let dir: string;

  beforeEach(() => {
    dir = makeTmpDir();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("returns null for missing file", () => {
    expect(readState(dir)).toBeNull();
  });

  it("returns null for invalid JSON", () => {
    writeFileSync(join(dir, "state.json"), "not json", "utf-8");
    expect(readState(dir)).toBeNull();
    expect(existsSync(join(dir, "state.json"))).toBe(false);
    const quarantined = existsSync(dir)
      ? readdirSync(dir).filter((f) => f.startsWith("state.corrupt."))
      : [];
    expect(quarantined.length).toBe(1);
  });

  it("returns null and quarantines for wrong schema version", () => {
    const state = makeState({ schemaVersion: 999 as any });
    writeFileSync(join(dir, "state.json"), JSON.stringify(state), "utf-8");
    expect(readState(dir)).toBeNull();
    expect(existsSync(join(dir, "state.json"))).toBe(false);
    const quarantined = readdirSync(dir).filter((f) => f.startsWith("state.corrupt."));
    expect(quarantined.length).toBe(1);
  });

  it("reads valid state", () => {
    writeFileSync(join(dir, "state.json"), JSON.stringify(makeState()), "utf-8");
    const result = readState(dir);
    expect(result).not.toBeNull();
    expect(result!.sessionId).toBe("test-session");
  });
});

describe("writeStateAtomic", () => {
  let dir: string;

  beforeEach(() => {
    dir = makeTmpDir();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("increments revision and updates timestamp", () => {
    const state = makeState({ revision: 3 });
    const written = writeStateAtomic(dir, state);
    expect(written.revision).toBe(4);
    expect(written.updatedAt).not.toBe(state.updatedAt);

    const onDisk = readState(dir);
    expect(onDisk!.revision).toBe(4);
  });
});

describe("writeStateCAS", () => {
  let dir: string;

  beforeEach(() => {
    dir = makeTmpDir();
    writeFileSync(
      join(dir, "state.json"),
      JSON.stringify(makeState({ revision: 5 })) + "\n",
      "utf-8",
    );
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("succeeds when revisions match", () => {
    const state = makeState({ revision: 5 });
    const written = writeStateCAS(dir, state);
    expect(written.revision).toBe(6);
  });

  it("throws on revision mismatch", () => {
    const state = makeState({ revision: 3 });
    expect(() => writeStateCAS(dir, state)).toThrow("CAS conflict");
  });
});

describe("cwdOverlaps", () => {
  it("same path overlaps", () => {
    expect(cwdOverlaps("/repo", "/repo")).toBe(true);
  });

  it("parent-child overlap", () => {
    expect(cwdOverlaps("/repo", "/repo/subpkg")).toBe(true);
    expect(cwdOverlaps("/repo/subpkg", "/repo")).toBe(true);
  });

  it("siblings do not overlap", () => {
    expect(cwdOverlaps("/repo/pkgA", "/repo/pkgB")).toBe(false);
  });

  it("prefix without boundary does not overlap", () => {
    expect(cwdOverlaps("/repo/app", "/repo/application")).toBe(false);
  });
});

describe("cwdContains", () => {
  it("same path contains", () => {
    expect(cwdContains("/repo", "/repo")).toBe(true);
  });

  it("ancestor contains descendant", () => {
    expect(cwdContains("/repo", "/repo/subpkg")).toBe(true);
  });

  it("descendant does not contain ancestor", () => {
    expect(cwdContains("/repo/subpkg", "/repo")).toBe(false);
  });
});

describe("findSessionByHookCwd", () => {
  function makeSession(
    cwd: string,
    overrides: Partial<UntilState> = {},
  ): { state: UntilState; dir: string } {
    return { state: makeState({ cwd, ...overrides }), dir: `/fake/${cwd}` };
  }

  it("matches when hook.cwd equals state.cwd", () => {
    const sessions = [makeSession("/repo")];
    const result = findSessionByHookCwd("/repo", "claude-1", () => sessions);
    expect(result).not.toBeNull();
    expect(result!.state.cwd).toBe("/repo");
  });

  it("matches when hook.cwd is a descendant of state.cwd (session scoped to parent)", () => {
    const sessions = [makeSession("/repo")];
    const result = findSessionByHookCwd("/repo/subpkg", "claude-1", () => sessions);
    expect(result).not.toBeNull();
    expect(result!.state.cwd).toBe("/repo");
  });

  it("matches when hook.cwd is an ancestor of state.cwd (ISS-001: session in subdir)", () => {
    const sessions = [makeSession("/repo/subpkg")];
    const result = findSessionByHookCwd("/repo", "claude-1", () => sessions);
    expect(result).not.toBeNull();
    expect(result!.state.cwd).toBe("/repo/subpkg");
  });

  it("does not match sibling cwds", () => {
    const sessions = [makeSession("/repo/pkgA")];
    const result = findSessionByHookCwd("/repo/pkgB", "claude-1", () => sessions);
    expect(result).toBeNull();
  });

  it("does not match prefix without boundary", () => {
    const sessions = [makeSession("/repo/app")];
    const result = findSessionByHookCwd("/repo/application", "claude-1", () => sessions);
    expect(result).toBeNull();
  });

  it("matches unclaimed session regardless of claudeSessionId", () => {
    const sessions = [makeSession("/repo", { claudeSessionId: null })];
    const result = findSessionByHookCwd("/repo", "any-claude-id", () => sessions);
    expect(result).not.toBeNull();
  });

  it("rejects claimed session when claudeSessionId differs", () => {
    const sessions = [makeSession("/repo", { claudeSessionId: "claude-A" })];
    const result = findSessionByHookCwd("/repo", "claude-B", () => sessions);
    expect(result).toBeNull();
  });

  it("filters out terminal sessions", () => {
    const sessions = [makeSession("/repo", { state: "DONE", sessionId: "term-1" })];
    const result = findSessionByHookCwd("/repo", "claude-1", () => sessions);
    expect(result).toBeNull();
  });
});

describe("appendLog", () => {
  let dir: string;

  beforeEach(() => {
    dir = makeTmpDir();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("appends JSONL lines", () => {
    appendLog(dir, { type: "test", data: "one" });
    appendLog(dir, { type: "test", data: "two" });
    const raw = readFileSync(join(dir, "log.jsonl"), "utf-8");
    const lines = raw.trim().split("\n");
    expect(lines.length).toBe(2);
    expect(JSON.parse(lines[0]!).data).toBe("one");
    expect(JSON.parse(lines[1]!).data).toBe("two");
  });
});
