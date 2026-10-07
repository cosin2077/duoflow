import { domainError, validateToolArguments } from "@web-assist/contracts";
import { z } from "zod";
import type { ToolExecutionContext } from "../tools/registry";
import { assertManagementContext, assertManagementWrite } from "./extension-management-tools";
import { ExtensionSourceProtection, extensionRevision } from "./extension-source-protection";
import { type LifecycleHook, normalizeLifecycleHook } from "./lifecycle-hooks";
import type { ScriptStore } from "./script-store";
import { toolValidationReport } from "./tool-validation";

export const ScriptManagementCommandSchema = z
  .object({
    action: z.enum([
      "list",
      "get",
      "create",
      "update",
      "delete",
      "enable",
      "disable",
      "test",
      "run_now",
    ]),
    id: z.string().max(64).optional(),
    hook: z.record(z.string(), z.unknown()).optional(),
    view: z.enum(["metadata", "source", "definition"]).default("definition"),
    expectedRevision: z.number().int().positive().optional(),
    sourceEditToken: z.string().max(128).optional(),
    schemaEditToken: z.string().max(128).optional(),
    descriptionEditToken: z.string().max(128).optional(),
    offset: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(50).default(20),
    confirmed: z.boolean().optional(),
  })
  .strict();
export const CallableScriptCommandSchema = z
  .object({
    id: z.string().min(1).max(64),
    expectedRevision: z.number().int().positive(),
    args: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

function record(raw: unknown): Record<string, unknown> | undefined {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : undefined;
}
function revisionOf(raw: Record<string, unknown>): number {
  return typeof raw.revision === "number" && Number.isSafeInteger(raw.revision) && raw.revision > 0
    ? raw.revision
    : 1;
}
function inScope(hook: LifecycleHook, site: string): boolean {
  return hook.scope.type === "global" || hook.scope.origin === new URL(site).origin;
}
function rawScopeMatches(raw: Record<string, unknown>, site: string): boolean {
  const scope = raw.scope;
  const origin = new URL(site).origin;
  return (
    scope === "global" ||
    scope === origin ||
    (!!scope &&
      typeof scope === "object" &&
      (("type" in scope && scope.type === "global") ||
        ("type" in scope &&
          scope.type === "origin" &&
          "origin" in scope &&
          scope.origin === origin)))
  );
}
function requireRevision(actual: number, expected: number | undefined): void {
  if (expected !== actual)
    throw domainError("STALE_TARGET", "JS脚本版本已变化或未提供expectedRevision，请重新get");
}

export class ScriptManagementService {
  private readonly protection = new ExtensionSourceProtection();
  constructor(private readonly store: ScriptStore) {}

  private normalize(raw: unknown): LifecycleHook {
    return normalizeLifecycleHook(raw, {
      preserveTimestamps: true,
      preserveCreatedAt: true,
      randomString: () => crypto.randomUUID().replaceAll("-", ""),
    });
  }
  private async view(
    raw: unknown,
    site: string,
    metadataOnly: boolean,
  ): Promise<Record<string, unknown> | undefined> {
    const row = record(raw);
    if (!row || typeof row.id !== "string" || !rawScopeMatches(row, site)) return undefined;
    let hook: LifecycleHook;
    try {
      hook = this.normalize(row);
    } catch {
      return {
        id: row.id,
        name: typeof row.name === "string" ? row.name.slice(0, 100) : row.id,
        revision: revisionOf(row),
        enabled: false,
        unavailable: true,
        reason: "invalid_stored_script",
      };
    }
    if (!inScope(hook, site)) return undefined;
    const fingerprint = await extensionRevision(hook);
    const resource = `script:${hook.id}`;
    let source: ReturnType<ExtensionSourceProtection["source"]>;
    try {
      source = this.protection.source(hook.source, resource, fingerprint);
    } catch (error) {
      if (!metadataOnly) throw error;
      return {
        id: hook.id,
        name: hook.name,
        type: hook.type ?? "lifecycle",
        revision: hook.revision,
        enabled: hook.enabled,
        scope: hook.scope,
        sourceUnavailable: true,
      };
    }
    const description = this.protection.json(
      hook.description ?? "",
      `${resource}:description`,
      fingerprint,
      source.secrets,
    );
    const parameters = this.protection.json(
      hook.parameters ?? { type: "object", properties: {}, additionalProperties: false },
      `${resource}:schema`,
      fingerprint,
      source.secrets,
    );
    const { source: _, description: _description, parameters: _parameters, ...summary } = hook;
    const metadata = {
      ...summary,
      type: hook.type ?? "lifecycle",
      ...(hook.type === "callable"
        ? { description: description.value, parameters: parameters.value }
        : {}),
    };
    return metadataOnly
      ? metadata
      : {
          hook: metadata,
          source: source.source,
          sourceEditToken: source.sourceEditToken,
          descriptionEditToken: description.editToken,
          schemaEditToken: parameters.editToken,
        };
  }

  private async mutationCandidate(
    input: z.infer<typeof ScriptManagementCommandSchema>,
    stored: Record<string, unknown> | undefined,
    context: ToolExecutionContext,
  ): Promise<LifecycleHook | undefined> {
    let next: LifecycleHook | undefined;
    if (input.action === "create") {
      next = normalizeLifecycleHook(input.hook, {
        randomString: () => crypto.randomUUID().replaceAll("-", ""),
      });
      if (input.id !== undefined && input.id !== next.id)
        throw domainError("INVALID_CONFIGURATION", "id与hook.id必须一致");
      if (JSON.stringify([next.source, next.description, next.parameters]).includes("__WA_KEEP_"))
        throw domainError(
          "INVALID_CONFIGURATION",
          "create不能保存凭据遮蔽标记，请先get/update恢复",
        );
      next.revision = 1;
    } else {
      if (!stored) throw domainError("NOT_FOUND", "JS脚本已删除");
      requireRevision(revisionOf(stored), input.expectedRevision);
      if (!rawScopeMatches(stored, context.site))
        throw domainError("PERMISSION_DENIED", "JS脚本不属于当前站点");
      if (input.action !== "delete") {
        const hook = this.normalize(stored);
        if (!inScope(hook, context.site))
          throw domainError("PERMISSION_DENIED", "JS脚本不属于当前站点");
        const patch: Record<string, unknown> =
          input.action === "enable" || input.action === "disable"
            ? { enabled: input.action === "enable" }
            : { ...input.hook };
        if (input.action === "update" && (!input.hook || !Object.keys(input.hook).length))
          throw domainError("INVALID_CONFIGURATION", "update需要hook修改项");
        for (const key of ["id", "schemaVersion", "revision", "createdAt", "updatedAt"])
          if (key in patch)
            throw domainError("INVALID_CONFIGURATION", "不能修改脚本身份或版本字段");
        const fingerprint = await extensionRevision(hook);
        const resource = `script:${hook.id}`;
        if (typeof patch.source === "string")
          patch.source = this.protection.restoreSource(
            patch.source,
            hook.source,
            resource,
            fingerprint,
            input.sourceEditToken,
          );
        if (patch.description !== undefined)
          patch.description = this.protection.restoreJson(
            patch.description,
            hook.description ?? "",
            `${resource}:description`,
            fingerprint,
            input.descriptionEditToken,
          );
        if (patch.parameters !== undefined)
          patch.parameters = this.protection.restoreJson(
            patch.parameters,
            hook.parameters ?? { type: "object", properties: {}, additionalProperties: false },
            `${resource}:schema`,
            fingerprint,
            input.schemaEditToken,
          );
        next = normalizeLifecycleHook(
          { ...hook, ...patch, revision: hook.revision + 1, updatedAt: Date.now() },
          { preserveCreatedAt: true },
        );
      }
    }
    if (next && !inScope(next, context.site))
      throw domainError("PERMISSION_DENIED", "只能创建当前origin或global脚本");
    context.signal?.throwIfAborted();
    return next;
  }

  async preflight(raw: unknown, context: ToolExecutionContext): Promise<void> {
    assertManagementContext(context);
    const input = ScriptManagementCommandSchema.parse(raw);
    if (!["create", "update"].includes(input.action)) return;
    const latest = await this.store.load();
    const stored = record(latest.find((hook) => record(hook)?.id === input.id));
    const next = await this.mutationCandidate(input, stored, context);
    if (input.action === "create" && latest.some((row) => record(row)?.id === next?.id))
      throw domainError("INVALID_CONFIGURATION", "JS脚本已存在，请update");
    context.signal?.throwIfAborted();
  }

  async manage(raw: unknown, context: ToolExecutionContext): Promise<Record<string, unknown>> {
    assertManagementContext(context);
    const input = ScriptManagementCommandSchema.parse(raw);
    const current = await this.store.load();
    if (input.action === "list") {
      const hooks = (
        await Promise.all(current.map((hook) => this.view(hook, context.site, true)))
      ).filter((hook) => hook !== undefined);
      return {
        ok: true,
        count: hooks.length,
        hooks: hooks.slice(input.offset, input.offset + input.limit),
        nextOffset: input.offset + input.limit < hooks.length ? input.offset + input.limit : null,
      };
    }
    const target = current.find((hook) => record(hook)?.id === input.id);
    if (input.action === "test") {
      try {
        const hook = this.normalize(input.hook ?? target);
        return {
          ok: true,
          valid: true,
          executed: false,
          validationLevel: "syntax_only",
          hook: await this.view(hook, context.site, true),
        };
      } catch (error) {
        return {
          ok: true,
          valid: false,
          executed: false,
          validationLevel: "syntax_only",
          ...toolValidationReport(error),
        };
      }
    }
    if (input.action === "get") {
      if (!target) throw domainError("NOT_FOUND", "JS脚本不存在");
      const view = await this.view(target, context.site, input.view === "metadata");
      if (!view) throw domainError("PERMISSION_DENIED", "JS脚本不属于当前站点");
      return {
        ok: true,
        ...(input.view === "metadata" || view.unavailable ? { hook: view } : view),
      };
    }
    await assertManagementWrite(context);
    if (input.action === "run_now")
      throw domainError("INVALID_CONFIGURATION", "run_now由受控页面执行器处理");
    let receipt: Record<string, unknown> = {};
    await this.store.update(async (latest) => {
      await assertManagementWrite(context);
      const index = latest.findIndex((hook) => record(hook)?.id === input.id);
      const stored = record(latest[index]);
      const next = await this.mutationCandidate(input, stored, context);
      if (input.action === "create" && latest.some((row) => record(row)?.id === next?.id))
        throw domainError("INVALID_CONFIGURATION", "JS脚本已存在，请update");
      const rows = [...latest];
      if (next) {
        if (input.action === "create") rows.push(next);
        else rows[index] = next;
      } else rows.splice(index, 1);
      await assertManagementWrite(context);
      receipt = {
        ok: true,
        ...(next
          ? { hook: await this.view(next, context.site, true) }
          : { deleted: true, id: input.id }),
        effectiveFrom: "next_document_or_explicit_call",
      };
      return rows;
    });
    return receipt;
  }

  async lifecycle(raw: unknown, context: ToolExecutionContext): Promise<LifecycleHook> {
    assertManagementContext(context);
    const input = CallableScriptCommandSchema.parse(raw);
    const stored = (await this.store.load()).find((row) => record(row)?.id === input.id);
    if (!stored) throw domainError("NOT_FOUND", "生命周期脚本不存在");
    const hook = this.normalize(stored);
    if (hook.type === "callable" || !hook.enabled || !inScope(hook, context.site))
      throw domainError("PERMISSION_DENIED", "仅已启用且当前scope的生命周期脚本可run_now");
    requireRevision(hook.revision, input.expectedRevision);
    return hook;
  }

  async callable(raw: unknown, context: ToolExecutionContext): Promise<LifecycleHook> {
    assertManagementContext(context);
    const input = CallableScriptCommandSchema.parse(raw);
    const stored = (await this.store.load()).find((hook) => record(hook)?.id === input.id);
    if (!stored) throw domainError("NOT_FOUND", "可调用函数不存在");
    const hook = this.normalize(stored);
    if (hook.type !== "callable" || !hook.enabled || !inScope(hook, context.site))
      throw domainError("PERMISSION_DENIED", "可调用函数类型、启用状态或scope不匹配");
    requireRevision(hook.revision, input.expectedRevision);
    const parameters = hook.parameters;
    if (!parameters) throw domainError("INVALID_CONFIGURATION", "函数参数schema不存在");
    validateToolArguments(input.args, parameters, "args");
    context.signal?.throwIfAborted();
    return hook;
  }
}
