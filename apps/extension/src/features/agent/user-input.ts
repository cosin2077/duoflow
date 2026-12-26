import {
  AskUserSpecSchema,
  type CanonicalMessage,
  CanonicalMessageSchema,
  ConversationIdSchema,
  ConversationSchema,
  createId,
  domainError,
  MessageIdSchema,
  type PageTarget,
  RenderUiSpecSchema,
  type ToolCall,
  type UserInputCommand,
  type UserInputRequest,
  UserInputRequestSchema,
  userInputValueText,
  validateUserInputValues,
} from "@duoflow/contracts";
import { z } from "zod";
import type { ConversationLeaseAuthority, DuoFlowDatabase } from "../../platform/storage/database";
import {
  ConversationLeaseRepository,
  parseStoredCanonicalMessage,
} from "../../platform/storage/repositories";
import {
  STORED_MESSAGE_SCHEMA_VERSION,
  type StoredMessageRecord,
} from "../../platform/storage/text-blobs";
import type { ToolExecutionContext, ToolRegistry } from "../tools/registry";
import type { PageCommandSender } from "./page-tools";
import { currentTaskCycleId } from "./task-usage";

const terminal = new Set(["completed", "failed", "aborted"]);
export function userInputDefaults(request: Pick<UserInputRequest, "spec">) {
  return Object.fromEntries(
    request.spec.fields.flatMap((f) =>
      f.type !== "password" && f.default !== undefined ? [[f.id, f.default]] : [],
    ),
  );
}
export function userInputAnswer(request: UserInputRequest): string {
  return JSON.stringify({
    requestId: request.id,
    answers: { ...request.values, ...request.passwordStatus },
    interaction: {
      activeTab: request.activeTab,
      ...(request.actionId ? { actionId: request.actionId } : {}),
    },
  });
}
export function expireUserInputMessages(messages: CanonicalMessage[]): CanonicalMessage[] {
  return messages.map((m) =>
    m.userInput &&
    ["pending", "filling", "submitted"].includes(m.userInput.status) &&
    !m.userInput.resumedRunId
      ? CanonicalMessageSchema.parse({
          ...m,
          userInput: { ...m.userInput, status: "expired", revision: m.userInput.revision + 1 },
        })
      : m,
  );
}

