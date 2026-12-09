import {
  type CustomTool,
  CustomToolSchema,
  domainError,
  type SettingsSnapshot,
  StoredSkillSchema,
  type ToolCall,
  type ToolCapability,
  validateToolParameterSchema,
} from "@duoflow/contracts";
import Dexie from "dexie";
import { z } from "zod";
import type { DuoFlowDatabase } from "../../platform/storage/database";
import { settingsSiteKey } from "../settings/model";
import type { ToolExecutionContext, ToolRegistry } from "../tools/registry";
import type { AgentConfigSettingsAdapter } from "./agent-config-tools";
import { ExtensionSourceProtection, extensionRevision } from "./extension-source-protection";
import { conversationFileSystemWorkspaceId, type FileSystemService } from "./file-system";
import { validateCustomToolImplementation } from "./runtime-customization";
import { defineTool, objectParameters } from "./tool-definition";
import { toolValidationReport } from "./tool-validation";

const READ_ACTIONS = new Set(["list", "get", "validate", "test"]);
const MANAGEMENT_NAMES = new Set([
  "manage_tools",
  "manage_skills",
  "manage_system_prompt",
  "manage_scripts",
  "manage_memory",
  "call_script",
]);
export function assertManagementContext(context: ToolExecutionContext): void {
  context.signal?.throwIfAborted();
  if (
    (context.surface !== undefined && context.surface !== "agent") ||
    ["page-ui", "subagent", "translation", "runtime"].includes(String(context.source))
  ) {
    throw domainError("PERMISSION_DENIED", "扩展管理仅允许主 Agent 使用");
  }
}
export async function assertManagementWrite(context: ToolExecutionContext): Promise<void> {
  assertManagementContext(context);
  if (context.readOnly) throw domainError("PERMISSION_DENIED", "只读模式不能修改扩展");
  if (context.approvalGranted !== true)
    throw domainError("APPROVAL_REQUIRED", "扩展修改必须经过用户明确审批");
  if (context.verifyLease && !(await context.verifyLease()))
    throw domainError("PERMISSION_DENIED", "当前执行租约已过期");
  context.signal?.throwIfAborted();
}

const capability: ToolCapability = {
  scope: "local",
  effect: "reversible-write",
  risk: "high",
  executor: "background",
  replay: "never",
  permissions: [],
};
const scopeSchema = z.enum(["global", "site", "all"]);
const commandSchema = z
  .object({
    action: z.enum([
      "list",
      "get",
      "create",
      "update",
      "delete",
      "enable",
      "disable",
      "validate",
      "test",
    ]),
    scope: scopeSchema.optional(),
    name: z.string().max(64).optional(),
    view: z.enum(["metadata", "source", "definition"]).default("definition"),
    tool: z.record(z.string(), z.unknown()).optional(),
    changes: z.record(z.string(), z.unknown()).optional(),
    expectedVersion: z.number().int().positive().optional(),
    expectedRevision: z.string().max(128).optional(),
    sourceEditToken: z.string().max(128).optional(),
    schemaEditToken: z.string().max(128).optional(),
    descriptionEditToken: z.string().max(128).optional(),
    offset: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(50).default(20),
    confirmed: z.boolean().optional(),
  })
  .strict();
const promptCommandSchema = z
  .object({
    action: z.enum(["list", "get", "create", "update", "set", "delete"]),
    scope: scopeSchema.optional(),
    content: z.string().max(12000).optional(),
    expectedVersion: z.string().max(128).optional(),
    confirmed: z.boolean().optional(),
  })
  .strict();
