import {
  domainError,
  MonitorArgumentsSchema,
  type MonitorObservation,
  MonitorRecordSchema,
  type RuntimeTask,
  RuntimeTaskSchema,
} from "@web-assist/contracts";
import type { WebAssistDatabase } from "../../platform/storage/database";
import { defineTool, objectParameters } from "../agent/tool-definition";
import type { ToolExecutionContext, ToolRegistry } from "../tools/registry";
import { evaluateMonitorCondition, parseMonitorNumber } from "./monitor-condition";

const terminal = new Set(["matched", "expired", "cancelled"]);
const sha256 = async (text: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
const origin = (url: string) => new URL(url).origin;
export class PageMonitorService {
  private readonly now: () => number;
  constructor(
    private readonly options: {
      database: WebAssistDatabase;
      now?: () => number;
      observe(
        url: string,
        selector: string,
        signal: AbortSignal,
      ): Promise<MonitorObservation | undefined>;
      isObservationCurrent?(observation: MonitorObservation): boolean;
      notify?(title: string, text: string): Promise<void | { deliveryConfirmed: boolean }>;
      arm?(): Promise<void>;
    },
  ) {
    this.now = options.now ?? Date.now;
  }
  private describe(task: RuntimeTask) {
    const monitor = task.monitor;
    return {
      id: task.id,
      enabled: task.enabled,
      ...monitor,
      state: monitor && !terminal.has(monitor.state) && !task.enabled ? "paused" : monitor?.state,
      nextRunAt: task.enabled ? task.nextRunAt : null,
    };
  }
  private async mutate(
    id: string,
    allowed: (task: RuntimeTask) => boolean,
    update: (task: RuntimeTask) => RuntimeTask | undefined,
  ) {
    return this.options.database.transaction("rw", this.options.database.runtimeTasks, async () => {
      const task = await this.options.database.runtimeTasks.get(id);
      if (!task?.monitor || !allowed(task))
        throw domainError("REVISION_CONFLICT", "监控状态或认领已变化，请刷新后重试");
      const next = update(task);
      if (next) {
        const parsed = RuntimeTaskSchema.parse(next);
        await this.options.database.runtimeTasks.put(parsed);
        return parsed;
      }
      await this.options.database.runtimeTasks.delete(id);
      return undefined;
    });
  }
  async execute(
    input: unknown,
    context: ToolExecutionContext,
    invocationId: string,
  ): Promise<unknown> {
    const args = MonitorArgumentsSchema.parse(input);
    const site = context.target?.url ?? context.site;
    const currentOrigin = origin(site);
    const signal = context.signal ?? AbortSignal.timeout(20000);
    signal.throwIfAborted();
    const isOwn = (task: RuntimeTask) =>
      Boolean(task.monitor && origin(task.monitor.url) === currentOrigin);
    if (args.action === "list")
      return {
        ok: true,
        monitors: (await this.options.database.runtimeTasks.toArray())
          .filter(isOwn)
          .slice(0, args.limit)
          .map((task) => this.describe(task)),
      };
    if (args.action === "create") {
      if (!context.conversationId || !args.title || !args.selector || !args.condition)
        throw domainError("INVALID_MESSAGE", "创建监控需要当前会话、title、selector 和 condition");
      const url = new URL(site).href;
      if (!["https:", "http:"].includes(new URL(url).protocol))
        throw domainError("PERMISSION_DENIED", "监控仅支持HTTP页面");
      const digest = await sha256(
        JSON.stringify({
          url,
          title: args.title,
          selector: args.selector,
          condition: args.condition,
          interval: args.intervalMs,
          timeout: args.timeoutMs,
        }),
      );
      const id = `monitor-${await sha256(`${context.conversationId}:${invocationId}`)}`;
      const existing = await this.options.database.runtimeTasks.get(id);
      if (existing) {
        if (existing.monitor?.requestDigest !== digest)
          throw domainError("REVISION_CONFLICT", "相同监控请求不能重放不同参数");
        return { ok: true, monitor: this.describe(existing) };
      }
      const observation = await this.options.observe(url, args.selector, signal);
      signal.throwIfAborted();
      if (
        observation &&
        this.options.isObservationCurrent &&
        !this.options.isObservationCurrent(observation)
      )
        throw domainError("STALE_TARGET", "监控创建时页面已变化");
      if (!observation || observation.url !== url)
        throw domainError("STALE_TARGET", "当前页面发生变化，监控未创建");
      if (observation.error === "选择器无效或目标不可读")
        throw domainError("INVALID_MESSAGE", observation.error);
      const relative =
        args.condition.kind === "delta" ||
        args.condition.kind === "percent" ||
        (args.condition.kind === "text" && args.condition.op === "changed");
      if (
        relative &&
        (!observation.valid ||
          observation.text === undefined ||
          ((args.condition.kind === "delta" || args.condition.kind === "percent") &&
            (!parseMonitorNumber(observation.text) ||
              (args.condition.kind === "percent" &&
                parseMonitorNumber(observation.text)?.coefficient === 0n))))
      )
        throw domainError("INVALID_MESSAGE", "相对监控必须有有效且非零百分比基线");
      if (
        ["number", "delta", "percent"].includes(args.condition.kind) &&
        "value" in args.condition &&
        parseMonitorNumber(args.condition.value ?? "") === undefined
      )
        throw domainError("INVALID_MESSAGE", "数值阈值必须是单个有限十进制数");
      const now = this.now();
      const task = RuntimeTaskSchema.parse({
        id,
        conversationId: context.conversationId,
        pluginId: "system",
        action: { type: "event", event: "monitor.check" },
        schedule: { type: "interval", intervalMs: args.intervalMs },
        enabled: true,
        nextRunAt: now,
        createdAt: now,
        updatedAt: now,
        monitor: {
          version: 1,
          title: args.title,
          url,
          selector: args.selector,
          condition: args.condition,
          baseline: observation,
          state: "waiting",
          revision: 1,
          createdAt: now,
          deadlineAt: now + args.timeoutMs,
          checks: 0,
          changeCount: 0,
          notification: "none",
          requestDigest: digest,
        },
      });
      const stored = await this.options.database.transaction(
        "rw",
        this.options.database.runtimeTasks,
        async () => {
          const duplicate = await this.options.database.runtimeTasks.get(id);
          if (duplicate) {
            if (duplicate.monitor?.requestDigest !== digest)
              throw domainError("REVISION_CONFLICT", "监控重复请求参数变化");
            return duplicate;
          }
          if ((await this.options.database.runtimeTasks.toArray()).filter(isOwn).length >= 100)
            throw domainError("QUOTA_EXCEEDED", "当前站点监控最多100项");
          signal.throwIfAborted();
          if (this.options.isObservationCurrent && !this.options.isObservationCurrent(observation))
            throw domainError("STALE_TARGET", "监控写入前页面已变化");
          await this.options.database.runtimeTasks.add(task);
          return task;
        },
      );
      await this.options.arm?.();
      return { ok: true, monitor: this.describe(stored) };
    }
    if (!args.id) throw domainError("INVALID_MESSAGE", "监控操作需要id");
    const task = await this.options.database.runtimeTasks.get(args.id);
    if (!task || !isOwn(task)) throw domainError("NOT_FOUND", "当前站点监控不存在");
    if (args.action === "get") return { ok: true, monitor: this.describe(task) };
    if (!args.expectedRevision)
      throw domainError("INVALID_MESSAGE", "管理监控需要expectedRevision");
    const changed = await this.mutate(
      task.id,
      (current) => isOwn(current) && current.monitor?.revision === args.expectedRevision,
      (current) => {
        const monitor = MonitorRecordSchema.parse(current.monitor);
        signal.throwIfAborted();
        if (args.action === "remove") {
          if (current.enabled && !terminal.has(monitor.state))
            throw domainError("INVALID_MESSAGE", "运行中的监控必须先暂停或取消");
          return undefined;
        }
        if (terminal.has(monitor.state))
          throw domainError("INVALID_MESSAGE", "终态监控只可查看或清除");
        const expired = this.now() >= monitor.deadlineAt;
        const state = expired
          ? "expired"
          : args.action === "cancel"
            ? "cancelled"
            : args.action === "pause"
              ? "paused"
              : "waiting";
        return RuntimeTaskSchema.parse({
          ...current,
          enabled: state === "waiting",
          claim: undefined,
          nextRunAt: state === "waiting" ? this.now() : null,
          updatedAt: this.now(),
          monitor: { ...monitor, state, revision: monitor.revision + 1 },
        });
      },
    );
    await this.options.arm?.();
    return { ok: true, ...(changed ? { monitor: this.describe(changed) } : { removed: true }) };
  }
  async tick(task: RuntimeTask, signal: AbortSignal): Promise<void> {
    const monitor = task.monitor;
    const claim = task.claim;
    if (!monitor || !claim || terminal.has(monitor.state)) return;
    const own = (current: RuntimeTask) =>
      current.enabled &&
      current.monitor?.revision === monitor.revision &&
      current.claim?.token === claim.token &&
      current.claim.expiresAt > this.now() &&
      !signal.aborted;
    const expired = this.now() >= monitor.deadlineAt;
    const observation = expired
      ? undefined
      : await this.options.observe(monitor.url, monitor.selector, signal);
    signal.throwIfAborted();
    if (observation && observation.url !== monitor.url)
      throw domainError("STALE_TARGET", "监控观察期间页面发生变化");
    const at = this.now();
    const deadlineReached = at >= monitor.deadlineAt;
    const evaluated =
      observation && !deadlineReached
        ? evaluateMonitorCondition(monitor.condition, observation, monitor.baseline)
        : undefined;
    const state = deadlineReached
      ? "expired"
      : evaluated === true
        ? "matched"
        : evaluated === undefined
          ? "blocked"
          : "waiting";
    const stored = await this.mutate(
      task.id,
      (current) =>
        own(current) &&
        (!observation ||
          !this.options.isObservationCurrent ||
          this.options.isObservationCurrent(observation)),
      (current) =>
        RuntimeTaskSchema.parse({
          ...current,
          claim: undefined,
          enabled: !terminal.has(state),
          lastRunAt: at,
          nextRunAt: terminal.has(state)
            ? null
            : Math.min(
                monitor.deadlineAt,
                at + (current.schedule.type === "interval" ? current.schedule.intervalMs : 15000),
              ),
          updatedAt: at,
          monitor: {
            ...monitor,
            state,
            revision: monitor.revision + 1,
            checks: monitor.checks + (observation ? 1 : 0),
            changeCount:
              monitor.changeCount +
              (observation?.text !== undefined &&
              monitor.lastObservation?.text !== undefined &&
              observation.text !== monitor.lastObservation.text
                ? 1
                : 0),
            ...(observation ? { lastObservation: observation } : {}),
            ...(state === "matched" && observation
              ? { evidence: observation, matchedAt: at, notification: "attempted" }
              : {}),
          },
        }),
    );
    if (stored?.monitor?.state === "matched") void this.notify(stored).catch(() => undefined);
  }
  private async notify(task: RuntimeTask) {
    const monitor = task.monitor;
    if (!monitor) return;
    let notification: "sent" | "failed" | "uncertain" = "sent";
    try {
      if (!this.options.notify) throw new Error("系统通知不可用");
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const delivery = await Promise.race([
          this.options.notify(monitor.title, monitor.evidence?.text ?? "监控条件已满足"),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("notification_timeout")), 5000);
          }),
        ]);
        if (delivery?.deliveryConfirmed === false) notification = "uncertain";
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    } catch (error) {
      notification =
        error instanceof Error && error.message === "notification_timeout" ? "uncertain" : "failed";
    }
    await this.mutate(
      task.id,
      (current) =>
        current.monitor?.state === "matched" && current.monitor.notification === "attempted",
      (current) =>
        RuntimeTaskSchema.parse({
          ...current,
          monitor: {
            ...current.monitor,
            notification,
            revision: (current.monitor?.revision ?? 0) + 1,
          },
        }),
    ).catch(() => undefined);
  }
}

