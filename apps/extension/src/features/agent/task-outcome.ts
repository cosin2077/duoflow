import { type AgentSessionSnapshot, domainError } from "@web-assist/contracts";
import { z } from "zod";
import type { WebAssistDatabase } from "../../platform/storage/database";
import type { FileSystemService } from "./file-system";
import { verifyResearchArtifacts } from "./research-verification";
import { SkillExecutionSchema, skillExecutionPrefix } from "./skill-execution";
import { currentTaskCycleId } from "./task-usage";

const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const path = z.string().trim().min(1).max(1024);
export const TaskCriterionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("page_text"), text: z.string().trim().min(1).max(2000) }).strict(),
  z.object({ kind: z.literal("file_sha256"), path, sha256: digest }).strict(),
  z.object({ kind: z.literal("file_absent"), path }).strict(),
  z
    .object({
      kind: z.literal("system_prompt_sha256"),
      scope: z.enum(["global", "site"]),
      sha256: digest,
    })
    .strict(),
  z.object({ kind: z.literal("research_delivery") }).strict(),
]);
export const TaskCriteriaSchema = z.array(TaskCriterionSchema).max(10);
export type TaskCriterion = z.infer<typeof TaskCriterionSchema>;
const CheckSchema = z
  .object({
    criterion: TaskCriterionSchema,
    status: z.enum(["pass", "fail", "unknown"]),
    source: z.enum(["page", "file-system", "settings", "research-artifacts"]),
    observedAt: z.number().finite().nonnegative(),
    reason: z.string().max(240),
    evidence: z
      .record(z.string(), z.union([z.string().max(4000), z.number().finite(), z.boolean()]))
      .default({}),
  })
  .strict();
export const TaskOutcomeSchema = z
  .object({
    runId: z.string(),
    conversationId: z.string(),
    taskCycleId: z.string(),
    origin: z.string(),
    configurationId: z.string().uuid(),
    declaredBy: z.literal("trusted-ui"),
    evaluationId: z.string().uuid().nullable().default(null),
    scope: z.literal("declared-conditions"),
    status: z.enum(["pass", "fail", "unknown"]),
    runtimeStatus: z.string(),
    criteria: TaskCriteriaSchema,
    checks: z.array(CheckSchema).max(10),
    skillExecutions: z.array(SkillExecutionSchema).max(50).default([]),
    reason: z.string().max(240),
    updatedAt: z.number().finite().nonnegative(),
  })
  .strict();
export type TaskOutcome = z.infer<typeof TaskOutcomeSchema>;
export type TaskOutcomeStatus = TaskOutcome["status"] | "not_evaluated";

/** Outcomes are observations at a point in time, scoped to explicit conditions. */
export function latestTaskOutcomes(outcomes: readonly TaskOutcome[]): TaskOutcome[] {
  const latest = new Map<string, TaskOutcome>();
  for (const outcome of outcomes) {
    const key = taskOutcomeKey(outcome.conversationId, outcome.taskCycleId);
    if ((latest.get(key)?.updatedAt ?? -1) <= outcome.updatedAt) latest.set(key, outcome);
  }
  return [...latest.values()];
}
export function summarizeTaskOutcomes(
  outcomes: readonly TaskOutcome[],
  taskCycleIds: readonly string[] = [],
): TaskOutcomeStatus {
  const latest = latestTaskOutcomes(outcomes);
  return !latest.length
    ? "not_evaluated"
    : latest.some((item) => item.status === "fail")
      ? "fail"
      : latest.every((item) => item.status === "pass") &&
          taskCycleIds.every((id) => latest.some((item) => item.taskCycleId === id))
        ? "pass"
        : "unknown";
}
const PREFIX = "task-outcome:";

