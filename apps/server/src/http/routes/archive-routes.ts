import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { AppError } from "../../shared/errors.js";
import { ArchiveRepository } from "../../storage/archive-repository.js";
import {
  ArchiveChunkCheckBodySchema,
  ArchiveChunkCheckResponseSchema,
  ArchiveChunkGetResponseSchema,
  ArchiveChunkParamsSchema,
  ArchiveChunkPutBodySchema,
  ArchiveChunkPutResponseSchema,
  ArchiveSnapshotDeleteResponseSchema,
  ArchiveSnapshotGetResponseSchema,
  ArchiveSnapshotListQuerySchema,
  ArchiveSnapshotListResponseSchema,
  ArchiveSnapshotParamsSchema,
  ArchiveSnapshotPutBodySchema,
  ArchiveSnapshotPutResponseSchema,
} from "../archive-contracts.js";
import {
  MAX_ARCHIVE_CHUNK_BODY_BYTES,
  MAX_ARCHIVE_MANIFEST_BODY_BYTES,
} from "../content-contracts.js";
import type { RouteContext } from "../route-context.js";

const ARCHIVE_MAINTENANCE_INTERVAL_MS = 15 * 60 * 1000;

export async function registerArchiveRoutes(
  app: FastifyInstance,
  context: RouteContext,
): Promise<void> {
  const repositories = new Map<string, ArchiveRepository>();
  const repositoryFor = (request: FastifyRequest): ArchiveRepository => {
    const tenant = context.getTenant(request);
    const existing = repositories.get(tenant.paths.base);
    if (existing) return existing;
    const repository = new ArchiveRepository(tenant.paths, tenant.storagePolicy, {
      maxTenantBytes: context.config.archiveMaxTenantBytes,
      retentionCount: context.config.archiveRetentionSnapshots,
      retentionBytes: context.config.archiveRetentionBytes,
    });
    repositories.set(tenant.paths.base, repository);
    return repository;
  };
  const maintenanceTimer = setInterval(() => {
    for (const repository of repositories.values()) {
      void repository.maintain().catch((error: unknown) => {
        app.log.warn({ err: error }, "Archive periodic maintenance failed");
      });
    }
  }, ARCHIVE_MAINTENANCE_INTERVAL_MS);
  maintenanceTimer.unref();
  app.addHook("onClose", () => {
    clearInterval(maintenanceTimer);
    repositories.clear();
  });
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { apiMount } = context;
  api.post(
    `${apiMount}/backups/chunks/check`,
    {
      bodyLimit: MAX_ARCHIVE_CHUNK_BODY_BYTES,
      schema: {
        body: ArchiveChunkCheckBodySchema,
        response: { 200: ArchiveChunkCheckResponseSchema },
      },
    },
    async (request) =>
      ArchiveChunkCheckResponseSchema.parse({
        ok: true,
        missing: await repositoryFor(request).hasChunks(request.body.hashes),
      }),
  );
  api.post(
    `${apiMount}/backups/chunks/:hash`,
    {
      bodyLimit: MAX_ARCHIVE_CHUNK_BODY_BYTES,
      schema: {
        params: ArchiveChunkParamsSchema,
        body: ArchiveChunkPutBodySchema,
        response: { 200: ArchiveChunkPutResponseSchema },
      },
    },
    async (request) =>
      ArchiveChunkPutResponseSchema.parse({
        ok: true,
        ...(await repositoryFor(request).putChunk(request.params.hash, request.body.data)),
      }),
  );
  api.get(
    `${apiMount}/backups/chunks/:hash`,
    {
      schema: {
        params: ArchiveChunkParamsSchema,
        response: { 200: ArchiveChunkGetResponseSchema },
      },
    },
    async (request) => {
      const chunk = await repositoryFor(request).getChunk(request.params.hash);
      if (!chunk) throw new AppError(404, "ARCHIVE_CHUNK_MISSING", "归档块不存在");
      return ArchiveChunkGetResponseSchema.parse({ ok: true, data: chunk.data });
    },
  );
  api.post(
    `${apiMount}/backups/snapshots`,
    {
      bodyLimit: MAX_ARCHIVE_MANIFEST_BODY_BYTES,
      schema: {
        body: ArchiveSnapshotPutBodySchema,
        response: { 200: ArchiveSnapshotPutResponseSchema },
      },
    },
    async (request) =>
      ArchiveSnapshotPutResponseSchema.parse({
        ok: true,
        ...(await repositoryFor(request).putSnapshot(request.body.manifest)),
      }),
  );
  api.get(
    `${apiMount}/backups/snapshots`,
    {
      schema: {
        querystring: ArchiveSnapshotListQuerySchema,
        response: { 200: ArchiveSnapshotListResponseSchema },
      },
    },
    async (request) =>
      ArchiveSnapshotListResponseSchema.parse({
        ok: true,
        ...(await repositoryFor(request).listSnapshots(request.query)),
      }),
  );
  api.get(
    `${apiMount}/backups/snapshots/:id`,
    {
      schema: {
        params: ArchiveSnapshotParamsSchema,
        response: { 200: ArchiveSnapshotGetResponseSchema },
      },
    },
    async (request) => {
      const manifest = await repositoryFor(request).getSnapshot(request.params.id);
      if (!manifest) throw new AppError(404, "ARCHIVE_SNAPSHOT_MISSING", "归档快照不存在");
      return ArchiveSnapshotGetResponseSchema.parse({ ok: true, manifest });
    },
  );
  api.delete(
    `${apiMount}/backups/snapshots/:id`,
    {
      schema: {
        params: ArchiveSnapshotParamsSchema,
        response: { 200: ArchiveSnapshotDeleteResponseSchema },
      },
    },
    async (request) =>
      ArchiveSnapshotDeleteResponseSchema.parse({
        ok: true,
        ...(await repositoryFor(request).deleteSnapshot(request.params.id)),
      }),
  );
}
