import {
  createId,
  type MemoryEntry,
  MemoryEntrySchema,
  type NewMemoryInput,
} from "@web-assist/contracts";

import type { WebAssistDatabase } from "../../platform/storage/database";

export class MemoryService {
  constructor(
    private readonly database: WebAssistDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  async remember(input: NewMemoryInput): Promise<MemoryEntry> {
    const timestamp = this.now();
    const memory = MemoryEntrySchema.parse({
      id: createId("memory"),
      ...input,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await this.database.memories.put(memory);
    return memory;
  }

  async relevantTo(pageUrl: string): Promise<MemoryEntry[]> {
    const site = new URL(pageUrl).hostname;
    const [global, local] = await Promise.all([
      this.database.memories.where("scope").equals("global").toArray(),
      this.database.memories.where("site").equals(site).toArray(),
    ]);
    return [...global, ...local].map((memory) => MemoryEntrySchema.parse(memory));
  }

  async update(id: MemoryEntry["id"], content: string): Promise<MemoryEntry> {
    const current = await this.database.memories.get(id);
    if (!current) throw new Error("Memory not found");
    const memory = MemoryEntrySchema.parse({ ...current, content, updatedAt: this.now() });
    await this.database.memories.put(memory);
    return memory;
  }

  async removeMatching(
    pageUrl: string,
    scopes: readonly MemoryEntry["scope"][],
    contains: string,
  ): Promise<Array<{ scope: MemoryEntry["scope"]; removed: number }>> {
    const selectedScopes = new Set(scopes);
    return this.database.transaction("rw", this.database.memories, async () => {
      const matches = (await this.relevantTo(pageUrl)).filter(
        (memory) => selectedScopes.has(memory.scope) && memory.content.includes(contains),
      );
      await this.database.memories.bulkDelete(matches.map(({ id }) => id));
      return scopes.flatMap((scope) => {
        const removed = matches.filter((memory) => memory.scope === scope).length;
        return removed === 0 ? [] : [{ scope, removed }];
      });
    });
  }

  async remove(id: MemoryEntry["id"]): Promise<void> {
    await this.database.memories.delete(id);
  }
}
