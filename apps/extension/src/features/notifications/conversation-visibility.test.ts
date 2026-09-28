import { describe, expect, it } from "vitest";

import { ConversationVisibilityRegistry } from "./conversation-visibility";

function visibilityHarness() {
  const values: Record<string, unknown> = {};
  let now = 100;
  const registry = new ConversationVisibilityRegistry(
    {
      async get(key) {
        return key in values ? { [key]: values[key] } : {};
      },
      async set(items: Record<string, unknown>) {
        Object.assign(values, items);
      },
      async remove(key) {
        delete values[key];
      },
    },
    () => now,
  );
  return { registry, values, advance: (ms: number) => (now += ms) };
}

describe("conversation visibility registry", () => {
  it("tracks visible conversations by document and removes a document on an empty report", async () => {
    const { registry } = visibilityHarness();
    await Promise.all([
      registry.report({ documentId: "page-document", tabId: 3, conversationIds: ["page"] }),
      registry.report({ documentId: "panel-document", conversationIds: ["panel"] }),
    ]);

    await expect(registry.isVisible("page", 3)).resolves.toBe(true);
    await expect(registry.isVisible("page", 4)).resolves.toBe(false);
    await expect(registry.isVisible("panel", 0)).resolves.toBe(false);
    await registry.report({ documentId: "page-document", conversationIds: [] });
    await expect(registry.isVisible("page", 3)).resolves.toBe(false);
    await expect(registry.isVisible("panel", 0)).resolves.toBe(false);
  });

  it("expires stale documents and keeps concurrent updates serialized", async () => {
    const { registry, advance } = visibilityHarness();
    await Promise.all([
      registry.report({ documentId: "one", conversationIds: ["one"] }),
      registry.report({ documentId: "two", conversationIds: ["two"] }),
    ]);
    await expect(registry.isVisible("one", 0)).resolves.toBe(false);
    await expect(registry.isVisible("two", 0)).resolves.toBe(false);

    advance(60_001);
    await expect(registry.isVisible("one", 0)).resolves.toBe(false);
    await expect(registry.isVisible("two", 0)).resolves.toBe(false);
  });
});
