import { describe, expect, it } from "vitest";
import {
  AppsConnectionSummarySchema,
  AppsJsonSchema,
  validateAppsSchema,
  validateAppsValue,
} from "./apps";

describe("Apps contracts", () => {
  it("accepts the supported nested schema and validates UTF-16 independent values", () => {
    const schema = {
      type: "object" as const,
      properties: {
        title: { type: "string" as const, minLength: 1, maxLength: 4 },
        count: { type: "integer" as const, minimum: 1, maximum: 3 },
        tags: { type: "array" as const, items: { type: "string" as const }, maxItems: 2 },
      },
      required: ["title", "count"],
      additionalProperties: false as const,
    };

    expect(() => validateAppsSchema(schema)).not.toThrow();
    expect(() => validateAppsValue({ title: "中文", count: 2, tags: ["a"] }, schema)).not.toThrow();
    expect(() => validateAppsValue({ title: "", count: 2 }, schema)).toThrow();
    expect(() => validateAppsValue({ title: "title", count: 4 }, schema)).toThrow();
  });

  it("rejects unsupported keywords and execution or secret fields at every depth", () => {
    expect(() =>
      validateAppsSchema({
        type: "object",
        properties: { token: { type: "string" } },
        additionalProperties: false,
      }),
    ).toThrow(/reserved/iu);
    expect(() =>
      validateAppsSchema({
        type: "object",
        properties: { safe: { type: "string", pattern: "unsafe" } },
        additionalProperties: false,
      }),
    ).toThrow(/unsupported/iu);
    expect(() =>
      validateAppsSchema({
        type: "object",
        properties: {
          nested: {
            type: "array",
            items: {
              type: "object",
              properties: { access_token: { type: "string" } },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      }),
    ).toThrow(/reserved/iu);
  });

  it("keeps the public connection projection free of credential and epoch fields", () => {
    const result = AppsConnectionSummarySchema.parse({
      id: "drive-a",
      appId: "google-drive",
      label: "Drive",
      accountId: "permission-a",
      accountLabel: "a@example.test",
      workspaceId: null,
      grantedScopes: ["https://www.googleapis.com/auth/drive.file"],
      enabledCapabilities: ["drive.app_files"],
      status: "ready",
      createdAt: 1,
      updatedAt: 2,
    });
    expect(result).not.toHaveProperty("credential");
    expect(result).not.toHaveProperty("epoch");
    expect(() => AppsJsonSchema.parse({ token: "secret" })).not.toThrow();
  });
});
