import {
  domainError,
  isImageToolObservation,
  type PermissionDomain,
  type RunId,
} from "@web-assist/contracts";

import {
  EnhancedControlPolicy,
  type EnhancedExecutionContext,
  type EnhancedExecutionWorld,
} from "./policy";

interface UserScriptInjectionResult {
  documentId: string;
  error?: string;
  frameId: number;
  result: unknown;
}

export interface UserScriptsApi {
  configureWorld?(properties: chrome.userScripts.WorldProperties): Promise<void>;
  getScripts(
    filter?: chrome.userScripts.UserScriptFilter,
  ): Promise<chrome.userScripts.RegisteredUserScript[]>;
  execute(injection: chrome.userScripts.UserScriptInjection): Promise<UserScriptInjectionResult[]>;
  register(scripts: chrome.userScripts.RegisteredUserScript[]): Promise<void>;
  resetWorldConfiguration?(worldId?: string): Promise<void>;
  unregister(filter: chrome.userScripts.UserScriptFilter): Promise<void>;
}

export interface UserScriptRequest {
  world: EnhancedExecutionWorld;
  code: string;
  messaging?: boolean;
  worldId?: string;
}

export interface UserScriptObservation {
  observation: string;
}

function runPrefix(runId: RunId): string {
  return `web-assist-${runId}-`;
}

const RUN_SCRIPT_PREFIX = "web-assist-run_";
const MAX_SCRIPT_RESULT_CHARS = 200_000;

function assertBoundedResult(result: string): string {
  if (result.length > MAX_SCRIPT_RESULT_CHARS && !isImageToolObservation(result)) {
    throw domainError(
      "QUOTA_EXCEEDED",
      "页面脚本结果超过200000字符；请写入文件并返回fileRef，或缩小结果",
    );
  }
  return result;
}

function serializeResult(value: unknown): string {
  return assertBoundedResult(JSON.stringify(value) ?? "null");
}

export class UserScriptExecutor {
  private generation = 0;

  constructor(
    private readonly api: UserScriptsApi,
    private readonly loadSettings: () => Promise<PermissionDomain>,
    private readonly policy = new EnhancedControlPolicy(),
  ) {}

  async execute(
    request: UserScriptRequest,
    context: EnhancedExecutionContext,
    brokerResult?: Promise<UserScriptObservation>,
  ): Promise<UserScriptObservation> {
    const generation = this.generation;
    context.signal?.throwIfAborted();
    await this.assertAvailable(request.world, context);
    context.signal?.throwIfAborted();
    const worldId = request.worldId;
    if (request.messaging === true) {
      if (request.world !== "USER_SCRIPT" || !worldId || this.api.configureWorld === undefined) {
        throw domainError(
          "INVALID_CONFIGURATION",
          "User-script messaging requires an isolated world",
        );
      }
      await this.api.configureWorld({ worldId, messaging: true });
      if (context.signal?.aborted) {
        await this.api.resetWorldConfiguration?.(worldId).catch(() => undefined);
        context.signal.throwIfAborted();
      }
    }
    try {
      await context.beforeInject?.();
      context.signal?.throwIfAborted();
      if (generation !== this.generation)
        throw domainError("PERMISSION_DENIED", "Enhanced Page Control permission was revoked");
      const results = await this.api.execute({
        injectImmediately: true,
        js: [{ code: request.code }],
        target:
          context.target.chromeDocumentId === undefined
            ? { tabId: context.target.tabId, frameIds: [context.target.frameId] }
            : { tabId: context.target.tabId, documentIds: [context.target.chromeDocumentId] },
        world: request.world,
        ...(request.worldId === undefined ? {} : { worldId: request.worldId }),
      });
      const failure = results.find((result) => result.error !== undefined);
      if (failure?.error !== undefined) {
        throw domainError("INTERNAL", "User script execution failed", false, {
          error: failure.error,
          frameId: failure.frameId,
        });
      }
      if (brokerResult !== undefined) {
        const result = await brokerResult;
        return { ...result, observation: assertBoundedResult(result.observation) };
      }
      const value =
        results.length === 1 ? results[0]?.result : results.map((result) => result.result);
      return { observation: serializeResult(value) };
    } finally {
      if (request.messaging === true && worldId !== undefined) {
        await this.api.resetWorldConfiguration?.(worldId).catch(() => undefined);
      }
    }
  }

