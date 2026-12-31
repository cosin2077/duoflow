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
    /function clearPerClientState\(\) \{[\s\S]*?state\.convMode = "new";[\s\S]*?state\.convIdInput = "";[\s\S]*?state\.parentTaskId = "";/,
  );
  // Resetting task filters inside remote view must not silently flip remoteTaskScope from device to all
  const resetMatch = source.match(/#rc-reset-task-filters[\s\S]*?changePage\(0\);/);
  assert.ok(resetMatch);
  assert.doesNotMatch(resetMatch[0], /state\.remoteTaskScope\s*=\s*"all"/);
  // Desktop 1280px stays two-column (scroll threshold tightened to <= 1024)
  assert.match(source, /window\.innerWidth <= 1024/);
});

test("renderSafeMarkdown renders markdown safely, neutralizes XSS, and handles unclosed fences", async () => {
  const md = await import(new URL("../../assets/console/markdown.js", import.meta.url).href);

  const rendered = md.renderSafeMarkdown(
    [
      "# Heading One",
      "",
      "Paragraph with **bold**, *italic*, ~~strike~~, `code`, and [safe link](https://example.com/a?b=1&c=2).",
      "",
      "Evil link: [click](javascript:alert(1)) and <script>alert(1)</script>.",
      "",
      "| Col A | Col B |",
      "| --- | --- |",
      "| 1 | 2 |",
      "",
      "- [x] Done item",
      "- [ ] Todo item",
      "",
      "```ts",
      "const x = 1 < 2;",
    ].join("\n"),
  );

  assert.match(rendered, /<h1 class="df-md-h df-md-h1">Heading One<\/h1>/);
  assert.match(rendered, /<strong>bold<\/strong>/);
  assert.match(rendered, /<em>italic<\/em>/);
  assert.match(rendered, /<del>strike<\/del>/);
  assert.match(rendered, /<code class="df-md-code">code<\/code>/);
  assert.match(rendered, /href="https:\/\/example\.com\/a\?b=1&amp;c=2"/);
  assert.doesNotMatch(rendered, /javascript:/i);
  assert.match(rendered, /Evil link: click and &lt;script&gt;alert\(1\)&lt;\/script&gt;\./);
  assert.doesNotMatch(rendered, /<script>/i);
  assert.match(rendered, /<table class="df-md-table">/);
  assert.match(rendered, /df-md-check is-checked/);
  // Unclosed streaming code fence still renders safely
  assert.match(rendered, /<pre class="df-md-pre"><code>const x = 1 &lt; 2;<\/code><\/pre>/);
});

test("resolveTrajectoryContinueTarget resolves conversationId, clientId, online status and fallback", async (t) => {
  await loadConsoleModules(t);
  const traj = await import(
    new URL("../../assets/console/view-trajectories.js", import.meta.url).href
  );

  const onlineClient = { clientId: "ext:mac-1", clientName: "Mac Chrome", online: true };
  const offlineClient = { clientId: "ext:win-2", clientName: "Win Chrome", online: false };

  const resOnline = traj.resolveTrajectoryContinueTarget(
    {
      meta: {
        conversationId: "conversation_abc123",
        title: "Demo Task",
        clientId: "ext:mac-1",
        clientName: "Mac Chrome",
      },
    },
    null,
    "conv-conversation_abc123",
    [onlineClient, offlineClient],
  );
  assert.deepEqual(resOnline, {
    canContinue: true,
    conversationId: "conversation_abc123",
    clientId: "ext:mac-1",
    online: true,
    title: "Demo Task",
  });

  const resOffline = traj.resolveTrajectoryContinueTarget(
    { meta: { title: "Offline Task", clientId: "ext:win-2" } },
    null,
    "conv-conversation_xyz789",
    [onlineClient, offlineClient],
  );
  assert.equal(resOffline.canContinue, true);
  assert.equal(resOffline.conversationId, "conversation_xyz789");
  assert.equal(resOffline.online, false);

  const resNoClient = traj.resolveTrajectoryContinueTarget(
    { meta: { title: "Orphan" } },
    null,
    "conv-conversation_only",
    [onlineClient],
  );
  assert.equal(resNoClient.canContinue, false);
  assert.equal(resNoClient.clientId, "");
});

