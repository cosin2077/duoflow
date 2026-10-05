import type { ExtensionHarness } from "./fixtures/extension";
import { expect, test } from "./fixtures/extension";

async function readNetwork(extension: ExtensionHarness, prompt: string) {
  await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill(prompt);
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(async () =>
      (await extension.toolCalls("network_log")).some(
        (call) =>
          call.status === "committed" && call.observation?.includes("network-fixture-response"),
      ),
    )
    .toBe(true);
  return (
    (await extension.toolCalls("network_log")).find((call) =>
      call.observation?.includes("network-fixture-response"),
    )?.observation ?? ""
  );
}

test("observes parsing-time fetch/XHR/WS/SSE under CSP and keeps a streamed page response usable", async ({
  extension,
  providerServer,
}) => {
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "NETWORK_OBSERVER_READ") return undefined;
    return messages.some(({ role }) => role === "tool")
      ? { content: "Network fixture read completed" }
      : { name: "network_log", args: { limit: 100, mask: false } };
  };
  try {
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.page.goto(`${providerServer.primaryUrl}/network-early`);
    await expect
      .poll(() => extension.page.evaluate(() => Reflect.get(window, "networkFixture")))
      .toMatchObject({ earlyDone: true, socketDone: true, sseDone: true });
    await extension.page.getByRole("button", { name: "Trigger network and DOM" }).click();
    await expect
      .poll(() =>
        extension.page.evaluate(() => Reflect.get(window, "networkFixture")?.fetchReturned),
      )
      .toBe(true);
    await expect(extension.page.getByText("network-dom-result", { exact: true })).toBeVisible();
    await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
    const observation = await readNetwork(extension, "NETWORK_OBSERVER_READ");
    const result = JSON.parse(observation) as {
      entries: Array<{
        type: string;
        phase?: string;
        url?: string;
        summary?: string;
        direction?: string;
      }>;
    };
    expect(result.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "fetch",
          phase: "request",
          url: expect.stringContaining("network-data"),
        }),
        expect.objectContaining({
          type: "fetch",
          phase: "response",
          summary: expect.stringContaining("network-fixture-response"),
        }),
        expect.objectContaining({ type: "xhr", phase: "response" }),
        expect.objectContaining({
          type: "xhr",
          phase: "error",
          url: expect.stringContaining("network-open"),
        }),
        expect.objectContaining({
          type: "fetch",
          phase: "response",
          url: expect.stringContaining("network-malformed"),
          summary: "[incomplete JSON omitted]",
        }),
        expect.objectContaining({
          type: "ws",
          phase: "message",
          direction: "out",
          summary: "network-ws-out",
        }),
        expect.objectContaining({
          type: "ws",
          phase: "message",
          direction: "in",
          summary: expect.stringContaining("network-ws-in"),
        }),
        expect.objectContaining({
          type: "sse",
          phase: "message",
          summary: expect.stringContaining("network-sse-message"),
        }),
        expect.objectContaining({ type: "click" }),
        expect.objectContaining({
          type: "dom",
          summary: expect.stringContaining("network-dom-result"),
        }),
      ]),
    );
    expect(observation).not.toMatch(
      /fixture-(?:query|header|body|response|ws|sse|incomplete)-secret/,
    );
    const manifest = await (await extension.worker()).evaluate(() => chrome.runtime.getManifest());
    expect(manifest.content_scripts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          world: "MAIN",
          run_at: "document_start",
          js: expect.arrayContaining(["content-scripts/network-capture.js"]),
        }),
      ]),
    );
  } finally {
    delete providerServer.agentResponder;
  }
});
