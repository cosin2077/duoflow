import { domainError, type PermissionDomain, type RunId } from "@web-assist/contracts";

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
  getScripts(
    filter?: chrome.userScripts.UserScriptFilter,
  ): Promise<chrome.userScripts.RegisteredUserScript[]>;
  execute(injection: chrome.userScripts.UserScriptInjection): Promise<UserScriptInjectionResult[]>;
  register(scripts: chrome.userScripts.RegisteredUserScript[]): Promise<void>;
  unregister(filter: chrome.userScripts.UserScriptFilter): Promise<void>;
}

export interface UserScriptRequest {
  world: EnhancedExecutionWorld;
  code: string;
}

export interface UserScriptObservation {
  observation: string;
}

function runPrefix(runId: RunId): string {
  return `web-assist-${runId}-`;
}

const RUN_SCRIPT_PREFIX = "web-assist-run_";

function serializeResult(value: unknown): string {
  return JSON.stringify(value) ?? "null";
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
  ): Promise<UserScriptObservation> {
    await this.assertAvailable(request.world, context);
    const results = await this.api.execute({
      injectImmediately: true,
      js: [{ code: request.code }],
      target: { tabId: context.target.tabId, frameIds: [context.target.frameId] },
      world: request.world,
    });
    const failure = results.find((result) => result.error !== undefined);
    if (failure?.error !== undefined) {
      throw domainError("INTERNAL", "User script execution failed", false, {
        error: failure.error,
        frameId: failure.frameId,
      });
    }
    const value =
      results.length === 1 ? results[0]?.result : results.map((result) => result.result);
    return { observation: serializeResult(value) };
  }

  async registerForRun(
    request: UserScriptRequest,
    context: EnhancedExecutionContext,
  ): Promise<{ id: string }> {
    const generation = this.generation;
    await this.assertAvailable(request.world, context);
    const id = `${runPrefix(context.runId)}${crypto.randomUUID()}`;
    await this.api.register([
      {
        id,
        js: [{ code: request.code }],
        matches: [this.policy.sitePattern(context.site)],
        runAt: "document_start",
        world: request.world,
      },
    ]);
    if (generation !== this.generation) {
      await this.api.unregister({ ids: [id] }).catch(() => undefined);
      throw domainError("PERMISSION_DENIED", "Enhanced Page Control permission was revoked");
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
        "Chrome User Scripts must be enabled for Web Assist",
      );
    }
  }
}

export function getChromeUserScriptsApi(): UserScriptsApi {
  return chrome.userScripts;
}