function scopes(
  scope: "global" | "site" | "all" | undefined,
  plural: boolean,
): ("global" | "site")[] {
  if (plural && (scope === undefined || scope === "all")) return ["global", "site"];
  if (scope === "global" || scope === "site") return [scope];
  throw domainError("INVALID_CONFIGURATION", "该操作必须明确 scope: global/site");
}
function siteKey(context: ToolExecutionContext): string {
  const site = settingsSiteKey(context.site);
  if (!site) throw domainError("INVALID_CONFIGURATION", "需要 HTTP/HTTPS 站点");
  return site;
}
function rows(snapshot: SettingsSnapshot, scope: "global" | "site", site: string): CustomTool[] {
  const raw =
    scope === "global"
      ? snapshot.extensions.globalToolsRaw
      : (snapshot.extensions.siteToolsRaw[site] ?? "");
  return raw.trim() ? CustomToolSchema.array().parse(JSON.parse(raw)) : [];
}
function assertVersion(actual: unknown, expected: unknown): void {
  if (expected === undefined || expected !== actual)
    throw domainError("STALE_TARGET", "资源版本已变化或未提供版本，请重新 get");
}
function validateTool(value: unknown): CustomTool {
  const tool = CustomToolSchema.parse(value);
  if (
    tool.implementation.includes("__WA_KEEP_") ||
    JSON.stringify([tool.parameters, tool.description]).includes("__WA_KEEP_")
  )
    throw domainError("INVALID_CONFIGURATION", "凭据标记必须先通过 get 的编辑 token 恢复");
  if (JSON.stringify(tool.parameters).length > 32768)
    throw domainError("QUOTA_EXCEEDED", "参数 schema 最多32768字符");
  validateToolParameterSchema(tool.parameters);
  validateCustomToolImplementation(tool.implementation);
  return tool;
}

export async function boundedExtensionBody(
  body: Record<string, unknown>,
  context: ToolExecutionContext,
  name: string,
  filesystem?: FileSystemService,
): Promise<Record<string, unknown>> {
  const content = JSON.stringify(body);
  if (content.length <= 12000) return body;
  if (!filesystem || !context.conversationId)
    throw domainError("QUOTA_EXCEEDED", "长正文需要当前会话文件工作区；不会返回截断的源码");
  const result = z
    .object({
      ok: z.boolean().optional(),
      file: z.object({ fileRef: z.string() }).passthrough().optional(),
    })
    .passthrough()
    .parse(
      await filesystem.execute(
        {
          action: "write",
          path: `artifacts/extensions/${crypto.randomUUID()}.json`,
          mode: "create",
          content,
          contentType: "application/json",
        },
        {
          workspaceId: conversationFileSystemWorkspaceId(
            context.conversationId,
            context.workspaceOrigin ?? context.site,
            { strict: true },
          ),
          ownerConvId: context.conversationId,
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        },
      ),
    );
  const file = result.file;
  if (result.ok === false || !file?.fileRef) throw domainError("INTERNAL", "长正文产物保存失败");
  return {
    fileRef: file.fileRef,
    chars: content.length,
    readArgs: { action: "read", fileRef: file.fileRef, maxOutputTokens: 2000 },
    toolName: name,
  };
}

