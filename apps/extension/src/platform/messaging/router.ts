import {
  createId,
  DomainErrorSchema,
  domainError,
  RequestIdSchema,
  type RpcRequest,
  RpcRequestSchema,
  type RpcResponse,
} from "@web-assist/contracts";
import type { z } from "zod";

type RpcHandler<T> = (params: T, request: RpcRequest) => unknown | Promise<unknown>;

interface RegisteredHandler<T = unknown> {
  schema: z.ZodType<T>;
  handle: RpcHandler<T>;
}

export class RpcRouter {
  private readonly handlers = new Map<string, RegisteredHandler>();

  register<T>(method: string, schema: z.ZodType<T>, handle: RpcHandler<T>): this {
    if (this.handlers.has(method)) {
      throw new Error(`RPC method is already registered: ${method}`);
    }
    this.handlers.set(method, { schema, handle } as RegisteredHandler);
    return this;
  }

  async dispatch(input: unknown): Promise<RpcResponse> {
    const parsedRequest = RpcRequestSchema.safeParse(input);
    if (!parsedRequest.success) {
      return {
        version: 1,
        id: RequestIdSchema.parse(createId("request")),
        ok: false,
        error: domainError("INVALID_MESSAGE", "Invalid RPC request"),
      };
    }

    const request = parsedRequest.data;
    const registered = this.handlers.get(request.method);
    if (registered === undefined) {
      return {
        version: 1,
        id: request.id,
        ok: false,
        error: domainError("NOT_FOUND", `Unknown RPC method: ${request.method}`),
      };
    }

    const parsedParams = registered.schema.safeParse(request.params);
    if (!parsedParams.success) {
      return {
        version: 1,
        id: request.id,
        ok: false,
        error: domainError("INVALID_MESSAGE", "Invalid RPC method parameters"),
      };
    }

    try {
      return {
        version: 1,
        id: request.id,
        ok: true,
        value: await registered.handle(parsedParams.data, request),
      };
    } catch (error) {
      const parsedError = DomainErrorSchema.safeParse(error);
      return {
        version: 1,
        id: request.id,
        ok: false,
        error: parsedError.success
          ? parsedError.data
          : domainError("INTERNAL", "The RPC handler failed"),
      };
    }
  }
}
