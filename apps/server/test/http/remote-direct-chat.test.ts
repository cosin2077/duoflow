import assert from "node:assert/strict";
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
  return { remote };
}

test("clientSupportsDirectChat & resolveDefaultComposerTarget detect __agent__ capability", async (t) => {
  const { remote } = await loadConsoleModules(t);
  const directOnline = {
    clientId: "c1",
    online: true,
    capabilities: ["direct-chat", "a2a-context"],
  };
  const legacyOnline = { clientId: "c2", online: true, capabilities: [] };
  const directOffline = { clientId: "c3", online: false, capabilities: ["direct-chat"] };

  assert.equal(remote.clientSupportsDirectChat(directOnline), true);
  assert.equal(remote.clientSupportsDirectChat(legacyOnline), false);
  assert.equal(remote.resolveDefaultComposerTarget(directOnline), remote.REMOTE_AGENT_TAB_ID);
  assert.equal(remote.resolveDefaultComposerTarget(legacyOnline), "");
  assert.equal(remote.resolveDefaultComposerTarget(directOffline), "");
});

test("buildFollowUpContext preserves __agent__ target for direct-chat follow-ups", async (t) => {
  const { remote } = await loadConsoleModules(t);
  const client = {
    clientId: "c1",
    online: true,
    capabilities: ["direct-chat"],
    tabs: [],
  };
  const ctx = remote.buildFollowUpContext(
    {
      taskId: "rt_direct_1",
      resolvedConvId: "conversation_direct_01",
      resolvedTabId: "__agent__",
      input: { text: "Summarize recent news" },
    },
    client,
  );
  assert.equal(ctx.tabId, "__agent__");
  assert.equal(ctx.tabAutoBound, false);
  assert.equal(ctx.convMode, "id");
  assert.equal(ctx.convIdInput, "conversation_direct_01");
});

test("buildA2aCurlSend omits url when blank and includes contextId for multi-turn continuation", async (t) => {
  const { remote } = await loadConsoleModules(t);
  const directCurl = remote.buildA2aCurlSend(
    "https://demo.example/a2a",
    "ext:client-1",
    "",
    "Hello agent",
  );
  assert.match(directCurl, /"clientId": "ext:client-1"/);
  assert.doesNotMatch(directCurl, /"url":/);
  assert.doesNotMatch(directCurl, /"contextId":/);

  const withUrlCurl = remote.buildA2aCurlSend(
    "https://demo.example/a2a",
    "ext:client-1",
    "https://news.ycombinator.com",
    "Summarize",
  );
  assert.match(withUrlCurl, /"url": "https:\/\/news\.ycombinator\.com"/);

  const continueCurl = remote.buildA2aCurlSend(
    "https://demo.example/a2a",
    "ext:client-1",
    "https://news.ycombinator.com",
    "Follow up",
    "conversation_abc",
  );
  assert.match(continueCurl, /"contextId": "conversation_abc"/);
  // Combining url + contextId is rejected by A2A server, so url is omitted when contextId is set
  assert.doesNotMatch(continueCurl, /"url":/);
});

test("resolveComposerMode and describeAgentChatEmptyState stay consistent across direct, tab, url, legacy, and offline states", async (t) => {
  const { remote } = await loadConsoleModules(t);
  const modernOnline = {
    clientId: "c1",
    online: true,
    capabilities: ["direct-chat", "a2a-context"],
  };
  const legacyOnline = {
    clientId: "c2",
    online: true,
    capabilities: [],
  };
  const offlineClient = {
    clientId: "c3",
    online: false,
    capabilities: ["direct-chat"],
  };

  assert.equal(remote.resolveComposerMode(modernOnline, "agent.run", "__agent__"), "direct");
  assert.equal(remote.resolveComposerMode(modernOnline, "agent.run", ""), "tab");
  assert.equal(remote.resolveComposerMode(modernOnline, "tab.open_run", "__agent__"), "open_url");
  assert.equal(remote.resolveComposerMode(legacyOnline, "agent.run", "__agent__"), "tab");
  assert.equal(remote.resolveComposerMode(offlineClient, "agent.run", "__agent__"), "tab");

  const directEmpty = remote.describeAgentChatEmptyState(modernOnline, "direct");
  assert.equal(directEmpty.isLegacy, false);
  assert.match(directEmpty.hint, /无需预先打开网页/);

  const legacyEmpty = remote.describeAgentChatEmptyState(legacyOnline, "tab");
  assert.equal(legacyEmpty.isLegacy, true);
  assert.match(legacyEmpty.hint, /v0\.101\.10\+/);
  assert.doesNotMatch(legacyEmpty.hint, /无需预先打开网页/);

  const offlineEmpty = remote.describeAgentChatEmptyState(offlineClient, "tab");
  assert.equal(offlineEmpty.isLegacy, false);
  assert.match(offlineEmpty.title, /离线/);
});

test("appendTurnDelimitedText separates different message turns while keeping same-turn chunks contiguous", async (t) => {
  const { remote } = await loadConsoleModules(t);
  let acc = { text: "", messageId: "" };
  acc = remote.appendTurnDelimitedText(acc.text, acc.messageId, "User", "msg_1");
  acc = remote.appendTurnDelimitedText(acc.text, acc.messageId, " asks about Web3 news.", "msg_1");
  assert.equal(acc.text, "User asks about Web3 news.");

  acc = remote.appendTurnDelimitedText(acc.text, acc.messageId, "The", "msg_2");
  acc = remote.appendTurnDelimitedText(
    acc.text,
    acc.messageId,
    " search result was saved.",
    "msg_2",
  );
  assert.equal(acc.text, "User asks about Web3 news.\n\nThe search result was saved.");
});