export function registerMonitorTool(registry: ToolRegistry, service: PageMonitorService) {
  const capability = {
    scope: "page",
    effect: "reversible-write",
    risk: "medium",
    executor: "background",
    replay: "reconcile",
    permissions: ["storage"],
    runtime: { outputTrust: "page", timeoutMs: 20000, surfaces: ["agent"] },
  } as const;
  registry.register(
    defineTool(
      "monitor",
      "登记或管理当前完整URL的独立页面监控，不刷新、不调用模型。登记成功后结束本轮；命中持久保存证据并最多尝试一次通知。changed/delta/percent以创建时固定基线判断，关闭原页面时等待其重开。管理需要最新expectedRevision，禁止把创建成功当条件已满足。",
      objectParameters(
        {
          action: {
            type: "string",
            enum: ["create", "get", "list", "pause", "resume", "cancel", "remove"],
          },
          id: { type: "string" },
          title: { type: "string" },
          selector: { type: "string" },
          condition: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["element", "text", "number", "delta", "percent"] },
              op: {
                type: "string",
                enum: [
                  "present",
                  "gone",
                  "visible",
                  "hidden",
                  "clickable",
                  "includes",
                  "equals",
                  "changed",
                  "gt",
                  "gte",
                  "lt",
                  "lte",
                  "eq",
                ],
              },
              value: { anyOf: [{ type: "string" }, { type: "number" }] },
            },
            required: ["kind", "op"],
            additionalProperties: false,
          },
          intervalMs: { type: "integer" },
          timeoutMs: { type: "integer" },
          expectedRevision: { type: "integer" },
          limit: { type: "integer" },
        },
        ["action"],
      ),
      capability,
    ),
    async (call, context) => ({
      observation: JSON.stringify(await service.execute(call.arguments, context, call.id)),
    }),
    (call) =>
      ["get", "list"].includes(String((call.arguments as { action?: unknown }).action))
        ? {
            scope: capability.scope,
            effect: "read",
            risk: "low",
            executor: capability.executor,
            replay: "safe",
            permissions: [...capability.permissions],
          }
        : {
            scope: capability.scope,
            effect: capability.effect,
            risk: capability.risk,
            executor: capability.executor,
            replay: capability.replay,
            permissions: [...capability.permissions],
          },
    (call) => !["get", "list"].includes(String((call.arguments as { action?: unknown }).action)),
  );
}
