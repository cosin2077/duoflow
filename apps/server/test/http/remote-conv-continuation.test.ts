import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

async function loadConsoleModules(t: test.TestContext) {
  const prevDoc: unknown = Reflect.get(globalThis, "document");
  const prevWin: unknown = Reflect.get(globalThis, "window");
  Object.assign(globalThis, {
    document: { documentElement: { lang: "zh-CN" }, querySelector: () => null },
    window: {
      location: { pathname: "/console" },
      localStorage: { getItem: () => "zh-CN", setItem: () => {} },
    },
  });
  t.after(() => {
    if (prevDoc === undefined) Reflect.deleteProperty(globalThis, "document");
    else Object.assign(globalThis, { document: prevDoc });
    if (prevWin === undefined) Reflect.deleteProperty(globalThis, "window");
    else Object.assign(globalThis, { window: prevWin });
  });

  const remote = await import(new URL("../../assets/console/view-remote.js", import.meta.url).href);
  const i18n = await import(new URL("../../assets/console/i18n.js", import.meta.url).href);
  return { remote, i18n };
}

test("doesTaskBelongToClient isolates live stream cards across devices", async (t) => {
  const { remote } = await loadConsoleModules(t);
  assert.equal(
    remote.doesTaskBelongToClient(
      { resolvedClientId: "client-a", target: { clientId: "client-b" } },
      "client-a",
    ),
    true,
  );
  assert.equal(
    remote.doesTaskBelongToClient(
      { resolvedClientId: "client-a", target: { clientId: "client-b" } },
      "client-b",
    ),
    false,
  );
  assert.equal(
    remote.doesTaskBelongToClient({ target: { clientId: "client-b" } }, "client-b"),
    true,
  );
  assert.equal(remote.doesTaskBelongToClient(null, "client-a"), false);
  assert.equal(remote.doesTaskBelongToClient({ target: { clientId: "client-a" } }, ""), false);
});

test("collectClientConversations merges heartbeat recentConversations with loaded conversations and resolves titles", async (t) => {
  const { remote } = await loadConsoleModules(t);
  const client = {
    clientId: "client-1",
    tabs: [
      {
        tabId: 101,
        activeConvId: "conversation_alpha_111",
        recentConversations: [
          { id: "conversation_alpha_111", title: "Alpha Sprint", updatedAt: 200 },
          { id: "conversation_beta_222", title: "Beta Triage", updatedAt: 500 },
        ],
      },
      {
        tabId: 102,
        activeConvId: "conversation_gamma_333",
        recentConversations: [{ id: "conversation_alpha_111", title: "", updatedAt: 350 }],
      },
    ],
  };

  const list = remote.collectClientConversations(client, [
    { id: "conversation_loaded_444", title: "Loaded Thread", updatedAt: 400 },
  ]);
  assert.deepEqual(
    list.map((c: { id: string; title: string }) => [c.id, c.title]),
    [
      ["conversation_beta_222", "Beta Triage"],
      ["conversation_loaded_444", "Loaded Thread"],
      ["conversation_alpha_111", "Alpha Sprint"],
      ["conversation_gamma_333", ""],
    ],
  );

  assert.equal(
    remote.resolveConversationTitle("conversation_alpha_111", client, [], []),
    "Alpha Sprint",
  );
  assert.equal(
    remote.resolveConversationTitle(
      "conversation_gamma_333",
      client,
      [],
      [{ conversationId: "conversation_gamma_333", title: "From Trajectory" }],
    ),
    "From Trajectory",
  );
  assert.equal(
    remote.resolveConversationTitle("conversation_gamma_333", client, [], [], "Explicit Title"),
    "Explicit Title",
  );
});

test("resolveUniqueTabForConversation only preselects when exactly one open tab matches", async (t) => {
  const { remote } = await loadConsoleModules(t);
  const client = {
    tabs: [
      { tabId: 10, activeConvId: "conversation_unique" },
      { tabId: 20, activeConvId: "conversation_shared" },
      { tabId: 21, activeConvId: "conversation_shared" },
    ],
  };

  assert.deepEqual(remote.resolveUniqueTabForConversation(client, "conversation_unique"), {
    tabId: "10",
    autoBound: true,
  });
  assert.deepEqual(remote.resolveUniqueTabForConversation(client, "conversation_shared"), {
    tabId: "",
    autoBound: false,
  });
  assert.deepEqual(remote.resolveUniqueTabForConversation(client, "conversation_missing"), {
    tabId: "",
    autoBound: false,
  });
});

