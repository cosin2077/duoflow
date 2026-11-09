import { domainError } from "@web-assist/contracts";
import { z } from "zod";

const McpContentSchema = z.object({ type: z.string(), text: z.string().optional() }).passthrough();

const McpResponseSchema = z
  .object({
    error: z
      .object({ code: z.union([z.string(), z.number()]).optional(), message: z.string().min(1) })
      .passthrough()
      .optional(),
    result: z
      .object({
        content: z.array(McpContentSchema).optional(),
        structuredContent: z.unknown().optional(),
        isError: z.boolean().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export interface HttpMcpConnectorOptions {
  endpoint: string;
  headers?: Readonly<Record<string, string>>;
  fetch?: typeof fetch;
}

function isSecureEndpoint(url: URL): boolean {
  return (
    url.protocol === "https:" ||
    (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
  );
}

function secretValues(headers: Readonly<Record<string, string>>): string[] {
  return Object.values(headers).flatMap((value) => {
    const bearer = /^Bearer\s+(.+)$/i.exec(value)?.[1];
    return bearer ? [value, bearer] : [value];
  });
}

function redact(value: string, secrets: readonly string[]): string {
  return secrets.reduce(
    (current, secret) => (secret ? current.replaceAll(secret, "[redacted]") : current),
    value,
  );
}

export class HttpMcpConnector {
  private readonly endpoint: string;
  private readonly headers: Record<string, string>;
  private readonly fetchImplementation: typeof fetch;
  private readonly secrets: string[];

  constructor(options: HttpMcpConnectorOptions) {
    const endpoint = new URL(options.endpoint);
    if (!isSecureEndpoint(endpoint)) {
      throw new Error("MCP endpoints carrying credentials must use HTTPS or a local address");
    }
    this.endpoint = endpoint.toString();
    this.headers = Object.fromEntries(
      Object.entries(options.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
    );
    this.fetchImplementation = options.fetch ?? ((input, init) => fetch(input, init));
    this.secrets = secretValues(this.headers);
  }

  async call(tool: string, argumentsValue: unknown, signal: AbortSignal): Promise<string> {
    let response: Response;
    try {
      response = await this.fetchImplementation(this.endpoint, {
        method: "POST",
        signal,
        headers: { ...this.headers, "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: crypto.randomUUID(),
          method: "tools/call",
          params: { name: tool, arguments: argumentsValue },
        }),
      });
    } catch (cause) {
      if (signal.aborted || (cause instanceof DOMException && cause.name === "AbortError")) {
        throw domainError("ABORTED", "Search request was aborted");
      }
      throw domainError("PROVIDER_ERROR", "Search provider could not be reached", true, {
        networkError: true,
      });
    }

    if (!response.ok) {
      const message = redact((await response.text()).slice(0, 2048), this.secrets);
      if (response.status === 429) {
        throw domainError("QUOTA_EXCEEDED", `Search quota exceeded: ${message}`, true, {
          httpStatus: response.status,
        });
      }
      throw domainError(
        "PROVIDER_ERROR",
        `Search provider returned HTTP ${response.status}: ${message}`,
        response.status >= 500,
        { httpStatus: response.status },
      );
    }

    let raw: unknown;
    try {
      raw = await response.json();
    } catch {
      throw domainError("PROVIDER_ERROR", "Search provider returned invalid JSON");
    }
    const parsed = McpResponseSchema.safeParse(raw);
    if (!parsed.success) {
      throw domainError("PROVIDER_ERROR", "Search provider returned an invalid MCP response");
    }
    if (parsed.data.error) {
      throw domainError(
        "PROVIDER_ERROR",
        redact(parsed.data.error.message, this.secrets).slice(0, 2048),
      );
    }
    const result = parsed.data.result;
    if (!result) throw domainError("PROVIDER_ERROR", "Search provider returned no MCP result");
    const text = result.content?.find((item) => item.type === "text")?.text;
    if (result.isError) {
      throw domainError(
        "PROVIDER_ERROR",
        redact(text ?? "Search MCP tool returned an error", this.secrets).slice(0, 2048),
      );
    }
    if (text !== undefined) return text;
    if (result.structuredContent !== undefined) return JSON.stringify(result.structuredContent);
    throw domainError("PROVIDER_ERROR", "Search MCP result contains no supported content");
  }
}
