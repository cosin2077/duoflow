import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  DriveAuthBrokerError,
  DriveAuthRefreshTokenSchema,
  type DriveAuthScope,
  DriveAuthTokenSchema,
} from "../../drive-auth/drive-auth-broker.js";
import { AppError } from "../../shared/errors.js";
import type { RouteContext } from "../route-context.js";

const ScopeSchema = z.enum(["drive.file", "drive"]);
const StartBodySchema = z.object({ scope: ScopeSchema }).strict();
const PollQuerySchema = z.object({ state: z.string().min(43).max(256) }).strict();
const CallbackQuerySchema = z
  .object({
    state: z.string().min(43).max(256),
    handoff_code: z.string().min(1).max(8192).optional(),
    error: z.string().min(1).max(128).optional(),
  })
  .strict()
  .refine((value) => Boolean(value.handoff_code) !== Boolean(value.error), {
    message: "授权回调结果无效",
  });
const RefreshBodySchema = z
  .object({ scope: ScopeSchema, refreshToken: z.string().min(1).max(8192) })
  .strict();
function brokerError(error: unknown): AppError {
  if (error instanceof DriveAuthBrokerError) {
    // Broker errors are already sanitized and actionable (no provider response body or token is included).
    // Expose them through the BFF so the userscript can distinguish reauth, scope and configuration failures.
    return new AppError(error.statusCode, error.code, error.message, { expose: true });
  }
  return new AppError(502, "DRIVE_AUTH_FAILED", "Drive OAuth 授权失败");
}

function ownerFromRequest(
  context: RouteContext,
  request: Parameters<RouteContext["getTenant"]>[0],
): string {
  return context.getTenant(request).user.username;
}

export async function registerDriveAuthRoutes(
  app: FastifyInstance,
  context: RouteContext,
): Promise<void> {
  const broker = context.driveAuthBroker;
  if (!broker) return;
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { apiMount } = context;

  api.post(
    `${apiMount}/drive/oauth/start`,
    { schema: { body: StartBodySchema } },
    async (request) => {
      try {
        const result = await broker.start(
          ownerFromRequest(context, request),
          request.body.scope as DriveAuthScope,
        );
        return {
          ok: true,
          state: result.state,
          authorizeUrl: result.authorizeUrl,
          scope: result.scope,
          expiresAt: result.expiresAt,
        };
      } catch (error) {
        throw brokerError(error);
      }
    },
  );

  // drive-auth 回调不携带 Server 用户凭据；state 是高熵且仅在 broker 内存中登记的事务句柄。
  api.get(
    `${apiMount}/drive/oauth/callback`,
    { schema: { security: [], querystring: CallbackQuerySchema } },
    async (request) => {
      try {
        if (request.query.error) broker.fail(request.query.state);
        else await broker.complete(request.query.state, request.query.handoff_code as string);
        return { ok: true, status: "accepted" };
      } catch (error) {
        throw brokerError(error);
      }
    },
  );

  api.get(
    `${apiMount}/drive/oauth/poll`,
    { schema: { querystring: PollQuerySchema } },
    async (request) => {
      try {
        const result = await broker.poll(ownerFromRequest(context, request), request.query.state);
        if (result.status === "completed")
          return { ok: true, status: result.status, ...DriveAuthTokenSchema.parse(result.token) };
        return {
          ok: true,
          status: result.status,
          ...(result.status === "failed" ? { error: result.error } : {}),
        };
      } catch (error) {
        throw brokerError(error);
      }
    },
  );

  api.post(
    `${apiMount}/drive/oauth/refresh`,
    { schema: { body: RefreshBodySchema } },
    async (request) => {
      try {
        const token = await broker.refresh(
          ownerFromRequest(context, request),
          request.body.scope as DriveAuthScope,
          request.body.refreshToken,
        );
        return { ok: true, ...DriveAuthRefreshTokenSchema.parse(token) };
      } catch (error) {
        throw brokerError(error);
      }
    },
  );
}
