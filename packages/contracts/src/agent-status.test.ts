import { describe, expect, it } from "vitest";

import { applyAgentStatusNotebook, normalizeAgentStatusNotebook } from "./agent-status";

describe("agent status notebook", () => {
  it("normalizes bounded fields and removes untrusted object keys", () => {
    const counters = Object.create(null) as Record<string, unknown>;
    counters.first = 2.9;
    counters.second = -1;
    Object.defineProperty(counters, "__proto__", { value: 7, enumerable: true });
    const input = Object.create(null) as Record<string, unknown>;
    input.revision = Number.POSITIVE_INFINITY;
    input.focus = "  first\nsecond  ";
    input.todo = [
      { id: "  one ", text: "  finish\nthis  ", status: "in_progress", ignored: true },
      { title: "fallback title" },
      { text: "" },
    ];
    input.recent = ["old", "  new\nitem  ", "", "last"];
    input.counters = counters;
    input.updatedAt = -1;
    const notebook = normalizeAgentStatusNotebook({
      ...input,
    });

    expect(notebook).toEqual({
      revision: 0,
      focus: "first second",
      todo: [
        { id: "one", text: "finish this", status: "in_progress" },
        { id: "todo_2", text: "fallback title", status: "pending" },
      ],
      recent: ["old", "new item", "last"],
      counters: { first: 2 },
      updatedAt: 0,
    });
    expect(Object.hasOwn(notebook.counters, "__proto__")).toBe(false);
  });

  it("merges, replaces, and clears while advancing the notebook revision", () => {
    const current = {
      revision: 2,
      focus: "existing",
      todo: [{ id: "one", text: "keep", status: "pending" as const }],
      recent: ["old"],
      counters: { calls: 3 },
      updatedAt: 10,
    };

    const merged = applyAgentStatusNotebook(
      current,
      {
        action: "merge",
        focus: "next",
        counters: { calls: 4, pages: 2 },
        expected_revision: 2,
      },
      20,
    );
    expect(merged).toMatchObject({
      ok: true,
      revision: 3,
      status: {
        focus: "next",
        todo: current.todo,
        recent: ["old"],
        counters: { calls: 4, pages: 2 },
        updatedAt: 20,
      },
    });

    const replaced = applyAgentStatusNotebook(
      current,
      {
        action: "replace",
        todo: [{ text: "new" }],
      },
      30,
    );
    expect(replaced).toMatchObject({
      ok: true,
      revision: 3,
      status: {
        focus: "",
        todo: [{ id: "todo_1", text: "new", status: "pending" }],
        recent: [],
        counters: {},
      },
    });

    const cleared = applyAgentStatusNotebook(current, { action: "clear" }, 40);
    expect(cleared).toMatchObject({
      ok: true,
      revision: 3,
      status: { focus: "", todo: [], recent: [], counters: {}, updatedAt: 40 },
    });
  });

  it("returns a conflict without applying a stale expected revision", () => {
    const result = applyAgentStatusNotebook(
      { revision: 5, focus: "stable", todo: [], recent: [], counters: {}, updatedAt: 10 },
      { focus: "stale", expected_revision: 4 },
      20,
    );

    expect(result).toEqual({
      ok: false,
      code: "status_conflict",
      error: "状态记事本版本已变化（当前 5）",
      currentRevision: 5,
    });
  });
});
