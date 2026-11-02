import {
  CustomToolSchema,
  DomainErrorSchema,
  domainError,
  RpcRequestSchema,
  type RpcResponse,
  type SettingsSnapshot,
} from "@web-assist/contracts";
import { z } from "zod";
import type { LifecycleHookToolApproval } from "../agent/lifecycle-hook-tool-approval";
import { validateCustomToolImplementation } from "../agent/runtime-customization";
import type { DocumentRegistry } from "../supervisor/document-registry";
import { authorizePageRuntimePlugin } from "./page-plugin-access";
import {
  normalizeSiteToolRegistration,
  pageRegistrationCustomTools,
  type SiteToolRegistrationInput,
  SiteToolRegistrationInputSchema,
  type SiteToolRegistrationStore,
  siteToolCapabilityDigests,
  siteToolManifestText,
  stableSiteToolHash,
  stableSiteToolText,
} from "./site-tool-registration";

const RequestParamsSchema = z
  .object({
    documentId: z.string().min(1).max(200),
    registration: SiteToolRegistrationInputSchema,
  })
  .strict();

interface Sender {
  id?: string;
  url?: string;
  documentId?: string;
  tab?: { id?: number };
  frameId?: number;
}

interface TrustedSender extends Sender {
  url: string;
  documentId: string;
  tab: { id: number };
  frameId: number;
}

interface SettingsAccess {
  getSnapshot(): Promise<SettingsSnapshot>;
}

interface PageSiteToolRouteDependencies {
  extensionId: string;
  documents: DocumentRegistry;
  settings: SettingsAccess;
  registrations: SiteToolRegistrationStore;
  approvals: Pick<LifecycleHookToolApproval, "request">;
  builtInNames: ReadonlySet<string>;
}

function response(request: z.infer<typeof RpcRequestSchema>, value: unknown): RpcResponse {
  return { version: 1, id: request.id, ok: true, value };
}

function failure(
  request: z.infer<typeof RpcRequestSchema>,
  code:
    | "INVALID_MESSAGE"
    | "INVALID_CONFIGURATION"
    | "PERMISSION_DENIED"
    | "STALE_TARGET"
    | "INTERNAL",
  message: string,
): RpcResponse {
  return { version: 1, id: request.id, ok: false, error: domainError(code, message) };
}

function parseCustomTools(raw: string) {
  if (!raw.trim()) return [];
  return CustomToolSchema.array().parse(JSON.parse(raw));
}

function siteCustomToolNames(snapshot: SettingsSnapshot, origin: string): Set<string> {
  const url = new URL(origin);
  const names = new Set<string>();
  for (const raw of [
    snapshot.extensions.globalToolsRaw,
    snapshot.extensions.siteToolsRaw[url.hostname] ?? "",
    snapshot.extensions.siteToolsRaw[url.host] ?? "",
  ]) {
    for (const tool of parseCustomTools(raw)) names.add(tool.name);
  }
  return names;
}

function sameRegistration(
  existing: z.infer<typeof CustomToolSchema>,
  requested: SiteToolRegistrationInput["tools"][number],
): boolean {
  // existing 是入库后的归一化结果（description/implementation 已 trim、connectOrigins 已去重排序），
  // 请求侧必须跑同一套归一化再比较，否则仅顺序或首尾空白差异就会被判为「变更」。
  return (
    existing.implementation === requested.implementation.trim() &&
    existing.description === requested.description.trim() &&
    existing.runtime === requested.runtime &&
    stableSiteToolText(existing.parameters) === stableSiteToolText(requested.parameters) &&
    stableSiteToolText(existing.connectOrigins) ===
      stableSiteToolText([...new Set(requested.connectOrigins)].sort())
  );
}