test("buildFollowUpContext inherits resolvedConvId, resolvedTabId, and parent summary", async (t) => {
  const { remote } = await loadConsoleModules(t);
  const client = {
    clientId: "client-1",
    tabs: [
      {
        tabId: 42,
        activeConvId: "conversation_follow_01",
        recentConversations: [
          { id: "conversation_follow_01", title: "Design Review", updatedAt: 100 },
        ],
      },
    ],
  };

  const ctxWithTab = remote.buildFollowUpContext(
    {
      taskId: "rt_parent_1",
      resolvedConvId: "conversation_follow_01",
      resolvedTabId: 42,
      input: { text: "Check deployment status" },
    },
    client,
  );
  assert.deepEqual(ctxWithTab, {
    parentTaskId: "rt_parent_1",
    parentTaskSummary: "Check deployment status",
    convMode: "id",
    convIdInput: "conversation_follow_01",
    convLabel: "Design Review",
    tabId: "42",
    tabAutoBound: true,
  });

  // Closed resolvedTabId falls back to unique activeConvId tab, or resets to auto-match if absent
  const ctxClosedTab = remote.buildFollowUpContext(
    {
      taskId: "rt_parent_2",
      resolvedConvId: "conversation_other",
      resolvedTabId: 999,
      input: { text: "Follow up" },
    },
    client,
  );
  assert.equal(ctxClosedTab.convMode, "id");
  assert.equal(ctxClosedTab.convIdInput, "conversation_other");
  assert.equal(ctxClosedTab.tabId, "");
  assert.equal(ctxClosedTab.tabAutoBound, false);
});

test("computeTaskListFilterState does not treat default device scope as an active user filter", async (t) => {
  const { remote } = await loadConsoleModules(t);
  assert.deepEqual(
    remote.computeTaskListFilterState({
      view: "remote",
      selectedClientId: "client-offline-01",
      taskClient: "",
      taskQuery: "",
      taskSourceFilter: "all",
      taskStateFilter: "all",
    }),
    { showDeviceScope: true, hasUserFilter: false },
  );

  assert.deepEqual(
    remote.computeTaskListFilterState({
      view: "remote",
      selectedClientId: "client-offline-01",
      taskClient: "",
      taskQuery: "",
      taskSourceFilter: "a2a",
      taskStateFilter: "all",
    }),
    { showDeviceScope: true, hasUserFilter: true },
  );
});

test("cancelled stream output, event pills, role localization, and unknown outcome label", async (t) => {
  const { remote, i18n } = await loadConsoleModules(t);
  i18n.setLocale("zh-CN");

  const cancelledOut = remote.getStreamDisplayOutput({ status: "cancelled" });
  assert.equal(cancelledOut.muted, true);
  assert.equal(cancelledOut.text, i18n.t("remote.noStreamOutputOnCancel"));
  assert.notEqual(cancelledOut.text, i18n.t("common.noData"));

  const pillsHtml = remote.renderStreamEventPills([
    { kind: "status", text: "等待模型响应" },
    { kind: "tool", text: "read_page", outcome: "ok" },
  ]);
  assert.doesNotMatch(pillsHtml, /status:/);
  assert.doesNotMatch(pillsHtml, /tool:/);
  assert.match(pillsHtml, /等待模型响应/);
  assert.match(pillsHtml, /read_page ✓/);

  assert.equal(remote.formatConversationRole("user"), "用户");
  assert.equal(remote.formatConversationRole("assistant"), "助手");
  assert.equal(remote.formatConversationRole("tool"), "工具");

  assert.equal(i18n.formatOutcomeLabel("unknown"), "未知");
  assert.equal(i18n.formatOutcomeLabel(""), "未知");
  i18n.setLocale("en");
  assert.equal(i18n.formatOutcomeLabel("unknown"), "unknown");
});

test("view-remote clears per-client conversation/parent state on switch and preserves device scope on filter reset", () => {
  const source = readFileSync(
    new URL("../../assets/console/view-remote.js", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /function clearPerClientState\(\) \{[\s\S]*?state\.convMode = "last";[\s\S]*?state\.convIdInput = "";[\s\S]*?state\.parentTaskId = "";/,
  );
  // Resetting task filters inside remote view must not silently flip remoteTaskScope from device to all
  const resetMatch = source.match(/#rc-reset-task-filters[\s\S]*?changePage\(0\);/);
  assert.ok(resetMatch);
  assert.doesNotMatch(resetMatch[0], /state\.remoteTaskScope\s*=\s*"all"/);
  // Desktop 1280px stays two-column (scroll threshold tightened to <= 1024)
  assert.match(source, /window\.innerWidth <= 1024/);
});
