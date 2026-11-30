import { describe, expect, it } from "vitest";
import {
  sanitizeSkillGuideDraft,
  sanitizeSkillGuideText,
  sanitizeSkillParameterSchema,
  validateSkillGuide,
} from "./skill-guides";

describe("skill guide sanitization", () => {
  it("redacts English credentials and keeps ordinary guidance", () => {
    expect(
      sanitizeSkillGuideText(
        "Use one-time code is 731942 and password is hunter2; open the reports page",
      ),
    ).toBe(
      "Use one-time code is [敏感值已省略] and password=[敏感值已省略]; open the reports page",
    );
  });

  it("keeps bounded nested parameter constraints while removing sample values and unknown keys", () => {
    expect(
      sanitizeSkillParameterSchema({
        type: "object",
        properties: {
          query: {
            type: "string",
            minLength: 2,
            default: "private@example.com",
            enum: [
              "csv",
              "json",
              "2026-09-29",
              "private@example.com",
              "OTP 314159",
              "+8613812345678",
              "123456",
              "4111111111111111",
              "1e21",
              "A".repeat(40),
              2020,
              2021,
              1.5,
            ],
            customRuntimeHook: "should be dropped",
          },
        },
        required: ["query", "missing"],
        additionalProperties: false,
      }),
    ).toEqual({
      type: "object",
      properties: {
        query: {
          type: "string",
          minLength: 2,
          enum: ["csv", "json", "2026-09-29", 2020, 2021, 1.5],
        },
      },
      required: ["query", "missing"],
      additionalProperties: false,
    });
  });

  it("filters unsafe enum values and preserves empty enums for validation", () => {
    expect(
      sanitizeSkillParameterSchema({
        type: "string",
        enum: ["OTP 314159", "private@example.com"],
      }),
    ).toEqual({ type: "string", enum: [] });
    expect(sanitizeSkillParameterSchema({ type: "string", enum: [] })).toEqual({
      type: "string",
      enum: [],
    });
    expect(() =>
      sanitizeSkillParameterSchema({
        type: "string",
        enum: Array.from({ length: 101 }, (_, index) => `value-${index}`),
      }),
    ).toThrow("参数 enum 最多包含 100 个候选选项");
    expect(() =>
      sanitizeSkillParameterSchema({
        type: "string",
        enum: Array.from({ length: 21 }, (_, index) => `value-${index}`),
      }),
    ).toThrow("参数 enum 最多保留 20 个安全选项");
    expect(
      validateSkillGuide({
        schemaVersion: 1,
        name: "empty_enum",
        description: "Reject an empty enum",
        scope: "global",
        status: "draft",
        version: 1,
        parameters: { type: "object", properties: { code: { type: "string", enum: [] } } },
        preconditions: [],
        successCriteria: [],
        steps: [{ action: "note", instruction: "Review" }],
        sourceKind: "manual",
        validation: { status: "not_run", level: "none", errors: [], warnings: [] },
        createdAt: 1,
        updatedAt: 1,
      }),
    ).toMatchObject({
      ok: false,
      errors: expect.arrayContaining(["参数 schema 的 enum 至少保留一个可安全使用的选项"]),
    });
  });

  it("rejects schemas that exceed the recursion budget", () => {
    let schema: Record<string, unknown> = { type: "string" };
    for (let depth = 0; depth < 10; depth += 1) schema = { items: schema };
    expect(() => sanitizeSkillParameterSchema(schema)).toThrow("不能超过 8 层");
  });

  it("reuses explicit semantic parameter names instead of generating param1", () => {
    const sanitized = sanitizeSkillGuideDraft({
      name: "amazon-search",
      description: "Search products on Amazon",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string", description: "Search keyword" },
        },
      },
      steps: [{ action: "input", instruction: "Enter keyword", target: { role: "textbox" } }],
    });
    expect(sanitized.steps[0]?.parameter).toBe("keyword");
    expect(Object.keys((sanitized.parameters.properties as Record<string, unknown>) ?? {})).toEqual(
      ["keyword"],
    );
  });
});
