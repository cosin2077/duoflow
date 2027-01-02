import type { FastifyRequest } from "fastify";
import type { AuthConfig, Authenticator, AuthUser } from "../auth/auth-tenant.js";
import type { ConsoleSessionStore } from "../auth/console-session.js";
import type { ServerConfig } from "../config/config.js";
import type { ConsoleEventBus } from "../console/console-events.js";
import type { DriveAuthBrokerLike } from "../drive-auth/drive-auth-broker.js";
import type { EvalJobStore } from "../evals/job-store.js";
import type { FetchGateway } from "../fetch/fetch-gateway.js";
import type { FileWorkspace } from "../files/file-workspace.js";
import type { MetricsRegistry, MetricsSnapshot } from "../observability/metrics.js";
import type { ConversationReadCache } from "../remote-control/conversation-read-cache.js";
import type { RemoteTaskStore } from "../remote-control/task-coordinator.js";
import type { RemoteWsRpcMethod } from "../remote-control/ws-gateway.js";
import type { StoragePolicy } from "../storage/storage-policy.js";
import type { storagePaths } from "../storage/tenant-storage.js";
import type { EdgeTtsAdapter } from "../tts/edge-tts-adapter.js";
import type { VpsApprovalStore } from "../vps/approval-store.js";
import type { CommandJudge } from "../vps/command-judge.js";
import type { VpsExecGateway } from "../vps/exec-gateway.js";

export interface TenantModules {
  readonly user: AuthUser;
  readonly files: FileWorkspace;
  readonly remote: RemoteTaskStore;
  readonly evalJobs: EvalJobStore;
  readonly consoleEvents: ConsoleEventBus;
  readonly paths: ReturnType<typeof storagePaths>;
  readonly storagePolicy: StoragePolicy;
}

export interface RouteContext {
  readonly apiMount: string;
  readonly consoleMount: string;
  readonly config: ServerConfig;
  readonly authConfig: AuthConfig;
  readonly authenticator: Authenticator;
  readonly consoleSessions: ConsoleSessionStore;
  readonly getOriginalUrl: (request: FastifyRequest) => string;
  readonly recordAuthFailure: (request: FastifyRequest) => void;
  readonly fetchGateway: FetchGateway;
  readonly tts: EdgeTtsAdapter;
  readonly vpsGateway: VpsExecGateway;
  readonly vpsJudge: CommandJudge;
  readonly vpsApprovals: VpsApprovalStore;
  readonly driveAuthBroker?: DriveAuthBrokerLike | undefined;
  readonly getTenant: (request: FastifyRequest) => TenantModules;
  readonly issueRemoteWsTicket: (request: FastifyRequest) => { ticket: string; expiresAt: number };
  readonly callRemoteClientRpc: (
    request: FastifyRequest,
    clientId: string,
    method: RemoteWsRpcMethod,
    params: Record<string, unknown>,
    timeoutMs?: number,
  ) => Promise<Record<string, unknown>>;
  readonly conversationReadCache: ConversationReadCache;
  readonly tenantFor: (user: AuthUser) => TenantModules;
  readonly metrics: MetricsRegistry;
  readonly metricsSnapshot: () => Promise<MetricsSnapshot>;
}
