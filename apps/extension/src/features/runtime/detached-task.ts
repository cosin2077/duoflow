import { type AgentRun, domainError, RunIdSchema } from "@duoflow/contracts";
import { z } from "zod";
import type { ActiveBackgroundTabTask } from "../agent/source";
import { backgroundState } from "./background-run";

export const detachInput = z
  .object({
    runId: RunIdSchema,
    environment: z.enum(["tab", "window"]),
    tabId: z.number().int().nonnegative().optional(),
    documentId: z.string().optional(),
  })
  .strict();
const prefix = "detached:";
export const detachedKey = (id: string) => prefix + id;
type Id = AgentRun["id"];
type Entry = z.infer<typeof detachInput>;
type Dependencies = {
  getRun(id: Id): Promise<AgentRun | undefined>;
  isLive(id: Id): Promise<boolean>;
  document(tabId: number, frameId: number): string | undefined;
  moveToWindow(tabId: number): Promise<void>;
  stop(id: Id): Promise<void>;
  storage: Pick<chrome.storage.StorageArea, "get" | "set" | "remove">;
};
export function detachedTasks(deps: Dependencies) {
  const pending = new Set<Id>();
  async function current(id: Id) {
    const run = await deps.getRun(id);
    if (
      !run ||
      (run.source ?? "user") !== "user" ||
      !backgroundState(run) ||
      (await deps.isLive(id))
    )
      throw domainError(
        "INVALID_CONFIGURATION",
        "Task is no longer available for background execution",
      );
    return run;
  }
  return {
    async detach(input: Entry) {
      if (pending.has(input.runId))
        throw domainError("REVISION_CONFLICT", "Background transfer in progress");
      pending.add(input.runId);
      const key = detachedKey(input.runId);
      try {
        const previous = (await deps.storage.get(key))[key];
        const run = await current(input.runId);
        if (run.target?.tabId !== input.tabId || run.target?.documentId !== input.documentId)
          throw domainError("STALE_TARGET", "Execution target changed");
        if (input.environment === "window" && previous !== "window") {
          if (
            !run.target?.documentId ||
            deps.document(run.target.tabId, run.target.frameId) !== run.target.documentId
          )
            throw domainError("STALE_TARGET", "A live bound page is required");
          await deps.moveToWindow(run.target.tabId);
        }
        await deps.storage.set({ [key]: input.environment });
        try {
          await current(input.runId);
        } catch (error) {
          await deps.storage.remove(key);
          throw error;
        }
        return { runId: input.runId };
      } finally {
        pending.delete(input.runId);
      }
    },
    async list(): Promise<ActiveBackgroundTabTask[]> {
      const entries = await deps.storage.get(null);
      const tasks: ActiveBackgroundTabTask[] = [];
      for (const [key, mode] of Object.entries(entries)) {
        if (!key.startsWith(prefix) || (mode !== "tab" && mode !== "window")) continue;
        const parsed = RunIdSchema.safeParse(key.slice(prefix.length));
        if (!parsed.success) continue;
        const run = await deps.getRun(parsed.data);
        const state = run && backgroundState(run);
        if (!run || !state) {
          await deps.storage.remove(key);
          continue;
        }
        const url = run.target?.url ?? "";
        tasks.push({
          id: key,
          sourceRunId: run.id,
          childRunId: run.id,
          ...(run.target ? { tabId: run.target.tabId } : {}),
          host: URL.canParse(url) ? new URL(url).host : "",
          url,
          status: "active",
          phase: "monitoring",
          channel: mode,
          state,
          createdAt: run.createdAt,
        });
      }
      return tasks;
    },
    async stop(key: string) {
      if (!key.startsWith(prefix) || !(await deps.storage.get(key))[key]) return false;
      const id = RunIdSchema.parse(key.slice(prefix.length));
      await current(id);
      await deps.stop(id);
      await deps.storage.remove(key);
      return true;
    },
  };
}
