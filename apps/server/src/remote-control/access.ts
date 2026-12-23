import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { AppError, isNodeError } from "../shared/errors.js";
import { durableWriteFile } from "../storage/durable-file.js";
import type { StoragePolicy } from "../storage/storage-policy.js";

const flags = { remote: z.boolean(), a2a: z.boolean(), rpc: z.boolean() };
export const accessSchema = z
  .strictObject({
    revision: z.number().int().nonnegative(),
    ...flags,
    devices: z
      .array(z.strictObject({ clientId: z.string().trim().min(1).max(200), ...flags }))
      .max(500),
  })
  .refine((value) => new Set(value.devices.map((d) => d.clientId)).size === value.devices.length);
export type Access = z.infer<typeof accessSchema>;
export type Channel = keyof typeof flags;
export function createAccess(root: string, policy?: StoragePolicy) {
  const file = join(root, "access.json");
  let current: Access = { revision: 0, remote: true, a2a: true, rpc: true, devices: [] };
  return {
    async load() {
      try {
        current = accessSchema.parse(JSON.parse(await readFile(file, "utf8")));
      } catch (error) {
        if (!isNodeError(error) || error.code !== "ENOENT")
          throw new AppError(503, "ACCESS_UNAVAILABLE", "无法加载设备权限");
      }
    },
    read: () => structuredClone(current),
    assert(channel: Channel, clientId: string) {
      // An untargeted dispatch could otherwise be claimed by a blocked device.
      if (
        !current[channel] ||
        current.devices.some((d) => !d[channel] && (!clientId || clientId === d.clientId))
      )
        throw new AppError(
          403,
          "DEVICE_ACCESS_DENIED",
          "当前租户或设备已停用该操作，请检查权限及目标设备",
        );
    },
    async save(input: unknown) {
      const parsed = accessSchema.safeParse(input);
      if (!parsed.success) throw new AppError(400, "INVALID_ACCESS", "设备权限格式无效");
      if (parsed.data.revision !== current.revision)
        throw new AppError(409, "STALE_ACCESS", "权限已变更，请刷新后重试");
      const next = { ...parsed.data, revision: current.revision + 1 };
      await durableWriteFile(file, JSON.stringify(next), { policy });
      current = next;
      return structuredClone(next);
    },
  };
}