test("renderRemoteTraceHtml renders collapsible reasoning and tool steps", async (t) => {
  const { remote, i18n } = await loadConsoleModules(t);
  i18n.setLocale("zh-CN");

  const html = remote.renderRemoteTraceHtml({
    reasoning: "需要先读取页面标题再做总结",
    steps: [
      {
        kind: "tool",
        name: "read_page",
        detail: "url: https://example.com",
        status: "ok",
        rawArgs: '{"url":"https://example.com"}',
        rawResult: "Example Domain",
      },
    ],
    streaming: false,
    open: false,
    elapsedMs: 1200,
  });

  assert.match(html, /df-trace-box/);
  assert.match(html, /需要先读取页面标题再做总结/);
  assert.match(html, /read_page/);
  assert.match(html, /Example Domain/);
  assert.equal(remote.renderRemoteTraceHtml({ reasoning: "", steps: [], streaming: false }), "");
});

test("renderRemoteView renders welcome, conversation switcher, quick chips, and composer without ReferenceError", async (t) => {
  const { remote, i18n } = await loadConsoleModules(t);
  i18n.setLocale("zh-CN");

  const prevRaf = Reflect.get(globalThis, "requestAnimationFrame");
  const prevFetch = Reflect.get(globalThis, "fetch");
  const doc = Reflect.get(globalThis, "document") as Record<string, unknown>;
  Object.assign(doc, {
    getElementById: () => null,
    activeElement: null,
  });
  Object.assign(globalThis, {
    requestAnimationFrame: () => 0,
    fetch: async () =>
      new Response(JSON.stringify({ ok: true, conversations: [], tabs: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  });
  t.after(() => {
    if (prevRaf === undefined) Reflect.deleteProperty(globalThis, "requestAnimationFrame");
    else Object.assign(globalThis, { requestAnimationFrame: prevRaf });
    if (prevFetch === undefined) Reflect.deleteProperty(globalThis, "fetch");
    else Object.assign(globalThis, { fetch: prevFetch });
  });

  const noopEl = {
    innerHTML: "",
    textContent: "",
    value: "",
    style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    dataset: {},
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    getAttribute: () => "",
    querySelector: () => null,
    querySelectorAll: () => [],
    focus() {},
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 0,
    isConnected: true,
  };
  let renderedHtml = "";
  let bodyHtml = "";
  const bodyEl = {
    ...noopEl,
    set innerHTML(val: string) {
      bodyHtml = val;
    },
    get innerHTML() {
      return bodyHtml;
    },
  };
  const container = {
    ...noopEl,
    querySelector: (sel: string) => (sel === "#rc-remote-body" ? bodyEl : null),
    set innerHTML(val: string) {
      renderedHtml = val;
    },
    get innerHTML() {
      return renderedHtml;
    },
  };

  remote.selectRemoteClient("client-online-1");
  remote.renderRemoteView(container, {
    clients: [
      {
        clientId: "client-online-1",
        clientName: "Mac Chrome",
        online: true,
        capabilities: { directChat: true },
        tabs: [
          {
            tabId: 11,
            title: "Example Page",
            url: "https://example.com",
            activeConvId: "conv_recent_1",
            recentConversations: [
              { id: "conv_recent_1", title: "Recent Chat One", updatedAt: Date.now() },
            ],
          },
        ],
      },
    ],
    allClients: [],
    trajectories: [],
    recentTasks: [],
    locale: "zh-CN",
    navigate() {},
    onSelectClient() {},
    onSelectConv() {},
    onRefresh: async () => {},
  });

  // Flush any background async microtasks triggered during render
  await new Promise((r) => setTimeout(r, 20));

  assert.match(renderedHtml, /id="rc-remote-body"/);
  assert.match(bodyHtml, /id="rc-conv-switcher"/);
  assert.match(bodyHtml, /id="rc-chat-quick-slot"/);
  assert.match(bodyHtml, /Recent Chat One/);
  assert.match(bodyHtml, /id="rc-prompt"/);
});

test("view-trajectories timeline continue-chat handler destructures activeCtx cleanly", () => {
  const source = readFileSync(
    new URL("../../assets/console/view-trajectories.js", import.meta.url),
    "utf8",
  );
  assert.match(source, /const\s*\{[\s\S]*?ctx:\s*activeCtx[\s\S]*?\}\s*=\s*active;/);
});
