import {
  type AgentRun,
  type AgentSessionSnapshot,
  DomainErrorSchema,
  domainError,
  type RpcRequest,
  RpcRequestSchema,
  type RpcResponse,
  RunIdSchema,
} from "@web-assist/contracts";
import { z } from "zod";

import { isTrustedExtensionPage } from "../settings/access";
import type { DocumentBinding } from "../supervisor/document-registry";
import type { StartAgentInput } from "./workflow";

interface AgentRouteWorkflow {
  start(input: StartAgentInput): Promise<AgentSessionSnapshot>;
  getSnapshot(runId: AgentRun["id"]): Promise<AgentSessionSnapshot | undefined>;
  findLatestForTab(tabId: number): Promise<AgentSessionSnapshot | undefined>;
  steer(runId: AgentRun["id"], message: string): void;
  stop(runId: AgentRun["id"]): Promise<void>;
  getPendingApproval?(runId: AgentRun["id"]): Promise<unknown>;
  resolveApproval?(runId: AgentRun["id"], decision: "approve" | "reject"): Promise<void>;
}

interface AgentRouteDocuments {
  get(tabId: number, frameId?: number): DocumentBinding | undefined;
}

interface AgentMessageSender {
  id?: string | undefined;
  url?: string | undefined;
  frameId?: number | undefined;
  tab?: { id?: number | undefined; windowId?: number | undefined } | undefined;
}

export interface AgentMessageHandlerOptions {
  workflow: Promise<AgentRouteWorkflow>;
  documents: AgentRouteDocuments;
  extensionId: string;
}

const EmptySchema = z.object({}).strict();
const StartSchema = z.object({ prompt: z.string().trim().min(1).max(100_000) }).strict();
const RunSchema = z.object({ runId: RunIdSchema }).strict();
const SteerSchema = z
  .object({ runId: RunIdSchema, message: z.string().trim().min(1).max(100_000) })
  .strict();
const ResolveApprovalSchema = z
  .object({ runId: RunIdSchema, decision: z.enum(["approve", "reject"]) })
  .strict();

function success(request: RpcRequest, value: unknown): RpcResponse {
  return { version: 1, id: request.id, ok: true, value };
}

function failure(request: RpcRequest, error: unknown): RpcResponse {
  const parsed = DomainErrorSchema.safeParse(error);
  return {
    version: 1,
    id: request.id,
    ok: false,
    error: parsed.success ? parsed.data : domainError("INTERNAL", "The agent request failed"),
  };
}

function requireTab(sender: AgentMessageSender): number {
  if (sender.tab?.id === undefined) {
    throw domainError("PERMISSION_DENIED", "Agent page requests require a sender tab");
  }
  return sender.tab.id;
}

export function createAgentMessageHandler(options: AgentMessageHandlerOptions) {
  return async (input: unknown, sender: AgentMessageSender): Promise<RpcResponse> => {
    const parsedRequest = RpcRequestSchema.safeParse(input);
    if (!parsedRequest.success) {
      throw new Error("Agent handler requires a valid RPC request");
    }
    const request = parsedRequest.data;
    try {
      const workflow = await options.workflow;
      const trustedPage = isTrustedExtensionPage(sender, options.extensionId);
      switch (request.method) {
        case "agent.start": {
          const { prompt } = StartSchema.parse(request.params);
          const tabId = requireTab(sender);
          const frameId = sender.frameId ?? 0;
          const document = options.documents.get(tabId, frameId);
          if (!document) throw domainError("STALE_TARGET", "The sender document is not registered");
          return success(
            request,
            await workflow.start({
              prompt,
              mode: "autonomous",
              target: {
                tabId,
                ...(sender.tab?.windowId === undefined ? {} : { windowId: sender.tab.windowId }),
                frameId,
                documentId: document.documentId,
                url: document.url,
                navigationEpoch: document.navigationEpoch,
              },
            }),
          );
        }
        case "agent.current": {
          EmptySchema.parse(request.params);
          return success(request, await workflow.findLatestForTab(requireTab(sender)));
        }
        case "agent.approval.get": {
          if (!trustedPage) {
            throw domainError("PERMISSION_DENIED", "Approvals require a trusted extension page");
          }
          const { runId } = RunSchema.parse(request.params);
          if (!workflow.getPendingApproval) {
            throw domainError("NOT_FOUND", "Approval workflow is unavailable");
          }
          return success(request, await workflow.getPendingApproval(runId));
        }
        case "agent.approval.resolve": {
          if (!trustedPage) {
            throw domainError("PERMISSION_DENIED", "Approvals require a trusted extension page");
          }
          const { runId, decision } = ResolveApprovalSchema.parse(request.params);
          if (!workflow.resolveApproval) {
            throw domainError("NOT_FOUND", "Approval workflow is unavailable");
          }
          await workflow.resolveApproval(runId, decision);
          return success(request, { resolved: true });
        }
        case "agent.get":
        case "agent.stop":
        case "agent.steer": {
          const runId =
            request.method === "agent.steer"
              ? SteerSchema.parse(request.params).runId
              : RunSchema.parse(request.params).runId;
          const snapshot = await workflow.getSnapshot(runId);
          if (!snapshot) throw domainError("NOT_FOUND", "Run not found");
          if (!trustedPage && snapshot.run.target?.tabId !== requireTab(sender)) {
            throw domainError("PERMISSION_DENIED", "Run belongs to another tab");
          }
          if (request.method === "agent.get") return success(request, snapshot);
          if (request.method === "agent.steer") {
            const steer = SteerSchema.parse(request.params);
            workflow.steer(steer.runId, steer.message);
            return success(request, { accepted: true });
          }
          await workflow.stop(runId);
          return success(request, { stopped: true });
        }
        default:
          throw domainError("NOT_FOUND", `Unknown agent RPC method: ${request.method}`);
      }
    } catch (error) {
      if (error instanceof z.ZodError) {
        return failure(request, domainError("INVALID_MESSAGE", "Invalid agent parameters"));
      }
      return failure(request, error);
    }
  };
}
