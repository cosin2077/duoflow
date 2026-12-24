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
