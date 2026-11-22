import {
  domainError,
  type ToolApprovalContext,
  type ToolCall,
  type ToolCapability,
} from "@web-assist/contracts";
import type { ToolExecutionContext, ToolExecutionResult, ToolRegistry } from "../tools/registry";
import { assertManagementWrite, boundedExtensionBody } from "./extension-management-tools";
import { extensionRevision } from "./extension-source-protection";
import type { FileSystemService } from "./file-system";
import type { LifecycleHook } from "./lifecycle-hooks";
import { LIFECYCLE_HOOK_JSON_SCHEMA } from "./lifecycle-hooks-schema";
import {
  CallableScriptCommandSchema,
  ScriptManagementCommandSchema,
  type ScriptManagementService,
} from "./script-management";
import { defineTool, objectParameters } from "./tool-definition";

export interface ScriptToolDependencies {
  manager: ScriptManagementService;
  runLifecycle?(hook: LifecycleHook, context: ToolExecutionContext): Promise<ToolExecutionResult>;
  execute(
    hook: LifecycleHook,
    args: Record<string, unknown>,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult>;
}
const managementCapability: ToolCapability = {
  scope: "local",
  effect: "reversible-write",
  risk: "high",
  executor: "background",
  replay: "never",
  permissions: [],
};
const executionCapability: ToolCapability = {
  scope: "page",
  effect: "external-write",
  risk: "critical",
  executor: "user-script",
  replay: "never",
  permissions: ["userScripts"],
};

export async function scriptApprovalContext(
  dependencies: ScriptToolDependencies,
  call: ToolCall,
  context: ToolExecutionContext,
): Promise<ToolApprovalContext> {
  const hook = await dependencies.manager.callable(call.arguments, context);
  if (!context.target?.documentId) throw domainError("STALE_TARGET", "可调用函数需要当前文档");
  return {
    kind: "callable_script",
    scriptId: hook.id,
    revision: hook.revision,
    sourceHash: await extensionRevision(hook),
    documentId: context.target.documentId,
    url: context.site,
  };
}

export function registerScriptTools(
  registry: ToolRegistry,
  dependencies: ScriptToolDependencies | undefined,
  filesystem?: FileSystemService,
): ToolRegistry {
  if (!dependencies) return registry;
  registry.register(
    defineTool(
      "manage_scripts",
      "独立管理持久JS：lifecycle由页面事件执行；callable无triggers，仅call_script按需调用。list→get精确id和revision；test静态检查不执行，以valid及code/errors判断；支持常用JSON Schema类型、组合与局部引用，callable根需additionalProperties:false。无效create/update先给字段或语法诊断再进入审批；写入逐次审批，非create携带expectedRevision，保护源码/参数/说明回写携带对应编辑token。",
      objectParameters(
        {
          action: { type: "string", enum: ScriptManagementCommandSchema.shape.action.options },
          id: { type: "string" },
          hook: {
            type: "object",
            additionalProperties: false,
            properties: {
              ...LIFECYCLE_HOOK_JSON_SCHEMA.properties,
              description: {
                ...LIFECYCLE_HOOK_JSON_SCHEMA.properties.description,
                description: "仅用于 callable 脚本的函数说明（lifecycle 脚本请勿传此字段）",
              },
              parameters: {
                ...LIFECYCLE_HOOK_JSON_SCHEMA.properties.parameters,
                description:
                  "仅用于 callable 脚本的参数 JSON Schema（根需 additionalProperties:false；lifecycle 脚本请勿传）",
              },
              scope: {
                anyOf: [{ type: "string" }, { type: "object" }],
                description:
                  '作用域：全局生效请传 "global" 或 { "type": "global" }；单站点生效请传精确 http/https origin（如 "https://example.com"）或 { "type": "origin", "origin": "https://example.com" }，不要使用 <all_urls> 或通配符',
              },
              source: {
                ...LIFECYCLE_HOOK_JSON_SCHEMA.properties.source,
                description:
                  "JS 函数表达式源码（不要写自执行 IIFE），例如 async ({ document, window, notify }) => { ... }",
              },
            },
          },
          view: { type: "string", enum: ["metadata", "source", "definition"] },
          expectedRevision: { type: "integer", minimum: 1 },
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
        ...managementCapability,
        runtime: { outputTrust: "trusted-status", timeoutMs: 125000, surfaces: ["agent"] },
      },
    ),
    async (call, context) => {
      if (call.arguments.action === "run_now") {
        await assertManagementWrite(context);
        const hook = await dependencies.manager.lifecycle(
          { id: call.arguments.id, expectedRevision: call.arguments.expectedRevision },
          context,
        );
        if (!dependencies.runLifecycle)
          throw domainError("INVALID_CONFIGURATION", "生命周期执行器不可用");
        return dependencies.runLifecycle(hook, context);
      }
      const result = await dependencies.manager.manage(call.arguments, context);
      if (call.arguments.action !== "get" || result.source === undefined)
        return { observation: JSON.stringify(result) };
      const { source, sourceEditToken, schemaEditToken, descriptionEditToken, ...metadata } =
        result;
      const body = await boundedExtensionBody({ source }, context, "manage_scripts", filesystem);
      return {
        observation: JSON.stringify({
          ...metadata,
          sourceEditToken,
          schemaEditToken,
          descriptionEditToken,
          ...body,
        }),
      };
    },
    (call) =>
      ["list", "get", "test"].includes(String(call.arguments.action))
        ? { ...managementCapability, effect: "read", risk: "low", replay: "safe" }
        : managementCapability,
    undefined,
    (call, context) => dependencies.manager.preflight(call.arguments, context),
  );
  return registry.register(
    defineTool(
      "call_script",
      "主Agent按需调用已保存的callable函数。先manage_scripts list→get，携带id/expectedRevision/args；保存后同run可调用。执行受当前模式、逐次审批、源码/页面版本、中止和120秒上限约束；函数返回JSON，嵌套工具独立审批。",
      objectParameters(
        {
          id: { type: "string" },
          expectedRevision: { type: "integer", minimum: 1 },
          args: { type: "object" },
        },
        ["id", "expectedRevision"],
      ),
      {
        ...executionCapability,
        runtime: { outputTrust: "page", timeoutMs: 125000, surfaces: ["agent"] },
      },
    ),
    async (call, context) => {
      await assertManagementWrite(context);
      const input = CallableScriptCommandSchema.parse(call.arguments);
      const hook = await dependencies.manager.callable(input, context);
      const approved = context.approvalContext;
      if (
        approved?.kind !== "callable_script" ||
        approved.scriptId !== hook.id ||
        approved.revision !== hook.revision ||
        approved.sourceHash !== (await extensionRevision(hook)) ||
        approved.documentId !== context.target?.documentId ||
        approved.url !== context.site
      )
        throw domainError("STALE_TARGET", "审批后函数或页面已变化，请重新读取并审批");
      return dependencies.execute(hook, input.args, context);
    },
    undefined,
    () => true,
    async (call, context) => {
      await dependencies.manager.callable(call.arguments, context);
    },
  );
}
