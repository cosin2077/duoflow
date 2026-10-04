import { createId, domainError, type MemoryEntry, MemoryEntrySchema } from "@web-assist/contracts";
import type { AgentConfigSettingsAdapter } from "../agent/agent-config-tools";
import { assertManagementWrite } from "../agent/extension-management-tools";
import type { ToolExecutionContext } from "../tools/registry";
import { legacyMemoryText, legacyRecords, reconcileLegacyMemoryText } from "./legacy-memory";

export class LegacyMemoryManager {
  constructor(private readonly settings: AgentConfigSettingsAdapter) {}
  async list(pageUrl: string): Promise<MemoryEntry[]> {
    return legacyRecords((await this.settings.load()).extensions, pageUrl);
  }
  async create(
    context: ToolExecutionContext,
    input: {
      scope: "global" | "site";
      content: string;
      title?: string | undefined;
      provenance: string;
      active?: boolean | undefined;
    },
  ): Promise<{ ok: true; record: MemoryEntry }> {
    const update = this.settings.updateSnapshot;
    if (!update) throw domainError("INVALID_CONFIGURATION", "旧Memory管理需要串行设置保存");
    const timestamp = Date.now();
    const record = MemoryEntrySchema.parse({
      id: createId("memory"),
      scope: input.scope,
      ...(input.scope === "site" ? { site: new URL(context.site).hostname } : {}),
      content: input.content,
      title: input.title ?? input.content.split("\n", 1)[0]?.slice(0, 100) ?? "",
      active: input.active ?? true,
      revision: 1,
      provenance: input.provenance,
      ...(context.conversationId === undefined
        ? {}
        : { sourceConversationId: context.conversationId }),
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await update(
      async (snapshot) => {
        await assertManagementWrite(context);
        const rows = (await legacyRecords(snapshot.extensions, context.site)).filter(
          (row) => row.scope === input.scope,
        );
        const next = [...rows, record];
        const raw = legacyMemoryText(next);
        this.assertBudget(next, raw);
        await assertManagementWrite(context);
        return {
          ...snapshot,
          extensions: {
            ...snapshot.extensions,
            ...(input.scope === "global"
              ? { globalMemory: raw, globalMemoryRecords: next }
              : {
                  siteMemory: { ...snapshot.extensions.siteMemory, [record.site ?? ""]: raw },
                  siteMemoryRecords: {
                    ...snapshot.extensions.siteMemoryRecords,
                    [record.site ?? ""]: next,
                  },
                }),
          },
        };
      },
      () => assertManagementWrite(context),
    );
    return { ok: true, record };
  }
  private assertBudget(records: MemoryEntry[], text: string): void {
    if (records.length > 200 || JSON.stringify(records).length > 100000 || text.length > 12000)
      throw domainError("QUOTA_EXCEEDED", "旧Memory超过200条/12000字符scope预算");
  }
  async removeMatching(
    context: ToolExecutionContext,
    scopes: readonly MemoryEntry["scope"][],
    contains: string,
  ): Promise<Array<{ scope: MemoryEntry["scope"]; removed: number }>> {
    if (!contains.trim()) throw domainError("INVALID_CONFIGURATION", "批量删除需要明确contains");
    const update = this.settings.updateSnapshot;
    if (!update) throw domainError("INVALID_CONFIGURATION", "旧Memory管理需要串行设置保存");
    const removed: Array<{ scope: MemoryEntry["scope"]; removed: number }> = [];
    await update(
      async (snapshot) => {
        await assertManagementWrite(context);
        const site = new URL(context.site).hostname;
        const rows = await legacyRecords(snapshot.extensions, context.site);
        const extensions = {
          ...snapshot.extensions,
          siteMemory: { ...snapshot.extensions.siteMemory },
          siteMemoryRecords: { ...snapshot.extensions.siteMemoryRecords },
        };
        for (const scope of scopes) {
          const scoped = rows.filter((row) => row.scope === scope);
          const kept = scoped.filter((row) => !row.content.includes(contains));
          removed.push({ scope, removed: scoped.length - kept.length });
          if (scope === "global") {
            extensions.globalMemory = legacyMemoryText(kept);
            extensions.globalMemoryRecords = kept;
          } else {
            extensions.siteMemory[site] = legacyMemoryText(kept);
            extensions.siteMemoryRecords[site] = kept;
          }
        }
        await assertManagementWrite(context);
        return { ...snapshot, extensions };
      },
      () => assertManagementWrite(context),
    );
    return removed;
  }
  async mutate(
    id: string,
    context: ToolExecutionContext,
    input: {
      action: "update" | "enable" | "disable" | "delete";
      expectedRevision: number;
      scope: "global" | "site" | "all" | "both";
      content?: string;
      title?: string;
      active?: boolean;
    },
  ): Promise<{ ok: true; record?: MemoryEntry; deleted?: true } | undefined> {
    const update = this.settings.updateSnapshot;
    if (!update) throw domainError("INVALID_CONFIGURATION", "旧Memory管理需要串行设置保存");
    let receipt: { ok: true; record?: MemoryEntry; deleted?: true } | undefined;
    await update(
      async (snapshot) => {
        await assertManagementWrite(context);
        const current = (await legacyRecords(snapshot.extensions, context.site)).find(
          (record) => record.id === id,
        );
        if (!current) throw domainError("NOT_FOUND", "旧Memory不存在，请重新list");
        if (input.scope !== "all" && input.scope !== "both" && input.scope !== current.scope)
          throw domainError("PERMISSION_DENIED", "Memory scope不匹配");
        if (input.expectedRevision !== (current.revision ?? 1))
          throw domainError("STALE_TARGET", "旧Memory revision已变化，请重新get");
        const site = new URL(context.site).hostname;
        const records = await reconcileLegacyMemoryText(
          current.scope === "global"
            ? snapshot.extensions.globalMemory
            : (snapshot.extensions.siteMemory[site] ?? ""),
          current.scope === "global"
            ? snapshot.extensions.globalMemoryRecords
            : (snapshot.extensions.siteMemoryRecords[site] ?? []),
          current.scope,
          current.site,
        );
        const next =
          input.action === "delete"
            ? undefined
            : {
                ...current,
                ...(input.content === undefined ? {} : { content: input.content }),
                ...(input.title === undefined ? {} : { title: input.title }),
                active:
                  input.action === "enable"
                    ? true
                    : input.action === "disable"
                      ? false
                      : (input.active ?? current.active ?? true),
                revision: (current.revision ?? 1) + 1,
                updatedAt: Math.max(Date.now(), current.updatedAt + 1),
              };
        const updated = records.flatMap((record) =>
          record.id === id ? (next ? [next] : []) : [record],
        );
        const text = legacyMemoryText(updated);
        this.assertBudget(updated, text);
        receipt = next ? { ok: true, record: next } : { ok: true, deleted: true };
        await assertManagementWrite(context);
        return {
          ...snapshot,
          extensions: {
            ...snapshot.extensions,
            ...(current.scope === "global"
              ? { globalMemory: text, globalMemoryRecords: updated }
              : {
                  siteMemory: { ...snapshot.extensions.siteMemory, [site]: text },
                  siteMemoryRecords: { ...snapshot.extensions.siteMemoryRecords, [site]: updated },
                }),
          },
        };
      },
      () => assertManagementWrite(context),
    );
    return receipt;
  }
}
