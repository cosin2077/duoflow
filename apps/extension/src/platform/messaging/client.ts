import {
  createId,
  type DomainError,
  type DomainErrorCode,
  RequestIdSchema,
  type RpcRequest,
  RpcResponseSchema,
} from "@duoflow/contracts";

export type RpcTransport = (request: RpcRequest) => Promise<unknown>;

export class RpcClientError extends Error {
  readonly code: DomainErrorCode;
  readonly retryable: boolean;
  readonly details: Record<string, unknown> | undefined;

  constructor(error: DomainError) {
    super(error.message);
    this.name = "RpcClientError";
    this.code = error.code;
    this.retryable = error.retryable;
    this.details = error.details;
  }
}

export interface RpcClient {
  call<T = unknown>(method: string, params: unknown): Promise<T>;
}

export function createRpcClient(transport: RpcTransport): RpcClient {
  return {
    async call<T>(method: string, params: unknown): Promise<T> {
      const request: RpcRequest = {
        version: 1,
        id: RequestIdSchema.parse(createId("request")),
        method,
        params,
      };
      const parsedResponse = RpcResponseSchema.safeParse(await transport(request));
      if (!parsedResponse.success || parsedResponse.data.id !== request.id) {
        throw new RpcClientError({
          code: "INVALID_MESSAGE",
          message: "Invalid or uncorrelated RPC response",
          retryable: false,
        });
      }
      if (!parsedResponse.data.ok) {
        throw new RpcClientError(parsedResponse.data.error);
      }
      return parsedResponse.data.value as T;
    },
  };
}

let rpcTargetTabId: number | undefined;
const UNTARGETED_METHODS = new Set([
  "agent.approval.view",
  "agent.ui.visibility",
  "agent.history.list",
  "agent.history.search",
  "agent.history.get",
  "agent.history.rename",
  "agent.history.pin",
  "agent.history.delete",
]);

/**
 * Side Panel only: bind agent RPCs to the browser tab the panel follows. The
 * background honours this for trusted native panels and sidepanel.html tabs.
 */
export function setRpcTargetTab(tabId: number | undefined): void {
  rpcTargetTabId = tabId;
}

export function withRpcTarget(
  request: RpcRequest,
  tabId: number | null | undefined = rpcTargetTabId,
): RpcRequest {
  if (tabId === undefined || tabId === null || UNTARGETED_METHODS.has(request.method))
    return request;
  if (!request.method.startsWith("agent.") && !request.method.startsWith("trajectory."))
    return request;
  const params = request.params;
  if (params === null || typeof params !== "object" || Array.isArray(params)) return request;
  return { ...request, params: { ...params, targetTabId: tabId } };
}

const SW_WAKEUP_RETRY_DELAYS_MS = [50, 100, 200, 400] as const;

function isServiceWorkerColdStartError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /Receiving end does not exist/iu.test(message);
}

export function createChromeRpcClient(targetTabId?: number | null): RpcClient {
  return createRpcClient(async (request) => {
    const payload = withRpcTarget(request, targetTabId);
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await chrome.runtime.sendMessage(payload);
      } catch (error) {
        const delayMs = SW_WAKEUP_RETRY_DELAYS_MS[attempt];
        if (delayMs === undefined || !isServiceWorkerColdStartError(error)) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  });
}