  async registerForRun(
    request: UserScriptRequest,
    context: EnhancedExecutionContext,
  ): Promise<{ id: string }> {
    const generation = this.generation;
    context.signal?.throwIfAborted();
    await this.assertAvailable(request.world, context);
    context.signal?.throwIfAborted();
    this.policy.assertEnabled(await this.loadSettings());
    await context.beforeInject?.();
    context.signal?.throwIfAborted();
    if (generation !== this.generation)
      throw domainError("PERMISSION_DENIED", "Enhanced Page Control permission was revoked");
    const id = `${runPrefix(context.runId)}${crypto.randomUUID()}`;
    try {
      await this.api.register([
        {
          id,
          js: [{ code: request.code }],
          matches: [this.policy.sitePattern(context.site)],
          runAt: "document_start",
          world: request.world,
        },
      ]);
      context.signal?.throwIfAborted();
      this.policy.assertEnabled(await this.loadSettings());
      await context.beforeInject?.();
      context.signal?.throwIfAborted();
      if (generation !== this.generation)
        throw domainError("PERMISSION_DENIED", "Enhanced Page Control permission was revoked");
    } catch (error) {
      await this.api.unregister({ ids: [id] }).catch(() => undefined);
      throw error;
    }
    return { id };
  }

  async cleanupRun(runId: RunId): Promise<void> {
    const scripts = await this.api.getScripts();
    const ids = scripts.map((script) => script.id).filter((id) => id.startsWith(runPrefix(runId)));
    if (ids.length > 0) await this.api.unregister({ ids });
  }

  async cleanupAll(): Promise<void> {
    this.generation += 1;
    const scripts = await this.api.getScripts();
    const ids = scripts.map((script) => script.id).filter((id) => id.startsWith(RUN_SCRIPT_PREFIX));
    if (ids.length > 0) await this.api.unregister({ ids });
  }

  private async assertAvailable(
    world: EnhancedExecutionWorld,
    context: EnhancedExecutionContext,
  ): Promise<void> {
    this.policy.assertEnabled(await this.loadSettings());
    this.policy.assertWorldAllowed(world, context);
    try {
      await this.api.getScripts();
    } catch {
      throw domainError(
        "INVALID_CONFIGURATION",
        "请在 Chrome 扩展详情中开启“允许用户脚本”，然后重试。",
      );
    }
  }
}

export function getChromeUserScriptsApi(): UserScriptsApi {
  // Chrome can grant/revoke this API while the MV3 worker remains alive.
  // Resolve it for each operation rather than capturing an unavailable API at startup.
  const current = () => {
    if (!chrome.userScripts) {
      throw domainError(
        "INVALID_CONFIGURATION",
        "请在 Chrome 扩展详情中开启“允许用户脚本”，然后重试。",
      );
    }
    return chrome.userScripts;
  };
  return {
    configureWorld: async (properties) => {
      const api = current();
      if (typeof api.configureWorld !== "function")
        throw domainError("INVALID_CONFIGURATION", "当前浏览器不支持用户脚本消息通道");
      return api.configureWorld(properties);
    },
    getScripts: async (filter) => current().getScripts(filter),
    execute: async (injection) => current().execute(injection),
    register: async (scripts) => current().register(scripts),
    resetWorldConfiguration: async (worldId) => current().resetWorldConfiguration?.(worldId),
    unregister: async (filter) => current().unregister(filter),
  };
}
