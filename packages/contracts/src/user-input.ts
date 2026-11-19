import { z } from "zod";
import { ConversationIdSchema, MessageIdSchema, RunIdSchema, ToolCallIdSchema } from "./ids";
import { PageTargetSchema } from "./runs";

const text = (max: number) => z.string().trim().min(1).max(max);
const ComponentIdSchema = text(64)
  .regex(/^[A-Za-z][A-Za-z0-9_-]*$/u)
  .refine(
    (id) => id !== "prototype" && !Object.hasOwn(Object.prototype, id),
    "组件 ID 不能使用保留名",
  );
export const UserInputValueSchema = z.union([
  z.null(),
  z.string().max(4096),
  z.number().finite(),
  z.boolean(),
  z.array(text(120)).max(16),
]);
export const UserInputValuesSchema = z
  .record(ComponentIdSchema, UserInputValueSchema)
  .refine((v) => Object.keys(v).length <= 8, "最多 8 个答案字段");
export const UserInputFieldSchema = z
  .object({
    id: ComponentIdSchema,
    type: z.enum([
      "single_select",
      "multi_select",
      "text",
      "textarea",
      "number",
      "email",
      "url",
      "boolean",
      "password",
    ]),
    label: text(160),
    description: z.string().trim().max(500).optional(),
    required: z.boolean().optional(),
    placeholder: text(200).optional(),
    options: z
      .array(
        z
          .object({
            value: text(120),
            label: text(160),
            description: z.string().trim().max(500).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(16)
      .optional(),
    default: UserInputValueSchema.optional(),
    maxLength: z.number().int().min(1).max(4096).optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    minSelected: z.number().int().min(0).max(16).optional(),
    maxSelected: z.number().int().min(1).max(16).optional(),
    target: z
      .object({ selector: text(500) })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((field, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: "custom", message });
    const select = ["single_select", "multi_select"].includes(field.type);
    if (select !== Boolean(field.options)) issue("选择字段必须提供选项，其他字段不能提供选项");
    if (
      field.options &&
      new Set(field.options.map(({ value }) => value)).size !== field.options.length
    )
      issue("选项 value 必须唯一");
    if (
      field.type !== "multi_select" &&
      (field.minSelected !== undefined || field.maxSelected !== undefined)
    )
      issue("选择数量只用于多选");
    if (
      (field.minSelected ?? 0) > (field.maxSelected ?? field.options?.length ?? 16) ||
      (field.maxSelected ?? 0) > (field.options?.length ?? 16)
    )
      issue("多选范围无效");
    if (field.type !== "number" && (field.min !== undefined || field.max !== undefined))
      issue("数字范围只用于 number");
    if (field.min !== undefined && field.max !== undefined && field.min > field.max)
      issue("数字范围无效");
    if (
      !["text", "textarea", "email", "url", "password"].includes(field.type) &&
      field.maxLength !== undefined
    )
      issue("长度限制只用于文字字段");
    if ((field.type === "password") !== Boolean(field.target))
      issue("密码必须绑定页面 target.selector，其他字段不能提供 target");
    if (field.type === "password" && field.default !== undefined) issue("密码不能包含默认值");
    if (
      ["text", "textarea", "email", "url", "number"].includes(field.type) &&
      /password|passwd|api[_ -]?key|access[_ -]?token|密码|密钥|令牌/iu.test(
        `${field.id} ${field.label}`,
      )
    )
      issue("凭据不能通过普通字段收集");
    if (
      field.default !== undefined &&
      !validateUserInputValues([field], { [field.id]: field.default }).ok
    )
      issue("默认值不符合字段规则");
  });
const fields = z
  .array(UserInputFieldSchema)
  .max(8)
  .refine((items) => new Set(items.map(({ id }) => id)).size === items.length, "字段 ID 必须唯一");
const base = { title: text(160), description: z.string().trim().max(1000).optional(), fields };
export const AskUserSpecSchema = z.object({ ...base, fields: fields.min(1) }).strict();
export const RenderUiSpecSchema = z
  .object({
    ...base,
    fields: fields.default([]),
    content: z.string().max(4096).optional(),
    tabs: z
      .array(
        z
          .object({
            id: ComponentIdSchema,
            label: text(80),
            content: z.string().max(4096).optional(),
          })
          .strict(),
      )
      .max(6)
      .default([]),
    actions: z
      .array(
        z
          .object({
            id: ComponentIdSchema,
            label: text(80),
            type: z.enum(["set_text", "cycle_text", "copy", "reset", "submit"]),
            source: ComponentIdSchema.optional(),
            text: text(4096).optional(),
            texts: z.array(text(4096)).min(1).max(16).optional(),
          })
          .strict(),
      )
      .max(8)
      .default([]),
  })
  .strict()
  .superRefine((spec, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: "custom", message });
    for (const group of [spec.tabs, spec.actions])
      if (new Set(group.map(({ id }) => id)).size !== group.length) issue("Tab/按钮 ID 必须唯一");
    for (const action of spec.actions) {
      if (
        action.source &&
        (!spec.fields.some((f) => f.id === action.source && f.type !== "password") ||
          !["set_text", "copy"].includes(action.type))
      )
        issue("动作只能引用当前非密码字段");
      if (
        action.text !== undefined &&
        (action.source !== undefined || !["set_text", "copy"].includes(action.type))
      )
        issue("text 仅用于 set_text/copy，不能同时提供 source");
      if (action.type === "set_text" && action.source === undefined && action.text === undefined)
        issue("set_text 必须提供 source 或 text");
      if ((action.type === "cycle_text") !== Boolean(action.texts))
        issue("cycle_text 必须提供 texts，其他动作不能提供 texts");
    }
  });
export type UserInputField = z.infer<typeof UserInputFieldSchema>;
export type UserInputValues = z.infer<typeof UserInputValuesSchema>;
export function userInputValueText(value: UserInputValues[string] | undefined): string {
  return Array.isArray(value)
    ? value.join("、")
    : typeof value === "boolean"
      ? value
        ? "是"
        : "否"
      : String(value ?? "");
}
export function validateUserInputValues(
  fields: readonly UserInputField[],
  values: UserInputValues,
  defaults = false,
): { ok: true; values: UserInputValues } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {},
    result: UserInputValues = {};
  for (const key of Object.keys(values))
    if (!fields.some((f) => f.id === key)) errors[key] = "未知字段";
  for (const f of fields) {
    const v = values[f.id];
    if (v == null || v === "" || (Array.isArray(v) && !v.length)) {
      if ((f.required || (f.type === "multi_select" && (f.minSelected ?? 0) > 0)) && !defaults)
        errors[f.id] = "请填写此项";
      else result[f.id] = f.type === "multi_select" ? [] : null;
      continue;
    }
    let valid = false;
    switch (f.type) {
      case "boolean":
        valid = typeof v === "boolean";
        break;
      case "number":
        valid =
          typeof v === "number" &&
          Number.isFinite(v) &&
          (defaults || f.min === undefined || v >= f.min) &&
          (defaults || f.max === undefined || v <= f.max);
        break;
      case "single_select":
        valid = typeof v === "string" && Boolean(f.options?.some((o) => o.value === v));
        break;
      case "multi_select":
        valid =
          Array.isArray(v) &&
          new Set(v).size === v.length &&
          (defaults || v.length >= (f.minSelected ?? 0)) &&
          v.length <= (f.maxSelected ?? 16) &&
          v.every((s) => f.options?.some((o) => o.value === s));
        break;
      default:
        valid =
          typeof v === "string" &&
          v.length <= (f.maxLength ?? 4096) &&
          !v.includes("\u0000") &&
          (defaults || !f.required || Boolean(v.trim()));
        if (!defaults && valid && f.type === "email") valid = z.email().safeParse(v).success;
        if (!defaults && valid && f.type === "url") {
          try {
            const url = new URL(String(v));
            valid = ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
          } catch {
            valid = false;
          }
        }
    }
    if (!valid) errors[f.id] = "输入不符合字段限制";
    else result[f.id] = v;
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, values: result };
}
export const UserInputRequestSchema = z
  .object({
    id: ToolCallIdSchema,
    kind: z.enum(["form", "card"]),
    conversationId: ConversationIdSchema,
    runId: RunIdSchema,
    taskCycleId: MessageIdSchema,
    target: PageTargetSchema.optional(),
    spec: z.union([AskUserSpecSchema, RenderUiSpecSchema]),
    status: z.enum(["pending", "filling", "submitted", "cancelled", "expired"]),
    revision: z.number().int().nonnegative(),
    values: UserInputValuesSchema.default({}),
    activeTab: z.string().max(64).default(""),
    contents: z.record(z.string().max(64), z.string().max(4096)).default({}),
    cycles: z.record(z.string().max(130), z.number().int().nonnegative()).default({}),
    passwordStatus: z
      .record(ComponentIdSchema, z.object({ provided: z.boolean(), filled: z.boolean() }).strict())
      .default({}),
    answerMessageId: MessageIdSchema.optional(),
    resumedRunId: RunIdSchema.optional(),
    actionId: z.string().max(64).optional(),
  })
  .strict()
  .superRefine((request, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: "custom", message });
    if (
      Object.keys(request.values).some(
        (id) => !request.spec.fields.some((f) => f.id === id && f.type !== "password"),
      )
    )
      issue("答案不能包含未知或密码字段");
    if (
      Object.keys(request.passwordStatus).some(
        (id) => !request.spec.fields.some((f) => f.id === id && f.type === "password"),
      )
    )
      issue("密码状态必须绑定密码字段");
    const card = request.kind === "card" ? RenderUiSpecSchema.safeParse(request.spec) : undefined;
    if (request.kind === "card" && !card?.success) issue("卡片协议无效");
    const tabs = card?.success ? card.data.tabs : [];
    if (request.activeTab && !tabs.some((t) => t.id === request.activeTab)) issue("当前 Tab 无效");
    if (
      Object.keys(request.contents).length > 7 ||
      Object.keys(request.contents).some((id) => id !== "" && !tabs.some((t) => t.id === id)) ||
      Object.keys(request.cycles).length > 48
    )
      issue("卡片状态超过限制");
    if (
      request.spec.fields.some((f) => f.type === "password") &&
      (!request.target?.url || !request.target.documentId)
    )
      ctx.addIssue({ code: "custom", message: "密码交互组件必须绑定有效页面目标" });
    if (
      request.spec.fields.some((f) => f.type === "password" && Object.hasOwn(request.values, f.id))
    )
      ctx.addIssue({ code: "custom", message: "密码不能进入持久答案" });
  });
export type UserInputRequest = z.infer<typeof UserInputRequestSchema>;
export const UserInputCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("draft"), values: UserInputValuesSchema }).strict(),
  z.object({ type: z.literal("tab"), id: ComponentIdSchema }).strict(),
  z.object({ type: z.literal("action"), id: ComponentIdSchema }).strict(),
  z
    .object({
      type: z.literal("submit"),
      values: UserInputValuesSchema,
      actionId: ComponentIdSchema.optional(),
      provided: z.array(ComponentIdSchema).max(8).default([]),
    })
    .strict(),
  z.object({ type: z.literal("filled"), filled: z.array(ComponentIdSchema).max(8) }).strict(),
  z.object({ type: z.literal("cancel") }).strict(),
  z.object({ type: z.literal("resume") }).strict(),
]);
export type UserInputCommand = z.infer<typeof UserInputCommandSchema>;
