import { createId, ToolCallSchema } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";
import { ConversationManagerApproval } from "./conversation-manager-approval";
import type { DispatchContext } from "./dispatcher";

function setup() {
  const state: Record<string, unknown> = {};
  const storage = {
    async get(key: string) {
      return { [key]: state[key] };
    },
    async set(items: Record<string, unknown>) {
      Object.assign(state, structuredClone(items));
    },
    async remove(key: string) {
      delete state[key];
    },
  };
  let current = true;
  let confirmed = true;
  let viewCurrent = true;
  let targetGate: (() => Promise<boolean>) | undefined;
  const service = new ConversationManagerApproval(
    storage,
    async () => (targetGate ? targetGate() : current),
    async () => viewCurrent,
    async () => confirmed,
  );
  const call = ToolCallSchema.parse({
    id: createId("tool"),
    runId: createId("run"),
    name: "manage_skills",
    arguments: { action: "create", skill: { name: "one", body: "first" } },
    status: "approved",
    approvalGrantId: createId("grant"),
    idempotencyKey: "one",
    definitionDigest: "a".repeat(64),
    capability: {
      scope: "local",
      effect: "reversible-write",
      risk: "high",
      executor: "background",
      replay: "never",
      permissions: [],
    },
    createdAt: 1,
    updatedAt: 1,
    artifactIds: [],
  });
  const context: DispatchContext = {
    mode: "guarded",
    source: "user",
    surface: "agent",
    conversationId: "conversation-one",
    site: "https://example.test/page",
    target: {
      tabId: 1,
      frameId: 0,
      documentId: "doc",
      chromeDocumentId: "chrome-doc",
      url: "https://example.test/page",
    },
  };
  return {
    revision: 0,
    service,
    storage,
    state,
    call,
    context,
    setTargetQuery(query: () => Promise<boolean>) {
      targetGate = query;
    },
    setConfirmed(value: boolean) {
      confirmed = value;
    },
    closeUi() {
      viewCurrent = false;
    },
    replace() {
      current = false;
    },
  };
}
describe("explicit conversation manager approval", () => {
  it("requires an active matching approval view and explicit consent before reuse", async () => {
    const h = setup();
    expect(await h.service.permits(h.call, h.context)).toBe(false);
    await expect(h.service.allow(h.call, h.context, "view")).rejects.toThrow();
    await h.service.activateView({
      id: "view",
      uiDocumentId: "ui-doc",
      conversationId: "conversation-one",
      revision: ++h.revision,
    });
    expect(await h.service.permits(h.call, h.context)).toBe(false);
    await h.service.allow(h.call, h.context, "view");
    expect(await h.service.permits(h.call, h.context)).toBe(true);
  });
  it("reuses only the same manager definition across later Run IDs, resources, content, actions and scopes", async () => {
    const h = setup();
    await h.service.activateView({
      id: "view",
      uiDocumentId: "ui-doc",
      conversationId: "conversation-one",
      revision: ++h.revision,
    });
    await h.service.allow(h.call, h.context, "view");
    const changed = ToolCallSchema.parse({
      ...h.call,
      id: createId("tool"),
      runId: createId("run"),
      arguments: { action: "update", scope: "global", changes: { name: "two", body: "second" } },
    });
    expect(await h.service.permits(changed, h.context)).toBe(true);
    expect(
      await h.service.permits(
        ToolCallSchema.parse({ ...changed, name: "manage_tools" }),
        h.context,
      ),
    ).toBe(false);
    expect(
      await h.service.permits(
        ToolCallSchema.parse({ ...changed, definitionDigest: "b".repeat(64) }),
        h.context,
      ),
    ).toBe(false);
    expect(JSON.stringify(h.state)).not.toContain("first");
    expect(JSON.stringify(h.state)).not.toContain("second");
  });
  it("expires on a conversation switch, close or physical document replacement", async () => {
    const h = setup();
    await h.service.activateView({
      id: "view",
      uiDocumentId: "ui-doc",
      conversationId: "conversation-one",
      revision: ++h.revision,
    });
    await h.service.allow(h.call, h.context, "view");
    await h.service.activateView({
      id: "view",
      uiDocumentId: "ui-doc",
      conversationId: "conversation-two",
      revision: ++h.revision,
    });
    await h.service.activateView({
      id: "view",
      uiDocumentId: "ui-doc",
      conversationId: "conversation-one",
      revision: ++h.revision,
    });
    expect(await h.service.permits(h.call, h.context)).toBe(false);
    await h.service.allow(h.call, h.context, "view");
    await h.service.activateView({ id: "view", uiDocumentId: "ui-doc", revision: ++h.revision });
    expect(await h.service.permits(h.call, h.context)).toBe(false);
    await h.service.activateView({
      id: "view",
      uiDocumentId: "ui-doc",
      conversationId: "conversation-one",
      revision: ++h.revision,
    });
    await h.service.allow(h.call, h.context, "view");
    h.replace();
    expect(await h.service.permits(h.call, h.context)).toBe(false);
  });
  it.each([
    "read_only",
    "subagent",
    "runtime",
    "other-conversation",
    "other-origin",
    "other-document",
    "call-script",
  ])("does not reuse a permit in %s", async (kind) => {
    const h = setup();
    await h.service.activateView({
      id: "view",
      uiDocumentId: "ui-doc",
      conversationId: "conversation-one",
      revision: ++h.revision,
    });
    await h.service.allow(h.call, h.context, "view");
    const context: DispatchContext = structuredClone(h.context);
    if (kind === "read_only") context.mode = "read_only";
    if (kind === "subagent" || kind === "runtime") context.source = kind;
    if (kind === "other-conversation") context.conversationId = "two";
    if (kind === "other-origin") context.site = "https://other.test";
    if (kind === "other-document") {
      if (!context.target) throw new Error("fixture target missing");
      context.target.documentId = "new-doc";
    }
    const call =
      kind === "call-script" ? ToolCallSchema.parse({ ...h.call, name: "call_script" }) : h.call;
    expect(await h.service.permits(call, context)).toBe(false);
  });
  it("survives Worker object recreation while the same approval view and document remain valid", async () => {
    const h = setup();
    await h.service.activateView({
      id: "view",
      uiDocumentId: "ui-doc",
      conversationId: "conversation-one",
      revision: ++h.revision,
    });
    await h.service.allow(h.call, h.context, "view");
    const restarted = new ConversationManagerApproval(
      h.storage,
      async () => true,
      async () => true,
      async () => true,
    );
    expect(await restarted.permits(h.call, h.context)).toBe(true);
  });
  it("rejects malformed session state and physically closed UI without relying on close messages", async () => {
    const h = setup();
    const view = {
      id: "view",
      uiDocumentId: "ui-doc",
      conversationId: "conversation-one",
      revision: 1,
    };
    await h.service.activateView(view);
    await h.service.allow(h.call, h.context, view.id);
    h.closeUi();
    expect(await h.service.permits(h.call, h.context)).toBe(false);
    const restarted = new ConversationManagerApproval(
      h.storage,
      async () => true,
      async () => false,
      async () => true,
    );
    expect(await restarted.permits(h.call, h.context)).toBe(false);
    h.state["webAssist.conversationManagerApprovals"] = {
      views: { evil: { conversationId: "conversation-one" } },
      permits: [],
    };
    expect(await restarted.permits(h.call, h.context)).toBe(false);
  });
  it("does not revive permission through a delayed report after a view closed", async () => {
    const h = setup();
    const view = {
      id: "view",
      uiDocumentId: "ui-doc",
      conversationId: "conversation-one",
      revision: 1,
    };
    await h.service.activateView(view);
    await h.service.allow(h.call, h.context, view.id);
    await h.service.activateView({ ...view, conversationId: undefined, revision: 3 });
    await h.service.activateView({ ...view, revision: 2 });
    expect(await h.service.permits(h.call, h.context)).toBe(false);
    await expect(h.service.allow(h.call, h.context, view.id)).rejects.toThrow();
  });
  it("a remounted UI cannot inherit its former view permission", async () => {
    const h = setup();
    await h.service.activateView({
      id: "view",
      uiDocumentId: "ui-doc",
      conversationId: "conversation-one",
      revision: 1,
    });
    await h.service.allow(h.call, h.context, "view");
    await h.service.activateView({
      id: "remount",
      uiDocumentId: "ui-doc",
      conversationId: "conversation-one",
      revision: 1,
    });
    expect(await h.service.permits(h.call, h.context)).toBe(false);
  });
  it("rolls back permission when cancellation arrives during storage acknowledgement", async () => {
    const h = setup();
    await h.service.activateView({
      id: "view",
      uiDocumentId: "ui-doc",
      conversationId: "conversation-one",
      revision: 1,
    });
    const controller = new AbortController();
    const original = h.storage.set;
    h.storage.set = async (items) => {
      await original(items);
      controller.abort(new DOMException("stop", "AbortError"));
    };
    await expect(
      h.service.allow(h.call, { ...h.context, signal: controller.signal }, "view"),
    ).rejects.toThrow("stop");
    const restarted = new ConversationManagerApproval(
      h.storage,
      async () => true,
      async () => true,
      async () => true,
    );
    expect(await restarted.permits(h.call, h.context)).toBe(false);
  });
  it("a queued conversation switch revokes a permission while storage is still pending", async () => {
    const h = setup();
    const view = {
      id: "view",
      uiDocumentId: "ui-doc",
      conversationId: "conversation-one",
      revision: 1,
    };
    await h.service.activateView(view);
    let release = () => {};
    let entered = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writing = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const original = h.storage.set;
    let first = true;
    h.storage.set = async (items) => {
      await original(items);
      if (first) {
        first = false;
        entered();
        await gate;
      }
    };
    const consent = h.service.allow(h.call, h.context, view.id);
    const rejected = expect(consent).rejects.toThrow("切换对话");
    await writing;
    const switched = h.service.activateView({ ...view, conversationId: "two", revision: 2 });
    release();
    await rejected;
    await switched;
    expect(await h.service.permits(h.call, h.context)).toBe(false);
  });

  it("revokes reuse when a view closes during the final physical-document query", async () => {
    const h = setup();
    const view = {
      id: "view",
      uiDocumentId: "ui-doc",
      conversationId: "conversation-one",
      revision: 1,
    };
    await h.service.activateView(view);
    await h.service.allow(h.call, h.context, view.id);
    let entered = () => {};
    let release = () => {};
    let calls = 0;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const querying = new Promise<void>((resolve) => {
      entered = resolve;
    });
    h.setTargetQuery(async () => {
      if (++calls === 2) {
        entered();
        await gate;
      }
      return true;
    });
    const reuse = h.service.permits(h.call, h.context);
    await querying;
    const closed = h.service.activateView({
      id: view.id,
      uiDocumentId: view.uiDocumentId,
      revision: 2,
    });
    release();
    expect(await reuse).toBe(false);
    await closed;
  });
  it("records a view report intent before asynchronous view validation completes", async () => {
    const h = setup();
    const view = {
      id: "view",
      uiDocumentId: "ui-doc",
      conversationId: "conversation-one",
      revision: 1,
    };
    await h.service.activateView(view);
    await h.service.allow(h.call, h.context, view.id);
    h.service.noteView({ id: view.id, uiDocumentId: view.uiDocumentId, revision: 2 });
    expect(await h.service.permits(h.call, h.context)).toBe(false);
  });

  it("cannot inherit unconfirmed consent after cancellation and failed compensating storage", async () => {
    const h = setup();
    h.setConfirmed(false);
    await h.service.activateView({
      id: "view",
      uiDocumentId: "ui",
      conversationId: "conversation-one",
      revision: 1,
    });
    const controller = new AbortController();
    const original = h.storage.set;
    let writes = 0;
    h.storage.set = async (items) => {
      if (++writes === 2) throw new Error("rollback failed");
      await original(items);
      controller.abort();
    };
    await expect(
      h.service.allow(h.call, { ...h.context, signal: controller.signal }, "view"),
    ).rejects.toThrow("rollback failed");
    expect(await h.service.permits(h.call, h.context)).toBe(false);
    const restarted = new ConversationManagerApproval(
      h.storage,
      async () => true,
      async () => true,
      async () => false,
    );
    expect(await restarted.permits(h.call, h.context)).toBe(false);
  });
  it("requires durable exact consent confirmation, even while the selected view stays open", async () => {
    const h = setup();
    h.setConfirmed(false);
    await h.service.activateView({
      id: "view",
      uiDocumentId: "ui",
      conversationId: "conversation-one",
      revision: 1,
    });
    await h.service.allow(h.call, h.context, "view");
    expect(await h.service.permits(h.call, h.context)).toBe(false);
    h.setConfirmed(true);
    expect(await h.service.permits(h.call, h.context)).toBe(true);
  });
  it.each([undefined, "conversation-two"])(
    "does not revive consent when close/switch %s validates after reopening",
    async (middle) => {
      const h = setup();
      const view = {
        id: "view",
        uiDocumentId: "ui",
        conversationId: "conversation-one",
        revision: 1,
      };
      await h.service.activateView(view);
      await h.service.allow(h.call, h.context, view.id);
      await h.service.noteView({ ...view, conversationId: middle, revision: 2 });
      await h.service.noteView({ ...view, revision: 3 });
      await h.service.activateView({ ...view, revision: 3 });
      await h.service.activateView({ ...view, conversationId: middle, revision: 2 });
      expect(await h.service.permits(h.call, h.context)).toBe(false);
      const restarted = new ConversationManagerApproval(
        h.storage,
        async () => true,
        async () => true,
        async () => true,
      );
      expect(await restarted.permits(h.call, h.context)).toBe(false);
    },
  );
  it("a pending view report remains unable to authorize after Worker recreation", async () => {
    const h = setup();
    const view = {
      id: "view",
      uiDocumentId: "ui",
      conversationId: "conversation-one",
      revision: 1,
    };
    await h.service.activateView(view);
    await h.service.allow(h.call, h.context, view.id);
    await h.service.noteView({ ...view, revision: 2 });
    const restarted = new ConversationManagerApproval(
      h.storage,
      async () => true,
      async () => true,
      async () => true,
    );
    expect(await restarted.permits(h.call, h.context)).toBe(false);
    await h.service.activateView({ ...view, revision: 2 });
    expect(await h.service.permits(h.call, h.context)).toBe(true);
  });
  it("late cleanup or reopen of a retired UI cannot revoke the new UI permission", async () => {
    const h = setup();
    const first = {
      id: "view",
      uiDocumentId: "ui",
      conversationId: "conversation-one",
      revision: 1,
    };
    await h.service.activateView(first);
    const next = { ...first, id: "remount" };
    await h.service.activateView(next);
    await h.service.allow(h.call, h.context, next.id);
    await h.service.activateView({ id: first.id, uiDocumentId: first.uiDocumentId, revision: 2 });
    expect(await h.service.permits(h.call, h.context)).toBe(true);
    await h.service.activateView({ ...first, revision: 3 });
    expect(await h.service.permits(h.call, h.context)).toBe(true);
    await expect(h.service.allow(h.call, h.context, first.id)).rejects.toThrow();
  });

  it.each([undefined, "conversation-two"])(
    "a late arriving close/switch %s advances only revocation history",
    async (middle) => {
      const h = setup();
      const view = {
        id: "view",
        uiDocumentId: "ui",
        conversationId: "conversation-one",
        revision: 1,
      };
      await h.service.activateView(view);
      await h.service.allow(h.call, h.context, view.id);
      await h.service.activateView({ ...view, revision: 3 });
      await h.service.activateView({ ...view, conversationId: middle, revision: 2 });
      expect(await h.service.permits(h.call, h.context)).toBe(false);
      const restarted = new ConversationManagerApproval(
        h.storage,
        async () => true,
        async () => true,
        async () => true,
      );
      expect(await restarted.permits(h.call, h.context)).toBe(false);
      await h.service.allow(h.call, h.context, view.id);
      expect(await h.service.permits(h.call, h.context)).toBe(true);
    },
  );
  it("persists a late switch received by a recreated Worker and keeps the latest view usable", async () => {
    const h = setup();
    const view = {
      id: "view",
      uiDocumentId: "ui",
      conversationId: "conversation-one",
      revision: 1,
    };
    await h.service.activateView(view);
    await h.service.allow(h.call, h.context, view.id);
    await h.service.activateView({ ...view, revision: 3 });
    const fresh = new ConversationManagerApproval(
      h.storage,
      async () => true,
      async () => true,
      async () => true,
    );
    await fresh.activateView({ ...view, conversationId: "two", revision: 2 });
    expect(await fresh.permits(h.call, h.context)).toBe(false);
    const again = new ConversationManagerApproval(
      h.storage,
      async () => true,
      async () => true,
      async () => true,
    );
    expect(await again.permits(h.call, h.context)).toBe(false);
    await fresh.allow(h.call, h.context, view.id);
    expect(await fresh.permits(h.call, h.context)).toBe(true);
  });
});
