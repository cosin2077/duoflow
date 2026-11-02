import type { PageTarget } from "@web-assist/contracts";
import { z } from "zod";
import type { NativeHttpEntry } from "../page-control/native-http-observer";
import { NETWORK_ERROR_NAMES } from "./network-metadata";
import { type CaptureOwner, ObservationPacketSchema } from "./observations";
import type { TrajectoryRecorder } from "./recorder";

const number = z.number().finite();
const text = z.string().max(4000);
const network = z
  .object({
    protocol: z.enum(["fetch", "xhr", "ws", "sse", "http"]),
    url: text,
    phase: z.enum([
      "request",
      "response",
      "error",
      "open",
      "close",
      "pending",
      "messages",
      "activity",
      "redirect",
      "complete",
    ]),
    networkId: z.string().max(160).optional(),
    method: z.string().max(20).optional(),
    status: number.optional(),
    contentType: z.string().max(100).optional(),
    durationMs: number.nonnegative().optional(),
    requestBytes: number.int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    responseBytes: number.int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    error: z.enum(NETWORK_ERROR_NAMES).optional(),
    reason: z.string().max(100).optional(),
    direction: z.string().max(10).optional(),
    count: number.int().nonnegative().optional(),
    characters: number.int().nonnegative().optional(),
    incoming: number.int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    outgoing: number.int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    incomingChars: number.int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    outgoingChars: number.int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    firstAt: number.nonnegative().optional(),
    observedMidstream: z.boolean().optional(),
  })
  .strict();
const mouse = z
  .object({
    kind: z.string().max(20),
    x: number,
    y: number,
    space: z.literal("viewport"),
    scrollX: number,
    scrollY: number,
  })
  .strict();
const dom = z
  .object({
    kind: z.string().max(30),
    url: text.optional(),
    title: z.string().max(1000).optional(),
    tag: z.string().max(30).optional(),
    label: z.string().max(160).optional(),
    persisted: z.boolean().optional(),
    viewport: z.object({ width: number, height: number }).strict().optional(),
    scroll: z.object({ x: number, y: number }).strict().optional(),
    elements: z
      .array(z.object({ tag: z.string().max(30), label: z.string().max(160) }).strict())
      .max(60)
      .optional(),
    changes: z
      .array(
        z
          .object({
            action: z.string().max(20),
            tag: z.string().max(30),
            label: z.string().max(160).optional(),
          })
          .strict(),
      )
      .max(5)
      .optional(),
  })
  .strict();
