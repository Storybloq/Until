import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  chmodSync,
  realpathSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { untilRoot } from "../state/store.js";

const SETTINGS_PATH = join(homedir(), ".claude", "settings.json");
const WRAPPER_DIR = join(untilRoot(), "bin");
const WRAPPER_PATH = join(WRAPPER_DIR, "do-until-hook-stop");
const HOOK_IDENTIFIER = "do-until-hook-stop";

interface HookEntry {
  type: string;
  command: string;
  async?: boolean;
}

interface MatcherGroup {
  matcher?: string;
  hooks: HookEntry[];
}

function resolveCliPath(): string {
  const thisFile = fileURLToPath(import.meta.url);
  const thisDir = dirname(realpathSync(thisFile));
  const candidate = join(thisDir, "..", "dist", "cli.js");
  if (existsSync(candidate)) return candidate;
  const bundled = join(thisDir, "cli.js");
  if (existsSync(bundled)) return bundled;
  return join(dirname(realpathSync(process.argv[1]!)), "cli.js");
}

function wrapperScript(): string {
  const nodePath = process.execPath;
  const cliPath = resolveCliPath();
  return `#!/bin/bash
# do-until Stop hook wrapper — 5s timeout, absolute paths
TIMEOUT=5
NODE="${nodePath}"
CLI="${cliPath}"
ERROR_LOG="${untilRoot()}/last-error.log"

"$NODE" "$CLI" hook-stop <&0 &
CHILD=$!

(sleep $TIMEOUT && kill -TERM $CHILD 2>/dev/null && echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) TIMEOUT killed child $CHILD" >> "$ERROR_LOG" 2>/dev/null) &
TIMER=$!

wait $CHILD 2>/dev/null
EXIT_CODE=$?

kill $TIMER 2>/dev/null
wait $TIMER 2>/dev/null

if [ $EXIT_CODE -ne 0 ] && [ $EXIT_CODE -ne 143 ]; then
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) HOOK_ERROR exit=$EXIT_CODE" >> "$ERROR_LOG" 2>/dev/null
fi
exit 0
`;
}

export function installWrapper(): void {
  mkdirSync(WRAPPER_DIR, { recursive: true });
  writeFileSync(WRAPPER_PATH, wrapperScript(), "utf-8");
  chmodSync(WRAPPER_PATH, 0o755);
}

export function removeWrapper(): boolean {
  if (!existsSync(WRAPPER_PATH)) return false;
  unlinkSync(WRAPPER_PATH);
  return true;
}

export function registerStopHook(): "registered" | "exists" | "skipped" {
  let raw = "{}";
  if (existsSync(SETTINGS_PATH)) {
    try {
      raw = readFileSync(SETTINGS_PATH, "utf-8");
    } catch {
      process.stderr.write(
        `Could not read ${SETTINGS_PATH} — skipping hook registration.\n`,
      );
      return "skipped";
    }
  }

  let settings: Record<string, unknown>;
  try {
    settings = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof settings !== "object" ||
      settings === null ||
      Array.isArray(settings)
    ) {
      process.stderr.write(
        `${SETTINGS_PATH} is not a JSON object — skipping hook registration.\n`,
      );
      return "skipped";
    }
  } catch {
    process.stderr.write(
      `${SETTINGS_PATH} contains invalid JSON — skipping hook registration.\n`,
    );
    return "skipped";
  }

  if ("hooks" in settings) {
    if (
      typeof settings.hooks !== "object" ||
      settings.hooks === null ||
      Array.isArray(settings.hooks)
    ) {
      process.stderr.write(
        `${SETTINGS_PATH} has unexpected hooks format — skipping.\n`,
      );
      return "skipped";
    }
  } else {
    settings.hooks = {};
  }

  const hooks = settings.hooks as Record<string, unknown>;

  if ("Stop" in hooks) {
    if (!Array.isArray(hooks.Stop)) {
      process.stderr.write(
        `${SETTINGS_PATH} has unexpected hooks.Stop format — skipping.\n`,
      );
      return "skipped";
    }
  } else {
    hooks.Stop = [];
  }

  const stopArray = hooks.Stop as unknown[];

  for (const group of stopArray) {
    if (typeof group !== "object" || group === null) continue;
    const g = group as MatcherGroup;
    if (!Array.isArray(g.hooks)) continue;
    for (const entry of g.hooks) {
      if (
        typeof entry === "object" &&
        entry !== null &&
        (entry as HookEntry).type === "command" &&
        typeof (entry as HookEntry).command === "string" &&
        (entry as HookEntry).command.includes(HOOK_IDENTIFIER)
      ) {
        return "exists";
      }
    }
  }

  const hookEntry: HookEntry = {
    type: "command",
    command: WRAPPER_PATH,
  };

  let appended = false;
  for (const group of stopArray) {
    if (typeof group !== "object" || group === null) continue;
    const g = group as MatcherGroup;
    if ((g.matcher ?? "") === "" && Array.isArray(g.hooks)) {
      g.hooks.push(hookEntry);
      appended = true;
      break;
    }
  }

  if (!appended) {
    stopArray.push({ matcher: "", hooks: [hookEntry] });
  }

  const tmpPath = `${SETTINGS_PATH}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(SETTINGS_PATH), { recursive: true });
    writeFileSync(tmpPath, JSON.stringify(settings, null, 2) + "\n", "utf-8");
    renameSync(tmpPath, SETTINGS_PATH);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      /* ignore */
    }
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Failed to write settings.json: ${msg}\n`);
    return "skipped";
  }

  return "registered";
}

