import { describe, expect, it } from "vitest";
import { sanitizeSkillGuideText, sanitizeSkillParameterSchema } from "./skill-guides";

describe("skill guide sanitization", () => {
  it("redacts English credentials and keeps ordinary guidance", () => {
    expect(
      sanitizeSkillGuideText(
        "Use one-time code is 731942 and password is hunter2; open the reports page",
      ),
    ).toBe("Use one-time code is [敏感值已省略] and password=[敏感值已省略]; open the reports page");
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
            enum: ["private@example.com"],
            customRuntimeHook: "should be dropped",
          },
        },
        required: ["query", "missing"],
        additionalProperties: false,
      }),
    ).toEqual({
      type: "object",
      properties: { query: { type: "string", minLength: 2 } },
      required: ["query", "missing"],
      additionalProperties: false,
    });
  });

  it("rejects schemas that exceed the recursion budget", () => {
    let schema: Record<string, unknown> = { type: "string" };
    for (let depth = 0; depth < 10; depth += 1) schema = { items: schema };
    expect(() => sanitizeSkillParameterSchema(schema)).toThrow("不能超过 8 层");
  });
});
