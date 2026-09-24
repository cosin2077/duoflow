import {
  AppsAuthorizationModeSchema,
  AppsAuthProfileSchema,
  AppsDiscoverInputSchema,
  AppsDiscoverResultSchema,
  domainError,
} from "@web-assist/contracts";
import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";
import type { AppsConnectionStore } from "./connections";
import type { AppsOperationRegistry } from "./registry";

const EmptySchema = z.object({}).strict();
const ConnectionIdSchema = z.string().trim().min(1).max(200);
const AuthProfileSaveSchema = AppsAuthProfileSchema.extend({
  clientSecret: z.string().min(1).max(8_192),
}).strict();

function mapAppsError(error: unknown): never {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
    throw domainError(
      "INVALID_CONFIGURATION",
      error instanceof Error ? error.message : "Apps operation failed",
      false,
      { appsCode: error.code },
    );
  }
  throw error;
}

function guarded<T>(operation: () => Promise<T> | T): Promise<T> {
  return Promise.resolve().then(operation).catch(mapAppsError);
}

export function registerAppsRoutes<T extends RpcRouter>(
  router: T,
  connections: AppsConnectionStore,
  registry: AppsOperationRegistry,
): T {
  return router
    .register("apps.connections.list", EmptySchema, () => guarded(() => connections.list()))
    .register("apps.auth-profiles.list", EmptySchema, () =>
      guarded(() => connections.listAuthProfiles()),
    )
    .register("apps.defaults.get", EmptySchema, () =>
      guarded(async () => ({
        driveStorageConnectionId: await connections.getDefaultDriveConnectionId(),
      })),
    )
    .register("apps.defaults.set", z.object({ id: ConnectionIdSchema }).strict(), ({ id }) =>
      guarded(() => connections.setDefaultDriveConnectionId(id)),
    )
    .register("apps.migrate-legacy", EmptySchema, () => guarded(() => connections.migrateLegacy()))
    .register("apps.authorization.status", EmptySchema, () =>
      guarded(() => connections.serverBrokerAvailable()),
    )
    .register("apps.auth-profile.save", AuthProfileSaveSchema, (input) =>
      guarded(() => connections.saveAuthProfile(input)),
    )
    .register(
      "apps.authorization.start",
      z
        .object({
          connectionId: ConnectionIdSchema.optional(),
          authProfileId: z.string().trim().min(1).max(200),
          mode: AppsAuthorizationModeSchema,
        })
        .strict(),
      (input) =>
        guarded(() =>
          connections.startAuthorization({
            authProfileId: input.authProfileId,
            mode: input.mode,
            ...(input.connectionId === undefined ? {} : { connectionId: input.connectionId }),
          }),
        ),
    )
    .register(
      "apps.authorization.connect",
      z
        .object({
          connectionId: ConnectionIdSchema.optional(),
          authProfileId: z.string().trim().min(1).max(200).optional(),
          mode: AppsAuthorizationModeSchema,
        })
        .strict(),
      (input) =>
        guarded(() =>
          connections.connect({
            ...(input.authProfileId === undefined ? {} : { authProfileId: input.authProfileId }),
            mode: input.mode,
            ...(input.connectionId === undefined ? {} : { connectionId: input.connectionId }),
          }),
        ),
    )
    .register("apps.authorization.cancel", EmptySchema, () =>
      guarded(async () => ({ cancelled: await connections.cancelAuthorization() })),
    )
    .register(
      "apps.authorization.finish",
      z
        .object({ attemptId: z.string().trim().min(1).max(300), callbackUrl: z.string().url() })
        .strict(),
      ({ attemptId, callbackUrl }) =>
        guarded(() => connections.finishAuthorization(attemptId, callbackUrl)),
    )
    .register(
      "apps.connection.disconnect",
      z.object({ id: ConnectionIdSchema }).strict(),
      async ({ id }) => {
        await guarded(async () => {
          await connections.disconnect(id);
        });
        return { disconnected: true };
      },
    )
    .register(
      "apps.discover",
      AppsDiscoverInputSchema.extend({
        allowedConnectionIds: z.array(ConnectionIdSchema).max(20).default([]),
      }).strict(),
      async ({ appId, allowedConnectionIds }) =>
        guarded(async () =>
          AppsDiscoverResultSchema.parse(
            await registry.discover(
              { ...(appId === undefined ? {} : { appId }) },
              allowedConnectionIds,
            ),
          ),
        ),
    )
    .register("apps.operations.list", EmptySchema, () => guarded(() => registry.listOperations()))
    .register(
      "apps.operation.execute",
      z
        .object({
          operation: z.string().trim().min(1).max(200),
          connectionId: ConnectionIdSchema,
          args: z.unknown(),
        })
        .strict(),
      ({ operation, connectionId, args }) =>
        guarded(() => registry.execute(operation, connectionId, args)),
    )
    .register(
      "apps.operation.reconcile",
      z.object({ id: z.string().trim().min(1).max(200) }).strict(),
      ({ id }) => guarded(() => registry.reconcile(id)),
    );
}