export function createPageSiteToolRoute(dependencies: PageSiteToolRouteDependencies) {
  return (message: unknown, sender: Sender): Promise<RpcResponse> | undefined => {
    const request = RpcRequestSchema.safeParse(message);
    if (!request.success || request.data.method !== "page.site-tools.register") return undefined;
    if (
      sender.id !== dependencies.extensionId ||
      sender.tab?.id === undefined ||
      sender.frameId === undefined ||
      sender.documentId === undefined ||
      sender.url === undefined
    ) {
      return Promise.resolve(
        failure(request.data, "PERMISSION_DENIED", "页面工具注册缺少可信文档身份"),
      );
    }
    const trustedSender: TrustedSender = {
      ...sender,
      url: sender.url,
      documentId: sender.documentId,
      tab: { id: sender.tab.id },
      frameId: sender.frameId,
    };

    return (async () => {
      const authorizationContext = dependencies.registrations.authorizationContext();
      const authorizationRevision = authorizationContext.revision;
      try {
        const params = RequestParamsSchema.parse(request.data.params);
        const identity = await revalidatePageRegistration(
          dependencies,
          trustedSender,
          params.documentId,
        );
        const manifest = normalizeSiteToolRegistration(identity.origin, params.registration);
        for (const tool of manifest.tools) validateCustomToolImplementation(tool.implementation);
        const manifestText = siteToolManifestText(manifest);
        const capabilityHash = stableSiteToolHash(manifest);
        const toolDigests = await siteToolCapabilityDigests(manifest);
        const stringTools = pageRegistrationCustomTools(manifest);
        const persistedNames = new Set(stringTools.map(({ name }) => name));
        const delegatedNames = manifest.tools
          .filter(
            (tool) =>
              tool.runtime === "privileged" || (manifest.persist && persistedNames.has(tool.name)),
          )
          .map(({ name }) => name);

        return await dependencies.registrations.serializeOrigin(identity.origin, async () => {
          await revalidatePageRegistration(
            dependencies,
            trustedSender,
            params.documentId,
            authorizationRevision,
          );
          const currentSettings = await dependencies.settings.getSnapshot();
          const reserved = siteCustomToolNames(currentSettings, identity.origin);
          const persistent = await dependencies.registrations.listPersistent(identity.origin);
          const session = await dependencies.registrations.listSessionTools(
            identity.origin,
            params.documentId,
          );
          const previousByName = new Map(
            [...persistent, ...session].map((tool) => [tool.name, tool]),
          );
          for (const tool of manifest.tools) {
            if (dependencies.builtInNames.has(tool.name) || reserved.has(tool.name)) {
              return failure(
                request.data,
                "INVALID_CONFIGURATION",
                `工具 ${tool.name} 与扩展现有工具冲突`,
              );
            }
            const existing = previousByName.get(tool.name);
            if (existing !== undefined && !sameRegistration(existing, tool) && !manifest.replace) {
              return failure(
                request.data,
                "INVALID_CONFIGURATION",
                `工具 ${tool.name} 已登记；仅可通过 replace:true 替换原登记`,
              );
            }
          }

          const existingApproval = await dependencies.registrations.findApproval(
            identity.origin,
            manifestText,
          );
          if (existingApproval === undefined) {
            const approved = await dependencies.approvals.request({
              hookId: `site-tools:${capabilityHash}`,
              hookName: "网页工具注册",
              toolName: "register_site_tools",
              toolDescription: [
                `请求方 Origin: ${identity.origin}`,
                `Capability: ${capabilityHash}`,
                `持久化: ${manifest.persist ? "是（字符串实现）" : "否"}`,
                ...manifest.tools.map(
                  (tool) =>
                    `${tool.name} [${tool.runtime}] ${tool.implementationKind === "function" ? "闭包不可持久化" : "字符串实现"}`,
                ),
              ].join("\n"),
              origin: identity.origin,
              arguments: {
                capabilityHash,
                context: manifest.context,
                persist: manifest.persist,
                tools: manifest.tools.map((tool) => ({
                  name: tool.name,
                  description: tool.description,
                  runtime: tool.runtime,
                  connectOrigins: tool.connectOrigins,
                  manifest: tool.manifest,
                  implementationKind: tool.implementationKind,
                  implementation: tool.implementation,
                })),
              },
              signal: authorizationContext.signal,
              target: {
                tabId: trustedSender.tab.id,
                frameId: trustedSender.frameId,
                documentId: trustedSender.documentId,
              },
            });
            if (!approved) {
              return response(request.data, {
                approved: false,
                capabilityHash,
                toolDigests: {},
                persistedNames: [],
                delegatedNames: [],
              });
            }
            await revalidatePageRegistration(
              dependencies,
              trustedSender,
              params.documentId,
              authorizationRevision,
            );
            await dependencies.registrations.approve(
              {
                capabilityHash,
                manifestText,
                origin: identity.origin,
                approvedAt: Date.now(),
                replacedNames: manifest.replace ? manifest.tools.map(({ name }) => name) : [],
                persistedTools: manifest.persist ? stringTools : [],
              },
              authorizationRevision,
            );
          }

          await revalidatePageRegistration(
            dependencies,
            trustedSender,
            params.documentId,
            authorizationRevision,
          );
          const sessionTools = stringTools.filter((tool) => tool.runtime === "privileged");
          await dependencies.registrations.saveSessionTools(
            {
              documentId: params.documentId,
              origin: identity.origin,
              tabId: trustedSender.tab.id,
              frameId: trustedSender.frameId,
              toolContexts: Object.fromEntries(
                sessionTools.map(({ name }) => [name, manifest.context]),
              ),
              tools: manifest.persist ? [] : sessionTools,
              updatedAt: Date.now(),
            },
            {
              replaceNames: manifest.tools.map(({ name }) => name),
              expectedRevision: authorizationRevision,
            },
          );
          await revalidatePageRegistration(
            dependencies,
            trustedSender,
            params.documentId,
            authorizationRevision,
          );
          return response(request.data, {
            approved: true,
            capabilityHash,
            toolDigests,
            persistedNames: manifest.persist ? [...persistedNames] : [],
            delegatedNames,
          });
        });
      } catch (error) {
        if (DomainErrorSchema.safeParse(error).success) {
          const parsed = DomainErrorSchema.parse(error);
          return { version: 1, id: request.data.id, ok: false, error: parsed };
        }
        if (error instanceof z.ZodError) {
          return failure(request.data, "INVALID_MESSAGE", "页面工具注册清单无效");
        }
        const message = error instanceof Error ? error.message : "页面工具注册失败";
        const code =
          message.includes("已存在") || message.includes("冲突")
            ? "INVALID_CONFIGURATION"
            : "INTERNAL";
        return failure(request.data, code, message);
      }
    })();
  };
}

async function revalidatePageRegistration(
  dependencies: PageSiteToolRouteDependencies,
  sender: TrustedSender,
  documentId: string,
  expectedRevision?: number,
): Promise<{ origin: string; tabId: number; frameId: number; documentId: string }> {
  const settings = await dependencies.settings.getSnapshot();
  const identity = authorizePageRuntimePlugin(
    { documentId },
    { tabId: sender.tab.id, frameId: sender.frameId },
    dependencies.documents,
    {
      enhancedControl: settings.permissions.enhancedControl.enabled,
      runJs: settings.permissions.enhancedControl.enabled,
      pageRuntimePlugins: settings.permissions.pageExtensions.enabled,
    },
  );
  const current = dependencies.documents.get(sender.tab.id, sender.frameId);
  if (
    sender.documentId !== current?.chromeDocumentId ||
    new URL(sender.url).origin !== identity.origin
  ) {
    throw domainError("STALE_TARGET", "页面工具注册的 Chrome Document 或 Origin 已变化");
  }
  if (
    expectedRevision !== undefined &&
    dependencies.registrations.getAuthorizationRevision() !== expectedRevision
  ) {
    throw domainError("PERMISSION_DENIED", "页面工具授权已因权限撤销而失效");
  }
  return identity;
}
