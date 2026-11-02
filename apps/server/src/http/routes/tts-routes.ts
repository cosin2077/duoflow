import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { TtsAudioResponseSchema, TtsBodySchema, TtsErrorResponseSchema } from "../contracts.js";
import type { RouteContext } from "../route-context.js";

const BODY_LIMIT = 4 * 1024 * 1024;
// 上游错误原文可能带 ws/上游细节，归一化成固定文案；细节只进服务端日志。
const SYNTHESIS_FAILED = "语音合成失败，请稍后重试或检查文本内容";

export async function registerTtsRoutes(
  app: FastifyInstance,
  context: RouteContext,
): Promise<void> {
  const api = app.withTypeProvider<ZodTypeProvider>();
  api.post(
    `${context.apiMount}/tts/edge`,
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        body: TtsBodySchema,
        response: {
          200: {
            description: "MP3 audio or a synthesis error",
            content: {
              "audio/mpeg": { schema: TtsAudioResponseSchema },
              "application/json": { schema: TtsErrorResponseSchema },
            },
          },
        },
      },
    },
    async (request, reply) => {
      try {
        const audio = await context.tts.synthesize(request.body.text, request.body.voice);
        if (!audio.length)
          return TtsErrorResponseSchema.parse({
            ok: false,
            error: "未收到音频（文本可能为空或语音不受支持）",
          });
        return reply.type("audio/mpeg").header("content-length", audio.length).send(audio);
      } catch (error) {
        request.log.warn({ err: error, requestId: request.id }, "tts synthesis failed");
        return TtsErrorResponseSchema.parse({ ok: false, error: SYNTHESIS_FAILED });
      }
    },
  );
}
