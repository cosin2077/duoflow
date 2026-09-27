import { describe, expect, it } from "vitest";
import { LifecycleHookToolAudit } from "./lifecycle-hook-tool-audit";

function storage() {
  const values: Record<string, unknown> = {};
  return {
    values,
    async get(key: string) {
      return key in values ? { [key]: structuredClone(values[key]) } : {};
    },
    async set(items: Record<string, unknown>) {
      Object.assign(values, structuredClone(items));
    },
  };
}

describe("LifecycleHookToolAudit", () => {
  it("serializes concurrent writes, bounds retention, and returns newest entries first", async () => {
    const backing = storage();
    const audit = new LifecycleHookToolAudit(backing, () => 1_000);

    await Promise.all(
      Array.from({ length: 520 }, (_, index) =>
        audit.append({
          hookId: index % 2 === 0 ? "hook_first" : "hook_second",
          hookName: `Hook ${index}`,
          toolName: "get_page_text",
          outcome: "succeeded",
        }),
      ),
    );

    expect((backing.values["lifecycle-hook-tool-audit.v1"] as unknown[]).length).toBe(500);
    const recent = await audit.list("hook_first", 3);
    expect(recent).toHaveLength(3);
    expect(recent.map(({ hookName }) => hookName)).toEqual(["Hook 518", "Hook 516", "Hook 514"]);
  });

  it("stores only identity, outcome, and bounded diagnostic detail", async () => {
    const backing = storage();
    const audit = new LifecycleHookToolAudit(backing, () => 1_000);
    await audit.append({
      hookId: "hook_first",
      hookName: "页面读取",
      toolName: "get_page_text",
      outcome: "failed",
      detail: "x".repeat(200),
    });

    const entries = await audit.list("hook_first");
    expect(entries).toEqual([
      expect.objectContaining({ at: 1_000, hookId: "hook_first", outcome: "failed" }),
    ]);
    expect(entries[0]?.detail).toHaveLength(120);
    await expect(
      audit.append({
        hookId: "hook_first",
        hookName: "页面读取",
        toolName: "get_page_text",
        outcome: "succeeded",
        ...({ arguments: { secret: "not stored" } } as object),
      } as Parameters<typeof audit.append>[0]),
    ).rejects.toThrow();
    expect(JSON.stringify(backing.values)).not.toContain("secret");
  });
});
