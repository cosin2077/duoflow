import { describe, expect, it } from "vitest";
import { createId } from "./ids";
import {
  AskUserSpecSchema,
  RenderUiSpecSchema,
  UserInputRequestSchema,
  validateUserInputValues,
} from "./user-input";

describe("user input contracts", () => {
  const field = { id: "name", type: "text", label: "姓名", required: true } as const;
  it.each([
    { ...field, id: "constructor" },
    { ...field, label: "API key" },
    { ...field, type: "password", default: "secret" },
    { ...field, type: "password" },
    { ...field, options: [{ value: "a", label: "a" }] },
    { ...field, type: "number", min: 2, max: 1 },
  ])("rejects invalid fields %j", (f) =>
    expect(AskUserSpecSchema.safeParse({ title: "输入", fields: [f] }).success).toBe(false),
  );
  it("rejects duplicate ids, unknown code, actions and password references", () => {
    expect(AskUserSpecSchema.safeParse({ title: "x", fields: [field, field] }).success).toBe(false);
    expect(RenderUiSpecSchema.safeParse({ title: "x", html: "<script>" }).success).toBe(false);
    expect(
      RenderUiSpecSchema.safeParse({
        title: "x",
        actions: [{ id: "go", label: "go", type: "run_tool" }],
      }).success,
    ).toBe(false);
    expect(
      RenderUiSpecSchema.safeParse({
        title: "x",
        fields: [{ id: "p", type: "password", label: "密码", target: { selector: "#p" } }],
        actions: [{ id: "copy", label: "copy", type: "copy", source: "p" }],
      }).success,
    ).toBe(false);
  });
  it("validates types, false boolean, numeric/multiple bounds and credential-free URLs", () => {
    const spec = AskUserSpecSchema.parse({
      title: "x",
      fields: [
        { id: "b", type: "boolean", label: "是否", required: true },
        { id: "n", type: "number", label: "数量", min: 1, max: 2 },
        { id: "url", type: "url", label: "地址" },
        {
          id: "m",
          type: "multi_select",
          label: "多选",
          minSelected: 1,
          options: [{ value: "a", label: "A" }],
        },
      ],
    });
    expect(
      validateUserInputValues(spec.fields, {
        b: false,
        n: 2,
        url: "https://example.test",
        m: ["a"],
      }).ok,
    ).toBe(true);
    expect(
      validateUserInputValues(spec.fields, {
        b: false,
        n: 3,
        url: "https://user:secret@example.test",
        m: [],
      }).ok,
    ).toBe(false);
    expect(validateUserInputValues([field], { name: "  " }).ok).toBe(false);
    expect(validateUserInputValues([field], { name: "bad\u0000text" }).ok).toBe(false);
  });

  it("allows targetless user input requests only when no password field is present", () => {
    const base = {
      id: createId("tool"),
      runId: createId("run"),
      conversationId: createId("conversation"),
      taskCycleId: createId("message"),
      kind: "form" as const,
      status: "pending" as const,
      revision: 0,
    };

    expect(
      UserInputRequestSchema.safeParse({
        ...base,
        spec: { title: "补充信息", fields: [field] },
      }).success,
    ).toBe(true);

    expect(
      UserInputRequestSchema.safeParse({
        ...base,
        spec: {
          title: "输入密码",
          fields: [
            { id: "pwd", type: "password", label: "登录密码", target: { selector: "#pwd" } },
          ],
        },
      }).success,
    ).toBe(false);

    expect(
      UserInputRequestSchema.safeParse({
        ...base,
        target: { tabId: 1, frameId: 0, documentId: "doc-1", url: "https://example.test/login" },
        spec: {
          title: "输入密码",
          fields: [
            { id: "pwd", type: "password", label: "登录密码", target: { selector: "#pwd" } },
          ],
        },
      }).success,
    ).toBe(true);
  });
});
