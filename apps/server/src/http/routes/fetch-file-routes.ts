import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { AppError } from "../../shared/errors.js";
import {
  FetchBatchBodySchema,
  FetchBatchResponseSchema,
  FetchBodySchema,
  FetchResultSchema,
  FileReadBodySchema,
  FileReadResponseSchema,
  FileWriteBodySchema,
  FileWriteResponseSchema,
} from "../contracts.js";
import type { RouteContext } from "../route-context.js";

export async function registerFetchFileRoutes(
  app: FastifyInstance,
  context: RouteContext,
): Promise<void> {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const { apiMount } = context;
  api.post(
    `${apiMount}/fetch`,
    {
      schema: {
        body: FetchBodySchema,
        response: { 200: FetchResultSchema, 400: FetchResultSchema },
      },
    },
    async (request, reply) => {
      const result = await context.fetchGateway.fetchOne(request.body.url, request.body.max_bytes);
      return reply.code(result.ok ? 200 : 400).send(result);
    },
  );
  api.post(
    `${apiMount}/fetch-batch`,
    { schema: { body: FetchBatchBodySchema, response: { 200: FetchBatchResponseSchema } } },
    async (request) => context.fetchGateway.fetchBatch(request.body.urls, request.body.max_bytes),
  );
  api.post(
    `${apiMount}/fs/read`,
    { schema: { body: FileReadBodySchema, response: { 200: FileReadResponseSchema } } },
    async (request) => {
      try {
        return FileReadResponseSchema.parse(
          await context.getTenant(request).files.read(request.body.path, {
            ...(request.body.offset === undefined ? {} : { offset: request.body.offset }),
            ...(request.body.length === undefined ? {} : { length: request.body.length }),
          }),
        );
      } catch (error) {
        if (error instanceof AppError) throw error;
        request.log.warn({ err: error, requestId: request.id }, "file read failed");
        throw new AppError(400, "FILE_READ_FAILED", "文件不存在或不可读取");
      }
    },
  );
  api.post(
    `${apiMount}/fs/write`,
    { schema: { body: FileWriteBodySchema, response: { 200: FileWriteResponseSchema } } },
    async (request) => {
      try {
        return FileWriteResponseSchema.parse(
          await context.getTenant(request).files.write(request.body.path, request.body.content),
        );
      } catch (error) {
        if (error instanceof AppError) throw error;
        request.log.warn({ err: error, requestId: request.id }, "file write failed");
        throw new AppError(400, "FILE_WRITE_FAILED", "文件无法写入");
      }
    },
  );
}
