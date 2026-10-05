import { domainError } from "@web-assist/contracts";
import { z } from "zod";
import { LIFECYCLE_HOOK_STORAGE_KEY } from "./lifecycle-hooks";

export interface ScriptStorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

/** Shared by Agent management, settings, lifecycle saves and archive restore. */
export class ScriptStore {
  private writes: Promise<void> = Promise.resolve();
  constructor(private readonly storage: ScriptStorageArea) {}

  async load(): Promise<unknown[]> {
    const stored = (await this.storage.get(LIFECYCLE_HOOK_STORAGE_KEY))[LIFECYCLE_HOOK_STORAGE_KEY];
    if (stored === undefined) return [];
    return z.array(z.unknown()).parse(stored);
  }

  update(update: (current: unknown[]) => unknown[] | Promise<unknown[]>): Promise<unknown[]> {
    const operation = this.writes.then(async () => {
      const current = await this.load();
      const next = z
        .array(z.unknown())
        .max(50)
        .parse(await update(current));
      if (new TextEncoder().encode(JSON.stringify(next)).byteLength > 256 * 1024)
        throw domainError("QUOTA_EXCEEDED", "JS脚本集合超过256KiB");
      await this.storage.set({ [LIFECYCLE_HOOK_STORAGE_KEY]: next });
      return next;
    });
    this.writes = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }
}