export class ObservationCoordinator {
  private generation = Date.now() * 1000;
  private calls = new Map<string, string>();
  private nativeStopped = new Set<string>();
  private excluded = new Set<string>();
  private seen = new Set<string>();
  private chains = new Map<string, Promise<void>>();
  constructor(
    private recorder: TrajectoryRecorder,
    private send: (
      target: PageTarget,
      config: { documentId: string; generation: number; owners: CaptureOwner[] },
    ) => Promise<unknown>,
    private isVisible: (conversationId: string, tabId: number) => Promise<boolean>,
  ) {}
  private same(a: PageTarget | undefined, b: PageTarget) {
    return (
      a?.tabId === b.tabId &&
      a.frameId === b.frameId &&
      a.documentId === b.documentId &&
      a.chromeDocumentId === b.chromeDocumentId
    );
  }
  async sync(target: PageTarget) {
    if (!target.documentId) return;
    const key = `${target.tabId}:${target.frameId}:${target.documentId}`;
    const work = (this.chains.get(key) ?? Promise.resolve()).then(async () => {
      const contexts = this.recorder
        .activeContexts()
        .filter((ctx) => ctx.captureMode === "full" && this.same(ctx.target, target));
      let timer: ReturnType<typeof setTimeout> | undefined;
      let active = true;
      const generation = ++this.generation;
      try {
        const configuring = (async () => {
          const owners = await Promise.all(
            contexts
              .filter((ctx) => !this.excluded.has(ctx.runId))
              .map(async (ctx) => ({
                runId: ctx.runId,
                ...(this.calls.get(ctx.runId) ? { callId: this.calls.get(ctx.runId) } : {}),
                ...(this.recorder.logicalRequestId(ctx.runId)
                  ? { logicalRequestId: this.recorder.logicalRequestId(ctx.runId) }
                  : {}),
                foreground: await this.isVisible(ctx.conversationId, target.tabId),
              })),
          );
          // sync() returns early without a documentId, so the guard above is the
          // only path here: sending "" would violate CaptureConfigSchema.min(1)
          // and be rejected as INVALID_MESSAGE instead of a stale target.
          if (active && target.documentId)
            await this.send(target, { documentId: target.documentId, generation, owners });
        })();
        await Promise.race([
          configuring,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("Observer setup timeout")), 1000);
          }),
        ]);
      } catch {
        for (const ctx of contexts) this.recorder.noteGap(ctx.runId, "page_observer_unavailable");
      } finally {
        active = false;
        if (timer) clearTimeout(timer);
      }
    });
    this.chains.set(
      key,
      work.catch(() => undefined),
    );
    await work;
  }
  async start(runId: string) {
    this.nativeStopped.delete(runId);
    const target = this.recorder.contextForRun(runId)?.target;
    if (target) await this.sync(target);
  }
  async toolStart(runId: string, callId: string, target: PageTarget | undefined) {
    if (!target) return;
    this.recorder.bindTarget(runId, target);
    this.calls.set(runId, callId);
    await this.sync(target);
  }
  async toolEnd(runId: string) {
    this.calls.delete(runId);
    const target = this.recorder.contextForRun(runId)?.target;
    if (target) await this.sync(target);
  }
  async stop(runId: string) {
    this.nativeStopped.add(runId);
    const target = this.recorder.contextForRun(runId)?.target;
    this.excluded.add(runId);
    if (target) await this.sync(target);
    this.excluded.delete(runId);
    this.calls.delete(runId);
  }
  nativeHttpOwner(tabId: number, documentId: string | undefined): CaptureOwner | undefined {
    if (!documentId) return;
    const contexts = this.recorder
      .activeContexts()
      .filter(
        (ctx) =>
          ctx.captureMode === "full" &&
          !this.nativeStopped.has(ctx.runId) &&
          ctx.target?.tabId === tabId &&
          ctx.target.frameId === 0 &&
          ctx.target.chromeDocumentId === documentId,
      );
    const tools = contexts.filter((ctx) => this.calls.has(ctx.runId));
    const chosen =
      tools.length === 1
        ? tools[0]
        : tools.length === 0 && contexts.length === 1
          ? contexts[0]
          : undefined;
    if (!chosen) return;
    return {
      runId: chosen.runId,
      foreground: false,
      ...(this.calls.has(chosen.runId) ? { callId: this.calls.get(chosen.runId) } : {}),
      ...(this.recorder.logicalRequestId(chosen.runId)
        ? { logicalRequestId: this.recorder.logicalRequestId(chosen.runId) }
        : {}),
    };
  }
  noteNativeHttpGap(owner: CaptureOwner): void {
    this.recorder.noteGap(owner.runId, "native_http_pending_evicted");
  }
  recordNativeHttp(owner: CaptureOwner, entry: NativeHttpEntry): void {
    const ctx = this.recorder.contextForRun(owner.runId);
    if (
      !ctx ||
      ctx.captureMode !== "full" ||
      this.nativeStopped.has(owner.runId) ||
      !this.recorder.activeContexts().some((active) => active.runId === owner.runId) ||
      ctx.target?.tabId !== entry.tabId ||
      ctx.target.frameId !== 0 ||
      ctx.target.chromeDocumentId !== entry.documentId
    )
      return;
    this.recorder.record(ctx, "browser.network", {
      protocol: "http",
      networkId: entry.networkId,
      url: entry.url,
      method: entry.method,
      phase: entry.phase,
      observedAt: entry.timestamp,
      source: "page",
      ...(entry.status === undefined ? {} : { status: entry.status }),
      ...(entry.contentType === undefined ? {} : { contentType: entry.contentType }),
      ...(entry.requestBytes === undefined ? {} : { requestBytes: entry.requestBytes }),
      ...(entry.responseBytes === undefined ? {} : { responseBytes: entry.responseBytes }),
      ...(entry.durationMs === undefined ? {} : { durationMs: entry.durationMs }),
      ...(owner.callId ? { callId: owner.callId } : {}),
      ...(owner.logicalRequestId ? { logicalRequestId: owner.logicalRequestId } : {}),
    });
  }
  async accept(
    input: unknown,
    sender: {
      tab?: { id?: number | undefined } | undefined;
      frameId?: number | undefined;
      documentId?: string | undefined;
    },
    currentChromeDocumentId: string | undefined,
  ) {
    const packet = ObservationPacketSchema.parse(input);
    if (!sender.documentId || currentChromeDocumentId !== sender.documentId) return { accepted: 0 };
    const batchKey = `${sender.tab?.id}:${sender.frameId ?? 0}:${sender.documentId}:${packet.documentId}:${packet.batchId}`;
    const duplicate = this.seen.has(batchKey);
    let accepted = 0;
    for (const row of packet.rows) {
      const ctx = this.recorder.contextForRun(row.owner.runId),
        target = ctx?.target;
      if (
        !ctx ||
        ctx.captureMode !== "full" ||
        !target ||
        target.tabId !== sender.tab?.id ||
        target.frameId !== (sender.frameId ?? 0) ||
        target.documentId !== packet.documentId ||
        target.chromeDocumentId !== sender.documentId
      )
        continue;
      const data = (
        row.category === "network" ? network : row.category === "mouse" ? mouse : dom
      ).parse(row.data);
      if (duplicate) {
        accepted++;
        continue;
      }
      if (
        this.recorder.record(ctx, `browser.${row.category}`, {
          ...data,
          observedAt: row.observedAt,
          source: row.source,
          ...(row.owner.callId ? { callId: row.owner.callId } : {}),
          ...(row.owner.logicalRequestId ? { logicalRequestId: row.owner.logicalRequestId } : {}),
        })
      )
        accepted++;
    }
    if (accepted) this.seen.add(batchKey);
    if (this.seen.size > 2000) this.seen.delete(this.seen.values().next().value ?? "");
    return { accepted };
  }
}
