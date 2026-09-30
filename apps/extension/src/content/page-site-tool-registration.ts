import { z } from "zod";
import { PAGE_TOOL_CHANNEL } from "./page-tool-api";

const RegistrationRequestSchema = z
  .object({
    channel: z.literal(PAGE_TOOL_CHANNEL),
    direction: z.literal("registration"),
    id: z.string().uuid(),
    capabilityHash: z.string().min(1).max(128),
    registration: z.record(z.string(), z.unknown()),
  })
  .strict();

const RegistrationResultSchema = z
  .object({
    approved: z.boolean(),
    capabilityHash: z.string().min(1).max(128),
    toolDigests: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/u)),
    persistedNames: z.array(z.string()),
    delegatedNames: z.array(z.string()),
  })
  .strict();

interface PageSiteToolRegistrationBridgeOptions {
  target: Window;
  documentId: string;
  authorize(name: string, digest: string): void;
  call(method: string, params: Record<string, unknown>): Promise<unknown>;
}

export class PageSiteToolRegistrationBridge {
  private readonly pending = new Set<string>();
  private disposed = false;
  private readonly onMessage: (event: MessageEvent<unknown>) => void;

  constructor(private readonly options: PageSiteToolRegistrationBridgeOptions) {
    this.onMessage = (event) => this.receive(event);
    options.target.addEventListener("message", this.onMessage);
  }

  dispose(): void {
    this.disposed = true;
    this.options.target.removeEventListener("message", this.onMessage);
    this.pending.clear();
  }

  private receive(event: MessageEvent<unknown>): void {
    if (
      this.disposed ||
      event.source !== this.options.target ||
      event.origin !== this.options.target.location.origin
    ) {
      return;
    }
    const parsed = RegistrationRequestSchema.safeParse(event.data);
    if (!parsed.success || this.pending.has(parsed.data.id) || this.pending.size >= 10) return;
    this.pending.add(parsed.data.id);
    void this.options
      .call("page.site-tools.register", {
        documentId: this.options.documentId,
        registration: parsed.data.registration,
      })
      .then((value) => RegistrationResultSchema.parse(value))
      .then((result) => {
        if (this.disposed || this.pending.has(parsed.data.id) === false) return;
        if (result.approved && result.capabilityHash === parsed.data.capabilityHash) {
          for (const [name, digest] of Object.entries(result.toolDigests)) {
            this.options.authorize(name, digest);
          }
        }
        this.options.target.postMessage(
          {
            channel: PAGE_TOOL_CHANNEL,
            direction: "registration-response",
            id: parsed.data.id,
            ...result,
          },
          this.options.target.location.origin,
        );
      })
      .catch((error: unknown) => {
        if (this.disposed || this.pending.has(parsed.data.id) === false) return;
        this.options.target.postMessage(
          {
            channel: PAGE_TOOL_CHANNEL,
            direction: "registration-response",
            id: parsed.data.id,
            approved: false,
            capabilityHash: parsed.data.capabilityHash,
            toolDigests: {},
            persistedNames: [],
            delegatedNames: [],
            error: error instanceof Error ? error.message : "页面工具注册审批失败",
          },
          this.options.target.location.origin,
        );
      })
      .finally(() => this.pending.delete(parsed.data.id));
  }
}
