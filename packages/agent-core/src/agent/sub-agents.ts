import {
  type AgentRun,
  AgentRunSchema,
  type ApprovalGrant,
  createId,
  RunIdSchema,
} from "@web-assist/contracts";
import { z } from "zod";

export const ChildCapabilitySchema = z.enum([
  "page.read",
  "browser.read",
  "network.search",
  "memory.read",
]);
export type ChildCapability = z.infer<typeof ChildCapabilitySchema>;

export const ChildRunRequestSchema = z
  .object({
    task: z.string().trim().min(1),
    capabilities: z.array(ChildCapabilitySchema).min(1).optional(),
  })
  .strict();
export type ChildRunRequest = z.infer<typeof ChildRunRequestSchema>;

export const FindingDraftSchema = z
  .object({
    kind: z.enum(["summary", "fact", "source", "warning"]),
    title: z.string().trim().min(1),
    content: z.string().trim().min(1),
    sourceUrls: z.array(z.url()).default([]),
  })
  .strict();
export type FindingDraft = z.infer<typeof FindingDraftSchema>;

export const SubRunFindingSchema = FindingDraftSchema.extend({
  id: z.string().uuid(),
  parentRunId: RunIdSchema,
  childRunId: RunIdSchema,
  createdAt: z.number().int().nonnegative(),
}).strict();
export type SubRunFinding = z.infer<typeof SubRunFindingSchema>;

export interface ParentRunContext {
  run: AgentRun;
  grants: readonly ApprovalGrant[];
}

export interface ChildRunContext {
  parentRunId: AgentRun["id"];
  run: AgentRun;
  task: string;
  capabilities: ChildCapability[];
  grants: [];
}

export function createChildRun(
  parent: ParentRunContext,
  requestInput: ChildRunRequest,
  now: () => number = Date.now,
): ChildRunContext {
  const parsed = ChildRunRequestSchema.safeParse(requestInput);
  if (!parsed.success) {
    const requested = (requestInput as { capabilities?: unknown }).capabilities;
    if (Array.isArray(requested)) throw new Error("Child runs are read-only");
    throw parsed.error;
  }
  const request = parsed.data;
  const createdAt = now();
  const run = AgentRunSchema.parse({
    id: createId("run"),
    sessionId: parent.run.sessionId,
    conversationId: createId("conversation"),
    mode: "read_only",
    status: "created",
    ...(parent.run.target ? { target: parent.run.target } : {}),
    ...(parent.run.providerProfileId ? { providerProfileId: parent.run.providerProfileId } : {}),
    revision: 0,
    eventSequence: 0,
    createdAt,
    updatedAt: createdAt,
  });
  return {
    parentRunId: parent.run.id,
    run,
    task: request.task,
    capabilities: request.capabilities ?? ["page.read"],
    grants: [],
  };
}

export interface SubRunSchedulerOptions {
  execute(child: ChildRunContext, signal: AbortSignal): Promise<readonly FindingDraft[]>;
  commitFinding(finding: SubRunFinding): Promise<void>;
  concurrency?: number;
  now?: () => number;
}

export class SubRunScheduler {
  private readonly concurrency: number;
  private readonly now: () => number;

  constructor(private readonly options: SubRunSchedulerOptions) {
    this.concurrency = options.concurrency ?? 3;
    if (!Number.isSafeInteger(this.concurrency) || this.concurrency < 1 || this.concurrency > 8) {
      throw new Error("Child concurrency must be an integer between 1 and 8");
    }
    this.now = options.now ?? Date.now;
  }

  async run(
    parent: ParentRunContext,
    requests: readonly ChildRunRequest[],
    signal: AbortSignal = new AbortController().signal,
  ): Promise<SubRunFinding[][]> {
    const output: SubRunFinding[][] = Array.from({ length: requests.length }, () => []);
    // One failure must stop the siblings instead of letting them keep committing
    // findings for a caller that has already seen the rejection.
    const controller = new AbortController();
    const abortSiblings = (reason: unknown) => controller.abort(reason);
    const forwardAbort = () => abortSiblings(signal.reason);
    if (signal.aborted) abortSiblings(signal.reason);
    else signal.addEventListener("abort", forwardAbort, { once: true });
    const childSignal = controller.signal;
    let nextIndex = 0;
    const worker = async () => {
      while (nextIndex < requests.length) {
        childSignal.throwIfAborted();
        const index = nextIndex;
        nextIndex += 1;
        const request = requests[index];
        if (!request) return;
        const child = createChildRun(parent, request, this.now);
        const drafts = await this.options.execute(child, childSignal);
        const findings: SubRunFinding[] = [];
        for (const draftInput of drafts) {
          // A sibling already failed: do not grow side effects past the failure.
          childSignal.throwIfAborted();
          const draft = FindingDraftSchema.parse(draftInput);
          const finding = SubRunFindingSchema.parse({
            ...draft,
            id: crypto.randomUUID(),
            parentRunId: parent.run.id,
            childRunId: child.run.id,
            createdAt: this.now(),
          });
          await this.options.commitFinding(finding);
          findings.push(finding);
        }
        output[index] = findings;
      }
    };
    const workers = Array.from({ length: Math.min(this.concurrency, requests.length) }, () =>
      worker(),
    );
    try {
      await Promise.all(workers);
    } catch (error) {
      abortSiblings(error);
      // Let every sibling observe the abort before the rejection reaches the caller,
      // so no commit can still land after this method has returned.
      await Promise.allSettled(workers);
      throw error;
    } finally {
      signal.removeEventListener("abort", forwardAbort);
    }
    return output;
  }
}
