import {
  createId,
  type DomainError,
  type DomainErrorCode,
  RequestIdSchema,
  type RpcRequest,
  RpcResponseSchema,
} from "@web-assist/contracts";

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

export function createChromeRpcClient(): RpcClient {
  return createRpcClient((request) => chrome.runtime.sendMessage(request));
}