function binding(snapshot: AgentSessionSnapshot) {
  const taskCycleId = currentTaskCycleId(snapshot.messages);
  if (!taskCycleId) throw domainError("NOT_FOUND", "当前会话尚无可核验的任务");
  const origin = new URL(snapshot.run.target?.url ?? "about:blank").origin;
  return { runId: snapshot.run.id, conversationId: snapshot.conversation.id, taskCycleId, origin };
}
export function taskOutcomeKey(conversationId: string, taskCycleId: string) {
  return `${PREFIX}${conversationId}:${taskCycleId}`;
}
export function taskOutcomeConversationPrefix(conversationId: string) {
  return `${PREFIX}${conversationId}:`;
}
function errorCode(error: unknown): string | undefined {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}
async function sha256(value: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Explicit postconditions, read from independent sources; model prose is never evidence. */
export class TaskOutcomeService {
  constructor(
    private options: {
      database: WebAssistDatabase;
      files: FileSystemService;
      readPage(
        snapshot: AgentSessionSnapshot,
        signal: AbortSignal,
      ): Promise<{ text: string; complete: boolean; documentId?: string }>;
      readPrompt(scope: "global" | "site", url: string): Promise<string>;
      now?: () => number;
    },
  ) {}
  private now() {
    return this.options.now?.() ?? Date.now();
  }
  private async evidence<T>(read: () => Promise<T>, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    let rejectAbort: () => void = () => {};
    const interrupted = new Promise<never>((_, reject) => {
      rejectAbort = () => reject(new DOMException("核验已超时", "AbortError"));
      signal.addEventListener("abort", rejectAbort, { once: true });
    });
    try {
      const result = await Promise.race([read(), interrupted]);
      signal.throwIfAborted();
      return result;
    } finally {
      signal.removeEventListener("abort", rejectAbort);
    }
  }
  async get(snapshot: AgentSessionSnapshot): Promise<TaskOutcome | undefined> {
    const context = binding(snapshot);
    const saved = await this.options.database.globalState.get(
      taskOutcomeKey(context.conversationId, context.taskCycleId),
    );
    const parsed = TaskOutcomeSchema.safeParse(saved?.value);
    if (
      !parsed.success ||
      parsed.data.conversationId !== context.conversationId ||
      parsed.data.taskCycleId !== context.taskCycleId
    )
      return undefined;
    if (parsed.data.origin !== context.origin)
      throw domainError("STALE_TARGET", "验收条件所属站点已变化，请显式重新设置");
    return parsed.data;
  }
  async configure(snapshot: AgentSessionSnapshot, raw: unknown): Promise<TaskOutcome> {
    const context = binding(snapshot),
      criteria = TaskCriteriaSchema.parse(raw);
    return this.options.database.transaction("rw", this.options.database.globalState, async () => {
      const key = taskOutcomeKey(context.conversationId, context.taskCycleId);
      const previous = TaskOutcomeSchema.safeParse(
        (await this.options.database.globalState.get(key))?.value,
      );
      const result = TaskOutcomeSchema.parse({
        ...context,
        configurationId: crypto.randomUUID(),
        declaredBy: "trusted-ui",
        scope: "declared-conditions",
        status: "unknown",
        runtimeStatus: snapshot.run.status,
        criteria,
        checks: [],
        reason: criteria.length ? "尚未独立核验" : "未指定验收条件",
        updatedAt: Math.max(this.now(), previous.success ? previous.data.updatedAt + 1 : 0),
      });
      await this.options.database.globalState.put({
        key: taskOutcomeKey(context.conversationId, context.taskCycleId),
        value: result,
        updatedAt: result.updatedAt,
      });
      return result;
    });
  }
  async evaluate(snapshot: AgentSessionSnapshot): Promise<TaskOutcome> {
    const context = binding(snapshot),
      signal = AbortSignal.timeout(20_000);
    const key = taskOutcomeKey(context.conversationId, context.taskCycleId);
    // Persist a generation before reading evidence. Separate service instances and
    // restarted Workers must agree which evaluation is allowed to commit.
    const saved = await this.options.database.transaction(
      "rw",
      this.options.database.globalState,
      async () => {
        const row = await this.options.database.globalState.get(key);
        const parsed = TaskOutcomeSchema.safeParse(row?.value);
        if (parsed.success && parsed.data.origin !== context.origin)
          throw domainError("STALE_TARGET", "验收条件所属站点已变化，请显式重新设置");
        const previous = parsed.success ? parsed.data : await this.configure(snapshot, []);
        const started = TaskOutcomeSchema.parse({
          ...previous,
          ...context,
          evaluationId: crypto.randomUUID(),
          status: "unknown",
          checks: [],
          reason: "正在独立核验",
          updatedAt: Math.max(this.now(), previous.updatedAt + 1),
        });
        await this.options.database.globalState.put({
          key,
          value: started,
          updatedAt: started.updatedAt,
        });
        return started;
      },
    );
    const checks: Array<z.infer<typeof CheckSchema>> = [];
    const workspaceId = `origin:${context.origin}:conversation:${context.conversationId}`;
    for (const criterion of saved.criteria) {
      const source =
        criterion.kind === "page_text"
          ? "page"
          : criterion.kind === "system_prompt_sha256"
            ? "settings"
            : criterion.kind === "research_delivery"
              ? "research-artifacts"
              : "file-system";
      const base = { criterion, source } as const;
      const add = (check: Omit<z.infer<typeof CheckSchema>, "observedAt">) =>
        checks.push({ ...check, observedAt: this.now() });
      try {
        signal.throwIfAborted();
        if (criterion.kind === "page_text") {
          const page = await this.evidence(() => this.options.readPage(snapshot, signal), signal);
          const found = page.text.includes(criterion.text);
          add({
            ...base,
            status: found ? "pass" : page.complete ? "fail" : "unknown",
            reason: found
              ? "独立页面读取包含指定文字"
              : page.complete
                ? "页面未包含指定文字"
                : "页面读取不完整",
            evidence: {
              found,
              complete: page.complete,
              ...(page.documentId ? { documentId: page.documentId } : {}),
            },
          });
        } else if (criterion.kind === "file_sha256") {
          const file = await this.evidence(
            () =>
              this.options.files.readOriginal(
                { path: criterion.path },
                { workspaceId, ownerConvId: context.conversationId, signal },
              ),
            signal,
          );
          const stat = (await this.evidence(
            () =>
              this.options.files.execute(
                { action: "stat", path: criterion.path },
                { workspaceId, signal },
              ),
            signal,
          )) as { file: { fileRef: string } };
          const stable = stat.file.fileRef === file.file.fileRef;
          add({
            ...base,
            status: !stable
              ? "unknown"
              : file.file.contentHash === criterion.sha256
                ? "pass"
                : "fail",
            reason: !stable
              ? "核验期间文件已变化"
              : file.file.contentHash === criterion.sha256
                ? "完整原件哈希匹配"
                : "完整原件哈希不匹配",
            evidence: {
              sha256: file.file.contentHash,
              bytes: file.bytes.byteLength,
              fileRef: file.file.fileRef,
            },
          });
        } else if (criterion.kind === "file_absent") {
          try {
            await this.evidence(
              () =>
                this.options.files.execute(
                  { action: "stat", path: criterion.path },
                  { workspaceId, signal },
                ),
              signal,
            );
            add({ ...base, status: "fail", reason: "文件仍存在", evidence: { exists: true } });
          } catch (error) {
            if (errorCode(error) !== "file_not_found") throw error;
            add({
              ...base,
              status: "pass",
              reason: "独立读取确认文件不存在",
              evidence: { exists: false },
            });
          }
        } else if (criterion.kind === "system_prompt_sha256") {
          const actual = await this.evidence(
            async () =>
              sha256(
                await this.options.readPrompt(
                  criterion.scope,
                  snapshot.run.target?.url ?? "about:blank",
                ),
              ),
            signal,
          );
          add({
            ...base,
            status: actual === criterion.sha256 ? "pass" : "fail",
            reason: actual === criterion.sha256 ? "已保存Prompt哈希匹配" : "已保存Prompt哈希不匹配",
            evidence: { sha256: actual },
          });
        } else {
          const checked = await this.evidence(
            () =>
              verifyResearchArtifacts(this.options.files, {
                workspaceId,
                taskCycleId: context.taskCycleId,
                signal,
              }),
            signal,
          );
          add({
            ...base,
            status: checked.ok ? "pass" : "unknown",
            reason: checked.note,
            evidence: {
              structuralOnly: true,
              sources: checked.sources ?? 0,
              claims: checked.claims ?? 0,
            },
          });
        }
      } catch {
        add({
          ...base,
          status: "unknown",
          reason: signal.aborted ? "核验时间预算已用完" : "独立证据暂不可读取",
          evidence: {},
        });
      }
    }
    const status = checks.some((check) => check.status === "fail")
      ? "fail"
      : checks.length && checks.every((check) => check.status === "pass")
        ? "pass"
        : "unknown";
    const skillRows = await this.options.database.globalState
      .where("key")
      .startsWith(skillExecutionPrefix(context.conversationId, context.taskCycleId))
      .sortBy("updatedAt");
    const skillExecutions = skillRows
      .flatMap((row) => {
        const parsed = SkillExecutionSchema.safeParse(row.value);
        return parsed.success &&
          parsed.data.runId === context.runId &&
          parsed.data.origin === context.origin
          ? [parsed.data]
          : [];
      })
      .slice(-50);
    const result = TaskOutcomeSchema.parse({
      ...saved,
      ...context,
      runtimeStatus: snapshot.run.status,
      status,
      checks,
      skillExecutions,
      reason:
        status === "pass"
          ? "指定验收条件全部通过"
          : status === "fail"
            ? "至少一项验收条件未通过"
            : saved.criteria.length
              ? "独立证据不足"
              : "未指定验收条件",
      updatedAt: this.now(),
    });
    await this.options.database.transaction("rw", this.options.database.globalState, async () => {
      const latest = await this.options.database.globalState.get(key);
      const parsed = TaskOutcomeSchema.safeParse(latest?.value);
      if (!parsed.success || parsed.data.configurationId !== saved.configurationId)
        throw domainError("REVISION_CONFLICT", "验收条件已变化，请重新核验");
      if (parsed.data.evaluationId !== saved.evaluationId)
        throw domainError("REVISION_CONFLICT", "已有更新的核验，请使用最新结果");
      result.updatedAt = Math.max(this.now(), parsed.data.updatedAt + 1);
      await this.options.database.globalState.put({
        key,
        value: result,
        updatedAt: result.updatedAt,
      });
      const historyKey = `${key}:${saved.evaluationId}`;
      await this.options.database.globalState.put({
        key: historyKey,
        value: result,
        updatedAt: result.updatedAt,
      });
      const history = await this.options.database.globalState
        .where("key")
        .startsWith(`${key}:`)
        .sortBy("updatedAt");
      await this.options.database.globalState.bulkDelete(
        history.slice(0, -20).map((row) => row.key),
      );
    });
    return result;
  }
}
