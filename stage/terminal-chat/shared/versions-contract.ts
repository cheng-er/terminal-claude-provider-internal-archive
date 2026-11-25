import {defineRpc} from "@getpaseo/plugin";
import {z} from "zod";

function reading<T extends z.ZodType, const R extends string>(value: T, unavailable: R) {
  return z.union([
    z.strictObject({value, reason: z.null()}),
    z.strictObject({value: z.null(), reason: z.literal(unavailable)}),
  ]);
}

export const versionsSchema = z.strictObject({
  commit: reading(z.string().regex(/^[a-f0-9]{40}$/), "COMMIT_UNAVAILABLE"),
  installedAt: reading(z.number().int().min(0).max(8640000000000000), "INSTALL_TIME_UNAVAILABLE"),
  rollback: reading(z.enum(["available", "switched"]), "ROLLBACK_UNDETERMINED"),
  latestChange: reading(z.enum(["installed", "updated"]), "CHANGE_RECORD_UNAVAILABLE"),
  backups: z.strictObject({value: z.null(), reason: z.literal("BACKUP_RECORDS_UNAVAILABLE")}),
});

export type VersionsData = z.infer<typeof versionsSchema>;

const diagnostic = z.union([
  z.strictObject({code: z.literal("TYPE"), message: z.literal("Invalid input")}),
  z.strictObject({code: z.literal("PROBE_FAILED"), message: z.literal("Probe failed")}),
  z.strictObject({code: z.literal("unknown"), message: z.literal("Unknown error")}),
]);

export const versionsRpc = defineRpc({
  name: "versions",
  input: z.strictObject({}),
  output: z.union([versionsSchema, diagnostic]),
});