test("applyStreamDeltaEvent deduplicates activity_changed + tool_dispatched + tool_committed and separates multi-turn thinking", async (t) => {
  const { remote } = await loadConsoleModules(t);
  remote.resetRemoteState();
  t.after(() => remote.resetRemoteState());

  // Turn 1 thinking
  remote.applyStreamDeltaEvent({
    kind: "thinking",
    text: "User",
    detail: { messageId: "msg_1" },
  });
  remote.applyStreamDeltaEvent({
    kind: "thinking",
    text: " asks about Web3 news.",
    detail: { messageId: "msg_1" },
  });

  // Activity changed without toolCallId, followed by tool_dispatched and tool_committed with toolCallId
  remote.applyStreamDeltaEvent({
    kind: "tool",
    text: "web_search_batch",
    detail: { phase: "tool", detail: "web_search_batch" },
  });
  remote.applyStreamDeltaEvent({
    kind: "tool",
    text: 'web_search_batch · {"queries":["web3"]}',
    detail: {
      event: "tool_dispatched",
      toolCallId: "call_1",
      toolName: "web_search_batch",
      argsSummary: '{"queries":["web3"]}',
    },
  });
  remote.applyStreamDeltaEvent({
    kind: "tool",
    detail: {
      event: "tool_committed",
      toolCallId: "call_1",
      toolName: "web_search_batch",
      ok: true,
      resultSummary: "3 results",
    },
  });

  // Two concurrent calls of the same tool name with distinct callIds must remain distinct rows
  remote.applyStreamDeltaEvent({
    kind: "tool",
    detail: {
      event: "tool_dispatched",
      toolCallId: "call_2a",
      toolName: "file_system",
      argsSummary: "path: a.txt",
    },
  });
  remote.applyStreamDeltaEvent({
    kind: "tool",
    detail: {
      event: "tool_dispatched",
      toolCallId: "call_2b",
      toolName: "file_system",
      argsSummary: "path: b.txt",
    },
  });
  remote.applyStreamDeltaEvent({
    kind: "tool",
    detail: {
      event: "tool_committed",
      toolCallId: "call_2a",
      toolName: "file_system",
      ok: true,
    },
  });

  // Turn 2 thinking
  remote.applyStreamDeltaEvent({
    kind: "thinking",
    text: "The result was saved.",
    detail: { messageId: "msg_2" },
  });

  const snap = remote.getRemoteStreamSnapshot();
  assert.equal(snap.reasoning, "User asks about Web3 news.\n\nThe result was saved.");
  const toolSteps = snap.steps.filter((s: { kind: string }) => s.kind === "tool");
  assert.equal(toolSteps.length, 3);
  assert.equal(toolSteps[0].callId, "call_1");
  assert.equal(toolSteps[0].status, "ok");
  assert.equal(toolSteps[0].detail, '{"queries":["web3"]}');
  assert.equal(toolSteps[1].callId, "call_2a");
  assert.equal(toolSteps[1].status, "ok");
  assert.equal(toolSteps[2].callId, "call_2b");
  assert.equal(toolSteps[2].status, "running");
});

test("resolveEffectiveDispatchTabId handles context-inherit for last, id, tabless direct-chat, and explicit targets", async (t) => {
  const { remote } = await loadConsoleModules(t);
  const directWithTabs = {
    clientId: "c1",
    online: true,
    capabilities: ["direct-chat"],
    tabs: [{ tabId: "42", activeConvId: "conv_bound" }],
  };
  const directNoTabs = {
    clientId: "c2",
    online: true,
    capabilities: ["direct-chat"],
    tabs: [],
  };

  assert.equal(remote.isContextInheritAvailable("last"), true);
  assert.equal(remote.isContextInheritAvailable("id"), true);
  assert.equal(remote.isContextInheritAvailable("new"), false);

  // convMode = last + contextInherit: omit tabId when browser tabs exist; use __agent__ when tabless
  assert.equal(
    remote.resolveEffectiveDispatchTabId(directWithTabs, {
      effectiveAction: "agent.run",
      convMode: "last",
      contextInherit: true,
      tabId: "__agent__",
    }),
    "",
  );
  assert.equal(
    remote.resolveEffectiveDispatchTabId(directNoTabs, {
      effectiveAction: "agent.run",
      convMode: "last",
      contextInherit: true,
      tabId: "",
    }),
    "__agent__",
  );

  // convMode = id + contextInherit: prefer uniquely linked tab, else fall back to default target
  assert.equal(
    remote.resolveEffectiveDispatchTabId(directWithTabs, {
      effectiveAction: "agent.run",
      convMode: "id",
      convId: "conv_bound",
      contextInherit: true,
      tabId: "",
    }),
    "42",
  );
  assert.equal(
    remote.resolveEffectiveDispatchTabId(directWithTabs, {
      effectiveAction: "agent.run",
      convMode: "id",
      convId: "conv_other",
      contextInherit: true,
      tabId: "",
    }),
    "__agent__",
  );

  // Explicit target (contextInherit = false) preserves explicit tabId; tab.open_run omits tabId
  assert.equal(
    remote.resolveEffectiveDispatchTabId(directWithTabs, {
      effectiveAction: "agent.run",
      convMode: "last",
      contextInherit: false,
      tabId: "42",
    }),
    "42",
  );
  assert.equal(
    remote.resolveEffectiveDispatchTabId(directWithTabs, {
      effectiveAction: "tab.open_run",
      convMode: "id",
      convId: "conv_bound",
      contextInherit: true,
      tabId: "42",
    }),
    "",
  );
});
