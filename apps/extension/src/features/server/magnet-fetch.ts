import { domainError, type ServerSettings } from "@web-assist/contracts";
import { z } from "zod";
import { abortableDelay } from "../../platform/async/abortable-delay";
import type { ServerClient } from "./client";
import { ServerHttpError } from "./types";

const FetchResultSchema = z.object({
  ok: z.literal(true),
  status: z.number().int(),
  content: z.string(),
  truncated: z.boolean(),
});

/** The Server validates DNS/IP at every hop; its ok flag is not the target HTTP status. */
export function createMagnetIndexFetcher(
  settings: () => Promise<ServerSettings>,
  server: Pick<ServerClient, "json">,
) {
  return async (url: string, signal: AbortSignal): Promise<string> => {
    signal.throwIfAborted();
    const connection = await settings();
    signal.throwIfAborted();
    if (!connection.url.trim())
      throw domainError(
        "INVALID_CONFIGURATION",
        "search_magnet 需要已配置的 HTTP Server 以执行逐跳 DNS/IP 校验",
      );
    let value: unknown;
    for (let attempt = 0; ; attempt += 1) {
      try {
        value = await server.json(
          connection,
          "/fetch",
          { url, max_bytes: 2 * 1024 * 1024 },
          signal,
          // The shared client defaults to 8s; allow one slow index hop while staying inside the
          // Agent's 20s total budget and the Server's 25s fetch deadline.
          { timeoutMs: 16_000 },
        );
        signal.throwIfAborted();
        break;
      } catch (error) {
        signal.throwIfAborted();
        // HTTP failures (including auth and SSRF policy denial) are conclusive. Only transport failures retry.
        if (error instanceof ServerHttpError || attempt === 2) throw error;
        await abortableDelay(1_000 * 2 ** attempt, signal);
      }
    }
    const result = FetchResultSchema.parse(value);
    if (result.status < 200 || result.status >= 300)
      throw domainError("PROVIDER_ERROR", `索引返回 HTTP ${result.status}`, true);
    if (result.truncated)
      throw domainError("PROVIDER_ERROR", "索引响应超过抓取上限，无法确认完整结果", false);
    return result.content;
  };
}