export function removeStopHook(): "removed" | "not_found" | "skipped" {
  if (!existsSync(SETTINGS_PATH)) return "not_found";

  let raw: string;
  try {
    raw = readFileSync(SETTINGS_PATH, "utf-8");
  } catch {
    return "skipped";
  }

  let settings: Record<string, unknown>;
  try {
    settings = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof settings !== "object" ||
      settings === null ||
      Array.isArray(settings)
    )
      return "skipped";
  } catch {
    return "skipped";
  }

  if (
    !("hooks" in settings) ||
    typeof settings.hooks !== "object" ||
    settings.hooks === null
  )
    return "not_found";
  const hooks = settings.hooks as Record<string, unknown>;
  if (!("Stop" in hooks) || !Array.isArray(hooks.Stop)) return "not_found";

  const stopArray = hooks.Stop as unknown[];
  let removed = false;

  for (const group of stopArray) {
    if (typeof group !== "object" || group === null) continue;
    const g = group as MatcherGroup;
    if (!Array.isArray(g.hooks)) continue;
    const before = g.hooks.length;
    g.hooks = g.hooks.filter((entry) => {
      if (typeof entry !== "object" || entry === null) return true;
      const e = entry as HookEntry;
      return !(
        e.type === "command" &&
        typeof e.command === "string" &&
        e.command.includes(HOOK_IDENTIFIER)
      );
    });
    if (g.hooks.length < before) removed = true;
  }

  if (!removed) return "not_found";

  const tmpPath = `${SETTINGS_PATH}.${process.pid}.tmp`;
  try {
    writeFileSync(tmpPath, JSON.stringify(settings, null, 2) + "\n", "utf-8");
    renameSync(tmpPath, SETTINGS_PATH);
  } catch {
    try {
      unlinkSync(tmpPath);
    } catch {
      /* ignore */
    }
    return "skipped";
  }

  return "removed";
}

export function verifyHookRegistered(): boolean {
  if (!existsSync(SETTINGS_PATH)) return false;

  let raw: string;
  try {
    raw = readFileSync(SETTINGS_PATH, "utf-8");
  } catch {
    return false;
  }

  try {
    const settings = JSON.parse(raw) as Record<string, unknown>;
    if (typeof settings !== "object" || settings === null) return false;
    if (!("hooks" in settings) || typeof settings.hooks !== "object" || settings.hooks === null) return false;
    const hooks = settings.hooks as Record<string, unknown>;
    if (!("Stop" in hooks) || !Array.isArray(hooks.Stop)) return false;

    for (const group of hooks.Stop as unknown[]) {
      if (typeof group !== "object" || group === null) continue;
      const g = group as MatcherGroup;
      if (!Array.isArray(g.hooks)) continue;
      for (const entry of g.hooks) {
        if (
          typeof entry === "object" &&
          entry !== null &&
          (entry as HookEntry).type === "command" &&
          typeof (entry as HookEntry).command === "string" &&
          (entry as HookEntry).command.includes(HOOK_IDENTIFIER)
        ) {
          return true;
        }
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function detectConflictingSyncStopHooks(): string[] {
  if (!existsSync(SETTINGS_PATH)) return [];

  let raw: string;
  try {
    raw = readFileSync(SETTINGS_PATH, "utf-8");
  } catch {
    return [];
  }

  try {
    const settings = JSON.parse(raw) as Record<string, unknown>;
    if (typeof settings !== "object" || settings === null) return [];
    if (!("hooks" in settings) || typeof settings.hooks !== "object" || settings.hooks === null) return [];
    const hooks = settings.hooks as Record<string, unknown>;
    if (!("Stop" in hooks) || !Array.isArray(hooks.Stop)) return [];

    const conflicts: string[] = [];
    for (const group of hooks.Stop as unknown[]) {
      if (typeof group !== "object" || group === null) continue;
      const g = group as MatcherGroup;
      if (!Array.isArray(g.hooks)) continue;
      for (const entry of g.hooks) {
        if (typeof entry !== "object" || entry === null) continue;
        const e = entry as HookEntry;
        if (
          e.type === "command" &&
          typeof e.command === "string" &&
          !e.command.includes(HOOK_IDENTIFIER) &&
          !e.async
        ) {
          conflicts.push(e.command);
        }
      }
    }
    return conflicts;
  } catch {
    return [];
  }
}