export function registerExtensionManagementTools(
  registry: ToolRegistry,
  adapter: AgentConfigSettingsAdapter | undefined,
  filesystem?: FileSystemService,
  database?: DuoFlowDatabase,
): ToolRegistry {
  if (!adapter) return registry;
  const protection = new ExtensionSourceProtection();
  const revisionFor = (value: unknown) =>
    Dexie.currentTransaction ? Dexie.waitFor(extensionRevision(value)) : extensionRevision(value);
  const checkWrite = (context: ToolExecutionContext) =>
    Dexie.currentTransaction
      ? Dexie.waitFor(Dexie.ignoreTransaction(() => assertManagementWrite(context)))
      : assertManagementWrite(context);
  const update = adapter.updateSnapshot;
  const legacyRows = async (scope: "global" | "site", site: string): Promise<CustomTool[]> => {
    if (!database) return [];
    const legacy = await database.skills.toArray();
    return legacy
      .filter(
        (tool) =>
          tool.scope === scope &&
          (scope === "global" || tool.site === new URL(`https://${site}`).hostname),
      )
      .map(
        ({
          name,
          description,
          parameters,
          implementation,
          runtime,
          connectOrigins,
          enabled,
          version,
        }) =>
          CustomToolSchema.parse({
            name,
            description,
            parameters,
            implementation,
            runtime,
            connectOrigins,
            enabled,
            version,
          }),
      );
  };
  const projectedTool = async (
    tool: CustomTool,
    scope: "global" | "site",
    site: string,
    metadataOnly = false,
  ) => {
    const revision = await revisionFor(tool);
    const resource = `tool:${scope}:${scope === "site" ? site : ""}:${tool.name}`;
    let source: ReturnType<ExtensionSourceProtection["source"]> | undefined;
    try {
      source = protection.source(tool.implementation, resource, revision);
    } catch (error) {
      if (!metadataOnly) throw error;
    }
    const description = source
      ? protection.json(tool.description, `${resource}:description`, revision, source.secrets)
      : { value: "[源码不可安全导出，说明已隐藏]", editToken: "" };
    const summary = {
      name: tool.name,
      scope,
      type: "tool",
      description: description.value,
      version: tool.version,
      revision,
      enabled: tool.enabled,
      runtime: tool.runtime,
      connectOrigins: tool.connectOrigins,
    };
    if (metadataOnly || !source) return { summary };
    const schema = protection.json(tool.parameters, `${resource}:schema`, revision, source.secrets);
    return {
      summary,
      implementation: source.source,
      parameters: schema.value,
      sourceEditToken: source.sourceEditToken,
      schemaEditToken: schema.editToken,
      descriptionEditToken: description.editToken,
    };
  };
  const mutationCandidate = async (
    input: z.infer<typeof commandSchema>,
    own: CustomTool[],
    scope: "global" | "site",
    site: string,
  ) => {
    const stored = own.find((tool) => tool.name === input.name);
    let next: CustomTool | undefined;
    if (input.action === "create") {
      next = validateTool(input.tool);
      if (input.name !== undefined && input.name !== next.name)
        throw domainError("INVALID_CONFIGURATION", "create的name必须与tool.name一致");
      if (own.some((tool) => tool.name === next?.name))
        throw domainError("INVALID_CONFIGURATION", "Tool已存在，请使用update并提供版本");
    } else {
      if (!stored) throw domainError("NOT_FOUND", "Tool已删除，请重新list/get");
      const revision = await revisionFor(stored);
      assertVersion(stored.version, input.expectedVersion);
      assertVersion(revision, input.expectedRevision);
      if (input.action !== "delete") {
        const resource = `tool:${scope}:${scope === "site" ? site : ""}:${stored.name}`;
        const changes =
          input.action === "enable" || input.action === "disable"
            ? { enabled: input.action === "enable" }
            : input.changes;
        if (
          !changes ||
          !Object.keys(changes).length ||
          Object.keys(changes).some(
            (key) =>
              ![
                "name",
                "description",
                "parameters",
                "implementation",
                "runtime",
                "connectOrigins",
                "enabled",
              ].includes(key),
          )
        )
          throw domainError("INVALID_CONFIGURATION", "changes包含未知或不可修改字段");
        const restored = { ...changes };
        if (typeof restored.implementation === "string")
          restored.implementation = protection.restoreSource(
            restored.implementation,
            stored.implementation,
            resource,
            revision,
            input.sourceEditToken,
          );
        if (restored.parameters !== undefined)
          restored.parameters = protection.restoreJson(
            restored.parameters,
            stored.parameters,
            `${resource}:schema`,
            revision,
            input.schemaEditToken,
          );
        if (restored.description !== undefined)
          restored.description = protection.restoreJson(
            restored.description,
            stored.description,
            `${resource}:description`,
            revision,
            input.descriptionEditToken,
          );
        next = validateTool({ ...stored, ...restored, version: stored.version + 1 });
      }
    }
    return next;
  };
  const preflightToolMutation = async (call: ToolCall, context: ToolExecutionContext) => {
    assertManagementContext(context);
    const input = commandSchema.parse(call.arguments);
    if (!["create", "update"].includes(input.action)) return;
    const scope = scopes(input.scope, false)[0];
    if (!scope) throw domainError("INVALID_CONFIGURATION", "缺少scope");
    const site = siteKey(context);
    const snapshot = await adapter.load();
    const configured = rows(snapshot, scope, site);
    const own =
      configured.some((tool) => tool.name === input.name) || input.action === "create"
        ? configured
        : await legacyRows(scope, site);
    await mutationCandidate(input, own, scope, site);
    context.signal?.throwIfAborted();
  };
  registry.register(
    defineTool(
      "manage_tools",
      "独立管理可调用 JS Tools。list目录→get精确name/scope；validate/test仅静态校验，以valid及code/errors判断；支持常用JSON Schema类型、组合与局部引用，未知关键字拒绝；无效create/update先返回具体诊断再审批。非create修改携带expectedVersion/expectedRevision；遮蔽源码/参数/说明分别携带编辑token并原样保留每个标记一次。写入逐次审批，下一次Agent run生效。",
      objectParameters(
        {
          action: { type: "string", enum: commandSchema.shape.action.options },
          scope: { type: "string", enum: scopeSchema.options },
          name: { type: "string" },
          view: { type: "string", enum: ["metadata", "source", "definition"] },
          tool: { type: "object" },
          changes: { type: "object" },
          expectedVersion: { type: "integer", minimum: 1 },
          expectedRevision: { type: "string" },
          sourceEditToken: { type: "string" },
          schemaEditToken: { type: "string" },
          descriptionEditToken: { type: "string" },
          offset: { type: "integer", minimum: 0 },
          limit: { type: "integer", minimum: 1, maximum: 50 },
          confirmed: { type: "boolean" },
        },
        ["action"],
      ),
      {
        ...capability,
        runtime: { outputTrust: "trusted-status", timeoutMs: 30000, surfaces: ["agent"] },
      },
    ),
    async (call, context) => {
      assertManagementContext(context);
      const input = commandSchema.parse(call.arguments);
      const selected = scopes(input.scope, input.action === "list");
      const site = siteKey(context);
      const snapshot = await adapter.load();
      context.signal?.throwIfAborted();
      if (input.action === "list") {
        const tools = (
          await Promise.all(
            selected.map(async (scope) => {
              const configured = rows(snapshot, scope, site);
              const legacy = await legacyRows(scope, site);
              return Promise.all(
                [
                  ...configured,
                  ...legacy.filter((tool) => !configured.some(({ name }) => name === tool.name)),
                ].map(async (tool) => (await projectedTool(tool, scope, site, true)).summary),
              );
            }),
          )
        ).flat();
        return {
          observation: JSON.stringify({
            ok: true,
            count: tools.length,
            tools: tools.slice(input.offset, input.offset + input.limit),
            nextOffset:
              input.offset + input.limit < tools.length ? input.offset + input.limit : null,
          }),
        };
      }
      const scope = selected[0];
      if (!scope) throw domainError("INVALID_CONFIGURATION", "缺少scope");
      const configured = rows(snapshot, scope, site).find(({ name }) => name === input.name);
      const legacy = (await legacyRows(scope, site)).find(({ name }) => name === input.name);
      const current = configured ?? legacy;
      if (["validate", "test"].includes(input.action)) {
        let report: ReturnType<typeof toolValidationReport> | undefined;
        try {
          validateTool(input.tool ?? current);
        } catch (error) {
          report = toolValidationReport(error);
        }
        return {
          observation: JSON.stringify({
            ok: true,
            valid: report === undefined,
            ...(report ?? {}),
            executed: false,
            validationLevel: "syntax_only",
          }),
        };
      }
      if (input.action === "get") {
        if (!current) throw domainError("NOT_FOUND", "Tool不存在，请先list核对name/scope");
        const projected = await projectedTool(current, scope, site, input.view === "metadata");
        const { summary, ...body } = projected;
        const {
          sourceEditToken,
          schemaEditToken,
          descriptionEditToken,
          implementation,
          parameters,
        } = body;
        const definition =
          input.view === "source"
            ? { implementation }
            : input.view === "metadata"
              ? {}
              : { tool: { ...summary, implementation, parameters } };
        return {
          observation: JSON.stringify({
            ok: true,
            ...summary,
            sourceEditToken,
            schemaEditToken,
            descriptionEditToken,
            ...(await boundedExtensionBody(definition, context, "manage_tools", filesystem)),
          }),
        };
      }
      await checkWrite(context);
      if (!update) throw domainError("INVALID_CONFIGURATION", "需要串行配置保存服务");
      let receipt: Record<string, unknown> = {};
      const mutate = async (latest: SettingsSnapshot, own: CustomTool[]) => {
        await checkWrite(context);
        const index = own.findIndex(({ name }) => name === input.name);
        const stored = own[index];
        let next = await mutationCandidate(input, own, scope, site);
        if (next) {
          const conflict =
            registry.get(next.name) ||
            scopes("all", true).some((candidateScope) =>
              rows(latest, candidateScope, site).some(
                (tool) =>
                  tool.name === next?.name &&
                  !(candidateScope === scope && tool.name === stored?.name),
              ),
            );
          const legacyConflict = (
            await Promise.all(
              scopes("all", true).map((candidateScope) => legacyRows(candidateScope, site)),
            )
          )
            .flat()
            .some(
              (tool) =>
                tool.name === next?.name && !(legacy && !configured && tool.name === stored?.name),
            );
          if (conflict || legacyConflict)
            throw domainError("INVALID_CONFIGURATION", "名称与内置或已配置Tool冲突");
          if (input.action === "create") next = { ...next, version: 1 };
          if (input.action === "create" || index < 0) own.push(next);
          else own[index] = next;
        } else own.splice(index, 1);
        const raw = JSON.stringify(own);
        if (own.length > 200 || raw.length > 512 * 1024)
          throw domainError("QUOTA_EXCEEDED", "Tool集合超过200项或512KiB");
        receipt = {
          ok: true,
          name: next?.name ?? stored?.name,
          scope,
          version: next?.version ?? stored?.version,
          revision: next ? await revisionFor(next) : null,
          ...(next ? { enabled: next.enabled } : { deleted: true }),
          effectiveFrom: "next_agent_run",
        };
        await checkWrite(context);
        return raw;
      };
      if (legacy && !configured && input.action !== "create" && database) {
        await database.transaction("rw", database.skills, async () => {
          const latest = await Dexie.waitFor(adapter.load());
          if (rows(latest, scope, site).some(({ name }) => name === input.name))
            throw domainError("STALE_TARGET", "Tool存储来源已变化，请重新get");
          const own = await legacyRows(scope, site);
          const raw = await mutate(latest, own);
          const next = CustomToolSchema.array()
            .parse(JSON.parse(raw))
            .find((tool) => tool.name === receipt.name);
          const id =
            scope === "global"
              ? `global:${input.name}`
              : `site:${new URL(context.site).hostname}:${input.name}`;
          const stored = await database.skills.get(id);
          if (!stored) throw domainError("STALE_TARGET", "旧Tool已删除");
          if (next) {
            const nextId =
              scope === "global"
                ? `global:${next.name}`
                : `site:${new URL(context.site).hostname}:${next.name}`;
            await database.skills.put(
              StoredSkillSchema.parse({ ...stored, ...next, id: nextId, updatedAt: Date.now() }),
            );
            if (id !== nextId) await database.skills.delete(id);
          } else await database.skills.delete(id);
        });
      } else {
        await update(async (latest) => {
          const raw = await mutate(latest, rows(latest, scope, site));
          return {
            ...latest,
            extensions: {
              ...latest.extensions,
              ...(scope === "global"
                ? { globalToolsRaw: raw }
                : { siteToolsRaw: { ...latest.extensions.siteToolsRaw, [site]: raw } }),
            },
          };
        });
      }
      return { observation: JSON.stringify(receipt) };
    },
    (call) =>
      READ_ACTIONS.has(String(call.arguments.action))
        ? { ...capability, effect: "read", risk: "low", replay: "safe" }
        : capability,
    undefined,
    preflightToolMutation,
  );

  const promptRecord = async (
    snapshot: SettingsSnapshot,
    scope: "global" | "site",
    site: string,
  ) => {
    const { systemPrompt, sitePrompts, systemPromptOverrides } = snapshot.extensions;
    const content = scope === "global" ? systemPrompt : (sitePrompts[site] ?? "");
    const legacy =
      scope === "site" && Object.hasOwn(systemPromptOverrides, site)
        ? systemPromptOverrides[site]
        : undefined;
    return {
      scope,
      content,
      enabled: !!content || (legacy !== undefined && !!legacy),
      ...(legacy === undefined ? {} : { legacyContent: legacy, legacyOverride: true }),
      version: await revisionFor({ scope, content, ...(legacy === undefined ? {} : { legacy }) }),
    };
  };
  return registry.register(
    defineTool(
      "manage_system_prompt",
      "独立管理用户System Prompt。global与site叠加于内置指令；list→get读取正文和版本。create/update/set/delete携带expectedVersion并逐次审批；本站写入迁移旧override，保留全局指令。",
      objectParameters(
        {
          action: { type: "string", enum: promptCommandSchema.shape.action.options },
          scope: { type: "string", enum: scopeSchema.options },
          content: { type: "string", maxLength: 12000 },
          expectedVersion: { type: "string" },
          confirmed: { type: "boolean" },
        },
        ["action"],
      ),
      {
        ...capability,
        runtime: { outputTrust: "trusted-status", timeoutMs: 30000, surfaces: ["agent"] },
      },
    ),
    async (call, context) => {
      assertManagementContext(context);
      const input = promptCommandSchema.parse(call.arguments);
      const selected = scopes(input.scope, ["list", "get"].includes(input.action));
      const site = siteKey(context);
      const snapshot = await adapter.load();
      if (input.action === "list" || input.action === "get") {
        const prompts = await Promise.all(
          selected.map((scope) => promptRecord(snapshot, scope, site)),
        );
        const body =
          input.action === "list"
            ? {
                prompts: prompts.map(({ content, legacyContent, ...meta }) => ({
                  ...meta,
                  chars: content.length,
                  legacyChars: legacyContent?.length ?? 0,
                })),
              }
            : prompts.length === 1
              ? { ...prompts[0] }
              : { prompts };
        return {
          observation: JSON.stringify({
            ok: true,
            ...(await boundedExtensionBody(body, context, "manage_system_prompt", filesystem)),
          }),
        };
      }
      await checkWrite(context);
      if (!update) throw domainError("INVALID_CONFIGURATION", "需要串行配置保存服务");
      if (input.action !== "delete" && input.content === undefined)
        throw domainError("INVALID_CONFIGURATION", "需要content");
      const scope = selected[0];
      if (!scope) throw domainError("INVALID_CONFIGURATION", "缺少scope");
      const saved = await update(async (latest) => {
        await checkWrite(context);
        const record = await promptRecord(latest, scope, site);
        assertVersion(record.version, input.expectedVersion);
        if (input.action === "create" && record.enabled)
          throw domainError("INVALID_CONFIGURATION", "该scope已有Prompt，请update");
        const content = input.action === "delete" ? "" : (input.content ?? "");
        const systemPromptOverrides = { ...latest.extensions.systemPromptOverrides };
        if (scope === "site") delete systemPromptOverrides[site];
        await checkWrite(context);
        return {
          ...latest,
          extensions: {
            ...latest.extensions,
            systemPromptOverrides,
            ...(scope === "global"
              ? { systemPrompt: content }
              : { sitePrompts: { ...latest.extensions.sitePrompts, [site]: content } }),
          },
        };
      });
      return {
        observation: JSON.stringify({
          ok: true,
          ...(await promptRecord(saved, scope, site)),
          effectiveFrom: "next_agent_run",
        }),
      };
    },
    (call) =>
      ["list", "get"].includes(String(call.arguments.action))
        ? { ...capability, effect: "read", risk: "low", replay: "safe" }
        : capability,
  );
}
export function isExtensionManagementTool(name: string): boolean {
  return MANAGEMENT_NAMES.has(name);
}
