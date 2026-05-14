import { z } from "zod";

export const SCHEMA_VERSION = 1;

export const UntilStateEnum = z.enum([
  "ACTION",
  "CHECK",
  "DONE",
  "STUCK",
  "STUCK_ANNOUNCED",
]);
export type UntilStateName = z.infer<typeof UntilStateEnum>;

export const ACTIVE_STATES: ReadonlySet<UntilStateName> = new Set([
  "ACTION",
  "CHECK",
  "STUCK",
]);

export const TERMINAL_STATES: ReadonlySet<UntilStateName> = new Set([
  "DONE",
  "STUCK_ANNOUNCED",
]);

export const VerdictEnum = z.enum(["approve", "request_changes"]);
export type Verdict = z.infer<typeof VerdictEnum>;

export const PendingVerdictSchema = z.object({
  verdict: VerdictEnum,
  findings: z.array(z.string()),
  reportedAt: z.string(),
});

export const HistoryEntrySchema = z.object({
  iteration: z.number(),
  verdict: VerdictEnum,
  findings: z.array(z.string()),
  ts: z.string(),
});

export const UntilStateSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  toolVersion: z.string(),
  revision: z.number().int().nonnegative(),
  sessionId: z.string(),
  cwd: z.string(),
  claudeSessionId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  state: UntilStateEnum,
  iteration: z.number().int().positive(),
  maxIterations: z.number().int().positive(),
  reminderCount: z.number().int().nonnegative(),
  actionPrompt: z.string(),
  checkPrompt: z.string(),
  pendingVerdict: PendingVerdictSchema.nullable().optional(),
  history: z.array(HistoryEntrySchema),
});

export type UntilState = z.infer<typeof UntilStateSchema>;
export type PendingVerdict = z.infer<typeof PendingVerdictSchema>;
export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;
