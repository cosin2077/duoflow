import {
  type AgentRun,
  createId,
  domainError,
  type ToolCall,
  ToolCallSchema,
  type ToolDefinition,
  toolDefinitionDigest,
} from "@web-assist/contracts";

import type { DispatchContext, DispatchResult } from "../tools/dispatcher";

export interface UiToolRunnerDependencies {
  getRun(runId: AgentRun["id"]): Promise<AgentRun | undefined>;
  resolveDefinition(name: string, context: DispatchContext): Promise<ToolDefinition | undefined>;
  dispatch(call: ToolCall, context: DispatchContext): Promise<DispatchResult>;
  save(call: ToolCall): Promise<unknown>;
  now?: () => number;
}

export class UiToolRunner {
  private readonly now: () => number;

  constructor(private readonly dependencies: UiToolRunnerDependencies) {
    this.now = dependencies.now ?? Date.now;
  }

  async run(input: {
    runId: AgentRun["id"];
    tabId: number;
    name: string;
    definitionDigest: string;
    arguments: Record<string, unknown>;
  }): Promise<{ observation: string; artifactIds?: string[]; modelArtifactIds?: string[] }> {
    const run = await this.dependencies.getRun(input.runId);
    if (!run) throw domainError("NOT_FOUND", "Run not found");
    if (run.target?.tabId !== input.tabId) {
      throw domainError("PERMISSION_DENIED", "UI tool action belongs to another tab");
    }
    if (!run.target.url) throw domainError("STALE_TARGET", "Run target URL is unavailable");
    const context: DispatchContext = {
      surface: "page-ui",
      source: "page-ui",
      mode: run.mode,
      site: run.target.url,
      conversationId: run.conversationId,
      target: run.target,
    };
    const definition = await this.dependencies.resolveDefinition(input.name, context);
    if (!definition) throw domainError("NOT_FOUND", "UI tool is not registered");
    if (!definition.runtime.surfaces.includes("page-ui")) {
      throw domainError("PERMISSION_DENIED", "The tool is unavailable to page UI actions");
    }
    const currentDigest = await toolDefinitionDigest(definition);
    if (currentDigest !== input.definitionDigest) {
      throw domainError("STALE_TOOL_DEFINITION", "The UI tool definition changed");
    }
    const timestamp = this.now();
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: run.id,
      name: input.name,
      arguments: input.arguments,
      capability: definition.capability,
      definitionDigest: currentDigest,
      status: "dispatched",
      idempotencyKey: `ui:${crypto.randomUUID()}`,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    await this.dependencies.save(call);
    const result = await this.dependencies.dispatch(call, context);
    if (!result.ok) {
      await this.dependencies.save(
        ToolCallSchema.parse({
          ...call,
          status: result.error.code === "UNCERTAIN_SIDE_EFFECT" ? "uncertain" : "failed",
          observation: result.error.message,
          updatedAt: this.now(),
        }),
      );
      throw result.error;
    }
    await this.dependencies.save(
      ToolCallSchema.parse({
        ...call,
        status: "committed",
        observation: result.observation,
        artifactIds: result.artifactIds ?? [],
        updatedAt: this.now(),
      }),
    );
    return {
      observation: result.observation,
      ...(result.artifactIds === undefined ? {} : { artifactIds: result.artifactIds }),
      ...(result.modelArtifactIds === undefined
        ? {}
        : { modelArtifactIds: result.modelArtifactIds }),
    };
  }
}
