import {defineRpc} from "@getpaseo/plugin";
import {z} from "zod";

const hash64 = z.string().regex(/^[a-f0-9]{64}$/);
const timestamp = z.number().int().nonnegative();
const safeRelPath = z.string().min(1).max(256).regex(/^[a-zA-Z0-9_./-]+$/).refine(p => !p.includes(".."));

const diagnosticSchema = z.union([
  z.strictObject({code: z.literal("TYPE"), message: z.literal("Invalid input")}),
  z.strictObject({code: z.literal("PROBE_FAILED"), message: z.literal("Probe failed")}),
  z.strictObject({code: z.literal("unknown"), message: z.literal("Unknown error")}),
]);

export const cleanupGroupKindSchema = z.enum([
  "run-not-ended",
  "orphan-delivery-ledger",
  "stale-intent-conflict",
  "mcp-notice-residue",
  "clear-receipt-residue",
  "bindings-rebuild-residue",
  "attachment-retention-unverified",
]);

export const cleanupActionCodeSchema = z.enum([
  "end-run",
  "end-run-current",
  "remove-stale-intent",
  "remove-orphan-ledger",
  "mark-attachment-verified",
  "clear-mcp-notice",
  "remove-clear-receipt",
  "clear-unproven-bindings",
  "remove-corrupt-bindings-evidence",
]);

export const cleanupActionPreviewSchema = z.strictObject({
  action: cleanupActionCodeSchema,
  operation: z.enum(["update", "delete"]),
  relativePath: safeRelPath,
  entryCount: z.number().int().nonnegative().optional(),
  removedFields: z.array(z.enum(["notice", "mcpAvailability", "unprovenBindings", "preRebuildFiles"])).optional(),
});

export const cleanupItemSchema = z.strictObject({
  key: z.string().min(1).max(256),
  observedAt: timestamp.nullable(),
  actions: z.array(cleanupActionPreviewSchema).min(1),
});

export const cleanupGroupSchema = z.strictObject({
  kind: cleanupGroupKindSchema,
  count: z.number().int().positive(),
  dates: z.array(timestamp),
  items: z.array(cleanupItemSchema).min(1),
});

export const cleanupBlockedReasonSchema = z.enum([
  "SESSION_RUNNING",
  "PROCESS_ALIVE_OR_UNCONFIRMED",
  "SESSION_START_FAILED",
  "DELIVERY_UNCONFIRMED",
  "SERVICE_RUNNING_GLOBAL_LEDGER",
  "LEGACY_TAKEOVER_PENDING",
  "NEEDS_MANUAL_REVIEW",
]);

export const cleanupBlockedItemSchema = z.strictObject({
  key: z.string().min(1).max(256),
  reason: cleanupBlockedReasonSchema,
  sessionTitle: z.string().max(80).nullable(),
  canOpenSessions: z.boolean(),
  count: z.number().int().positive(),
});

export const cleanupHistoryEntrySchema = z.strictObject({
  id: z.string().min(1).max(128),
  completedAt: timestamp,
  cleanedCount: z.number().int().nonnegative(),
  backupPath: z.string().min(1).max(512),
  status: z.enum(["done", "partial"]),
});

export const cleanupPreviewInputSchema = z.strictObject({
  refresh: z.boolean().optional(),
});

export const cleanupPreviewDataSchema = z.strictObject({
  reviewHash: hash64,
  cleanableCount: z.number().int().nonnegative(),
  serviceRunning: z.boolean().nullable(),
  groups: z.array(cleanupGroupSchema),
  blocked: z.array(cleanupBlockedItemSchema),
  history: z.array(cleanupHistoryEntrySchema),
  checkedAt: timestamp,
});

export const cleanupApplyInputSchema = z.strictObject({
  reviewHash: hash64,
  selectedKeys: z.array(z.string().min(1).max(256)).min(1).max(500),
});

export const cleanupApplyErrorCodeSchema = z.enum([
  "STALE_PREVIEW",
  "SELECTION_INVALID",
  "LOCK_BUSY",
  "SERVICE_STATE_CHANGED",
  "RUN_PROCESS_ALIVE",
  "STATE_DRIFT",
  "BACKUP_FAILED",
  "APPLY_FAILED",
]);

export const cleanupApplyResultSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    runId: z.string().min(1).max(128),
    cleanedCount: z.number().int().positive(),
    backupPath: z.string().min(1).max(512),
    completedAt: timestamp,
    skipped: z.array(cleanupBlockedItemSchema),
  }),
  z.strictObject({
    ok: z.literal(false),
    code: cleanupApplyErrorCodeSchema,
    missingKeys: z.array(hash64).optional(),
    runId: z.string().min(1).max(128).optional(),
    backupPath: z.string().min(1).max(512).optional(),
    cleanedKeys: z.array(hash64).optional(),
    remainingKeys: z.array(hash64).optional(),
  }),
]);

export const cleanupPreviewRpc = defineRpc({
  name: "cleanup.preview",
  input: cleanupPreviewInputSchema,
  output: z.union([cleanupPreviewDataSchema, diagnosticSchema]),
});

export const cleanupApplyRpc = defineRpc({
  name: "cleanup.apply",
  input: cleanupApplyInputSchema,
  output: z.union([cleanupApplyResultSchema, diagnosticSchema]),
});

export const cleanupSchemas = {
  preview: {input: cleanupPreviewInputSchema, output: z.union([cleanupPreviewDataSchema, diagnosticSchema])},
  apply: {input: cleanupApplyInputSchema, output: z.union([cleanupApplyResultSchema, diagnosticSchema])},
};
