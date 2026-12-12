import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseEvolvableArray, parseEvolvableRecord } from "./schema-evolution";
import { SettingsSnapshotSchema } from "./settings";

describe("parseEvolvableRecord", () => {
  it("strips unrecognized keys from nested strict schemas without mutating input", () => {
    const schema = z
      .object({
        name: z.string(),
        nested: z
          .object({
            mode: z.enum(["a", "b"]).default("a"),
          })
          .strict()
          .default({ mode: "a" }),
      })
      .strict();

    const original = {
      name: "demo",
      removedTopLevel: 123,
      nested: {
        mode: "b",
        futureFlag: true,
      },
    };

    const result = parseEvolvableRecord(schema, original);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data).toEqual({ name: "demo", nested: { mode: "b" } });
    expect(result.strippedPaths).toEqual(
      expect.arrayContaining(["removedTopLevel", "nested.futureFlag"]),
    );
    expect(result.defaultedPaths).toEqual([]);
    expect("removedTopLevel" in original).toBe(true);
  });

  it("prunes retired enum values back to declared defaults when pruneInvalidFields is enabled", () => {
    const baseline = SettingsSnapshotSchema.parse({
      providers: {
        activeProfileId: "p1",
        profiles: [
          {
            id: "p1",
            name: "Main",
            kind: "openai-compatible",
            baseUrl: "https://api.example.com/v1",
            model: "gpt-5",
            apiKey: "sk-test-secret",
          },
        ],
      },
    });

    const evolved = parseEvolvableRecord(
      SettingsSnapshotSchema,
      {
        ...baseline,
        agent: {
          ...baseline.agent,
          uiTheme: "retired-theme-value",
          futureExperimentalFlag: "enabled",
        },
        extensions: {
          ...baseline.extensions,
          retiredCollection: [{ id: 1 }],
        },
      },
      { pruneInvalidFields: true },
    );

    expect(evolved.success).toBe(true);
    if (!evolved.success) return;
    expect(evolved.data.providers.profiles[0]?.apiKey).toBe("sk-test-secret");
    expect(evolved.data.agent.uiTheme).toBe("system");
    expect(evolved.strippedPaths).toEqual(
      expect.arrayContaining(["agent.futureExperimentalFlag", "extensions.retiredCollection"]),
    );
    expect(evolved.defaultedPaths).toContain("agent.uiTheme");
  });

  it("evolves array items individually while skipping genuinely corrupted entries", () => {
    const itemSchema = z
      .object({
        id: z.string().min(1),
        enabled: z.boolean().default(true),
      })
      .strict();

    const result = parseEvolvableArray(itemSchema, [
      { id: "ok-1", enabled: true },
      { id: "ok-2", retiredField: "drop-me" },
      { id: "", enabled: "not-a-boolean" },
    ]);

    expect(result.items).toEqual([
      { id: "ok-1", enabled: true },
      { id: "ok-2", enabled: true },
    ]);
    expect(result.strippedCount).toBe(1);
    expect(result.skippedCount).toBe(1);
  });
});