export class UserInputService {
  constructor(
    private readonly db: DuoFlowDatabase,
    private readonly now: () => number = Date.now,
    private readonly send?: PageCommandSender,
  ) {}
  async create(call: ToolCall, context: ToolExecutionContext) {
    context.signal?.throwIfAborted();
    if (
      context.surface !== "agent" ||
      context.source !== "user" ||
      !context.conversationId ||
      !context.taskCycleId
    )
      throw domainError("PERMISSION_DENIED", "交互组件仅支持本地 Main/Inline 持久会话");
    const spec = (call.name === "ask_user" ? AskUserSpecSchema : RenderUiSpecSchema).parse(
      call.arguments,
    );
    const selectors = spec.fields.flatMap((f) =>
      f.type === "password" && f.target ? [f.target.selector] : [],
    );
    if (selectors.length) {
      if (!context.target?.url || !context.target.documentId)
        throw domainError("STALE_TARGET", "密码目标不可用");
      if (!this.send) throw domainError("PERMISSION_DENIED", "本地密码校验通道不可用");
      const result = await this.send(context.target, { type: "validatePasswordTarget", selectors });
      if (!result || typeof result !== "object" || !("valid" in result) || result.valid !== true)
        throw domainError("STALE_TARGET", "密码目标不可用");
    }
    if (!(await context.verifyWriteLease?.()))
      throw domainError("CONVERSATION_BUSY", "会话租约已失效");
    const id = MessageIdSchema.parse(createId("message"));
    return this.db.transaction(
      "rw",
      [this.db.messages, this.db.conversations, this.db.runs, this.db.conversationLeases],
      async () => {
        const conversation = await this.db.conversations.get(
          ConversationIdSchema.parse(context.conversationId),
        );
        const run = await this.db.runs.get(call.runId);
        if (
          !conversation ||
          conversation.ephemeralTask ||
          !run ||
          terminal.has(run.status) ||
          run.conversationId !== conversation.id ||
          run.source !== "user"
        )
          throw domainError("PERMISSION_DENIED", "没有可持久化的本地会话");
        const messages = await this.db.messages.bulkGet(conversation.messageIds);
        const known = messages.filter((m): m is CanonicalMessage => Boolean(m));
        const prior = known.find((m) => m.userInput?.id === call.id)?.userInput;
        if (
          prior &&
          prior.runId === call.runId &&
          prior.taskCycleId === context.taskCycleId &&
          prior.status === "pending" &&
          JSON.stringify(prior.spec) === JSON.stringify(spec)
        )
          return {
            observation: JSON.stringify({
              ok: true,
              resultType: "user_input",
              placement: "conversation",
              status: "awaiting_user",
              requestId: prior.id,
            }),
            awaitingUser: true,
          };
        if (
          currentTaskCycleId(known) !== context.taskCycleId ||
          known.some((m) => m.userInput && ["pending", "filling"].includes(m.userInput.status))
        )
          throw domainError("REVISION_CONFLICT", "已有待回答组件或任务已变化");
        if (!(await context.verifyWriteLease?.()))
          throw domainError("CONVERSATION_BUSY", "会话租约失效");
        context.signal?.throwIfAborted();
        const card = call.name === "render_ui" ? RenderUiSpecSchema.parse(spec) : undefined;
        const request = UserInputRequestSchema.parse({
          id: call.id,
          kind: call.name === "ask_user" ? "form" : "card",
          conversationId: conversation.id,
          runId: call.runId,
          taskCycleId: context.taskCycleId,
          ...(context.target === undefined ? {} : { target: context.target }),
          spec: card ?? spec,
          status: "pending",
          revision: 0,
          values: userInputDefaults({ spec }),
          activeTab: card?.tabs[0]?.id ?? "",
        });
        const now = this.now();
        const message = CanonicalMessageSchema.parse({
          id,
          conversationId: conversation.id,
          role: "system",
          kind: "notice",
          noticeLevel: "info",
          content: "等待用户提交交互组件",
          userInput: request,
          createdAt: now,
          updatedAt: now,
        });
        const tailRow = (await this.db.messages
          .where("[conversationId+seq]")
          .between([conversation.id, 0], [conversation.id, Number.MAX_SAFE_INTEGER])
          .reverse()
          .first()) as StoredMessageRecord | undefined;
        const nextSeq = Math.max(tailRow?.seq ?? 0, conversation.messageIds.length) + 1;
        await this.db.messages.add({
          ...message,
          seq: nextSeq,
          _v: STORED_MESSAGE_SCHEMA_VERSION,
        } as StoredMessageRecord);
        await this.db.conversations.put(
          ConversationSchema.parse({
            ...conversation,
            messageIds: [...conversation.messageIds, id],
            revision: conversation.revision + 1,
            updatedAt: now,
          }),
        );
        context.signal?.throwIfAborted();
        if (!(await context.verifyWriteLease?.()))
          throw domainError("CONVERSATION_BUSY", "交互创建提交时租约失效");
        return {
          observation: JSON.stringify({
            ok: true,
            resultType: "user_input",
            placement: "conversation",
            status: "awaiting_user",
            requestId: request.id,
          }),
          awaitingUser: true,
        };
      },
    );
  }
  async mutate(
    messageId: CanonicalMessage["id"],
    revision: number,
    command: UserInputCommand,
    target: PageTarget | undefined,
    authority: ConversationLeaseAuthority,
  ): Promise<CanonicalMessage> {
    return this.db.transaction(
      "rw",
      [this.db.messages, this.db.conversations, this.db.runs, this.db.conversationLeases],
      async () => {
        const m = (await this.db.messages.get(messageId)) as StoredMessageRecord | undefined,
          r = m?.userInput;
        if (!m || !r) throw domainError("NOT_FOUND", "交互组件不存在");
        const conversation = await this.db.conversations.get(m.conversationId);
        const lease = new ConversationLeaseRepository(this.db, this.now);
        if (
          !conversation?.messageIds.includes(m.id) ||
          !(await lease.verify(conversation.id, authority))
        )
          throw domainError("CONVERSATION_BUSY", "会话写入权限已变化");
        const messages = (await this.db.messages.bulkGet(conversation.messageIds)).filter(
          (v): v is CanonicalMessage => Boolean(v),
        );
        const runs = await this.db.runs
          .filter((run) => run.conversationId === conversation.id)
          .toArray();
        if (
          runs.some((run) => !terminal.has(run.status)) ||
          currentTaskCycleId(messages) !== r.taskCycleId ||
          r.revision !== revision ||
          (r.target !== undefined && r.target.tabId !== target?.tabId)
        )
          throw domainError("REVISION_CONFLICT", "任务正在运行、已变化或组件已更新");
        const next = structuredClone(r);
        if (command.type === "filled") {
          if (
            r.status !== "filling" ||
            !r.target ||
            !target ||
            r.target.documentId !== target.documentId ||
            r.target.url !== target.url
          )
            throw domainError("STALE_TARGET", "密码填写页面已变化");
          const provided = Object.keys(r.passwordStatus).filter(
            (id) => r.passwordStatus[id]?.provided,
          );
          if (
            new Set(command.filled).size !== provided.length ||
            !provided.every((id) => command.filled.includes(id))
          )
            throw domainError("INVALID_MESSAGE", "密码填写回执不完整");
          next.passwordStatus = Object.fromEntries(
            provided.map((id) => [id, { provided: true, filled: true }]),
          );
          next.status = "submitted";
        } else {
          if (
            r.status !== "pending" &&
            !(r.status === "filling" && ["submit", "cancel"].includes(command.type))
          )
            throw domainError("REVISION_CONFLICT", "组件已提交或失效");
          if (command.type === "cancel") next.status = "cancelled";
          if (command.type === "draft" || command.type === "submit") {
            if (command.type === "draft" && r.kind !== "card")
              throw domainError("INVALID_MESSAGE", "表单草稿仅保留在本地页面");
            if (
              r.spec.fields.some(
                (f) => f.type === "password" && Object.hasOwn(command.values, f.id),
              )
            )
              throw domainError("PERMISSION_DENIED", "密码不能进入消息或存储");
            const ordinary = r.spec.fields.filter((f) => f.type !== "password");
            const checked = validateUserInputValues(
              ordinary,
              command.values,
              command.type === "draft",
            );
            if (!checked.ok)
              throw domainError("INVALID_MESSAGE", "请检查字段输入", false, {
                fields: checked.errors,
              });
            next.values = checked.values;
            if (command.type === "submit") {
              const passwords = r.spec.fields.filter((f) => f.type === "password");
              if (
                r.status === "filling" &&
                JSON.stringify([...command.provided].sort()) !==
                  JSON.stringify(
                    Object.keys(r.passwordStatus)
                      .filter((id) => r.passwordStatus[id]?.provided)
                      .sort(),
                  )
              )
                throw domainError("REVISION_CONFLICT", "密码填写意图已变化");
              if (
                new Set(command.provided).size !== command.provided.length ||
                command.provided.some((id) => !passwords.some((f) => f.id === id)) ||
                passwords.some((f) => f.required && !command.provided.includes(f.id))
              )
                throw domainError("INVALID_MESSAGE", "密码填写意图不完整");
              if (command.provided.length && (!r.target || !target || r.target.url !== target.url))
                throw domainError("STALE_TARGET", "密码目标页面已变化");
              if (command.provided.length && target) next.target = target;
              if (
                command.actionId &&
                (!("actions" in r.spec) ||
                  !r.spec.actions.some((a) => a.id === command.actionId && a.type === "submit"))
              )
                throw domainError("INVALID_MESSAGE", "提交按钮已失效");
              next.passwordStatus = Object.fromEntries(
                passwords.map(({ id }) => [
                  id,
                  { provided: command.provided.includes(id), filled: false },
                ]),
              );
              next.status = command.provided.length ? "filling" : "submitted";
              if (command.actionId) next.actionId = command.actionId;
            }
          }
          if (command.type === "tab" || command.type === "action") {
            if (r.kind !== "card" || !("tabs" in r.spec))
              throw domainError("INVALID_MESSAGE", "不是交互卡片");
            if (command.type === "tab") {
              if (!r.spec.tabs.some((t) => t.id === command.id))
                throw domainError("INVALID_MESSAGE", "Tab不存在");
              next.activeTab = command.id;
            } else {
              const a = r.spec.actions.find((a) => a.id === command.id);
              if (!a || ["submit", "copy"].includes(a.type))
                throw domainError("INVALID_MESSAGE", "动作需要本地用户提交");
              if (a.type === "reset") {
                next.values = userInputDefaults(r);
                next.contents = {};
                next.cycles = {};
                next.activeTab = r.spec.tabs[0]?.id ?? "";
              }
              if (a.type === "set_text")
                next.contents[next.activeTab] = a.source
                  ? userInputValueText(next.values[a.source])
                  : (a.text ?? "");
              if (a.type === "cycle_text") {
                const cycleKey = `${next.activeTab}:${a.id}`;
                const n = next.cycles[cycleKey] ?? 0;
                next.contents[next.activeTab] = a.texts?.[n % a.texts.length] ?? "";
                next.cycles[cycleKey] = n + 1;
              }
            }
          }
        }
        next.revision++;
        const now = this.now();
        const canonicalExisting = parseStoredCanonicalMessage(m);
        const updated = CanonicalMessageSchema.parse({
          ...canonicalExisting,
          userInput: next,
          updatedAt: now,
        });
        await this.db.messages.put({
          ...updated,
          ...(m.seq === undefined ? {} : { seq: m.seq }),
          ...(m._v === undefined ? {} : { _v: m._v }),
          ...(m._contentBlob === undefined
            ? {}
            : { content: m.content, _contentBlob: m._contentBlob }),
          ...(m._toolResultBlob === undefined || updated.toolResult === undefined
            ? {}
            : {
                toolResult: {
                  ...updated.toolResult,
                  result: m.toolResult?.result ?? updated.toolResult.result,
                },
                _toolResultBlob: m._toolResultBlob,
              }),
        } as StoredMessageRecord);
        await this.db.conversations.put(
          ConversationSchema.parse({
            ...conversation,
            revision: conversation.revision + 1,
            updatedAt: now,
          }),
        );
        return updated;
      },
    );
  }
}
export function registerUserInputTools(
  registry: ToolRegistry,
  db: DuoFlowDatabase,
  send?: PageCommandSender,
) {
  const service = new UserInputService(db, Date.now, send);
  for (const [name, schema, description] of [
    [
      "ask_user",
      AskUserSpecSchema,
      "在所属 Main/Inline 会话展示结构化表单，收集用户参数。仅白名单字段，无HTML/CSS/JS。密码绑定当前页面唯一密码框，只在用户明确提交后本地填写，模型仅收到填写状态。必须单独调用，创建后等待用户提交并继续原任务。",
    ],
    [
      "render_ui",
      RenderUiSpecSchema,
      "在所属对话消息内展示纯文本交互卡片、Tab和按钮；不插入网页、不生成HTML文件。fields复用ask_user，actions仅set_text/cycle_text/copy/reset/submit。Tab及本地按钮不调用模型，非密码草稿持久保存。必须单独调用并等待用户提交继续原任务。",
    ],
  ] as const)
    registry.register(
      {
        name,
        description,
        parameters: z.toJSONSchema(schema, { target: "draft-7", io: "input" }),
        capability: {
          scope: "local",
          effect: "read",
          risk: "low",
          executor: "background",
          replay: "safe",
          permissions: [],
        },
        runtime: { timeoutMs: 10000, outputTrust: "trusted-status", surfaces: ["agent"] },
      },
      (call, ctx) => service.create(call, ctx),
      undefined,
      undefined,
      (call) => {
        schema.parse(call.arguments);
      },
    );
  return registry;
}
