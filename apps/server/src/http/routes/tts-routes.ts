import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { errorMessage } from "../../shared/errors.js";
import { TtsAudioResponseSchema, TtsBodySchema, TtsErrorResponseSchema } from "../contracts.js";
import type { RouteContext } from "../route-context.js";

const BODY_LIMIT = 4 * 1024 * 1024;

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
        const audio = await context.tts.synthesize(
          request.body.text,
          request.body.voice?.trim() || undefined,
        );
        if (!audio.length)
          return TtsErrorResponseSchema.parse({
            ok: false,
            error: "未收到音频（文本可能为空或语音不受支持）",
          });
        return reply.type("audio/mpeg").header("content-length", audio.length).send(audio);
      } catch (error) {
        return TtsErrorResponseSchema.parse({ ok: false, error: errorMessage(error) });
      }
    },
  );
}
