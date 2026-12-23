import { createServer } from "node:http";
import { expect, test } from "./fixtures/extension";
import { reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test("delegates text, continues an interrupted external task and reads the artifact", async ({
  extension,
}) => {
  test.setTimeout(80000);
  const check = await reserveRegionAcceptanceRunner(extension, "playwright-live-mv3-production");
  await check();
  const received: Array<{ taskId?: string; contextId?: string; parts: { text: string }[] }> = [];
  let subscriptions = 0;
  let credentials = false;
  let origin = "";
  const server = createServer(async (req, res) => {
    credentials ||= Boolean(req.headers.authorization || req.headers.cookie);
    res.setHeader("content-type", "application/a2a+json");
    if (req.url === "/.well-known/agent-card.json") {
      res.end(
        JSON.stringify({
          capabilities: { streaming: true },
          name: "Research fixture",
          skills: [{ name: "Summarize" }],
          supportedInterfaces: [
            { url: origin + "/agent", protocolVersion: "1.0", protocolBinding: "HTTP+JSON" },
          ],
        }),
      );
      return;
    }
    if (req.url === "/agent/message:send") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const data = JSON.parse(body);
      received.push(data.message);
      res.end(
        JSON.stringify({
          task: {
            id: "research-1",
            contextId: "session-1",
            status:
              received.length === 1
                ? {
                    state: "TASK_STATE_INPUT_REQUIRED",
                    message: { parts: [{ text: "Which year?" }] },
                  }
                : { state: "TASK_STATE_WORKING" },
          },
        }),
      );
      return;
    }
    if (req.url === "/agent/tasks/research-1:subscribe") {
      subscriptions++;
      res.setHeader("content-type", "text/event-stream");
      res.write(
        'data: {"task":{"id":"research-1","status":{"state":"TASK_STATE_WORKING"}}}\r\n\r\n',
      );
      res.end(
        'data: {"statusUpdate":{"taskId":"research-1","status":{"state":"TASK_STATE_COMPLETED"}}}\n\n',
      );
      return;
    }
    if (req.url === "/agent/tasks/research-1") {
      res.end(
        JSON.stringify({
          id: "research-1",
          status: { state: "TASK_STATE_COMPLETED" },
          artifacts: [{ parts: [{ text: "Result for 2026" }] }],
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing address");
    origin = `http://127.0.0.1:${address.port}`;
    const panel = await extension.openExtensionPage("sidepanel.html");
    await panel.setViewportSize({ width: 320, height: 740 });
    await panel.getByRole("button", { name: "更多对话操作" }).click();
    await panel.getByRole("menuitem", { name: "任务", exact: true }).click();
    await panel.getByText("委派给外部 Agent", { exact: false }).click();
    await panel.getByLabel("Agent 来源").fill(origin);
    await panel.getByText("读取能力并连接").click();
    await expect(panel.getByText("Research fixture")).toBeVisible();
    await panel.getByLabel("委派指令").fill("Summarize");
    await panel.getByText("发送任务", { exact: true }).click();
    await expect(panel.getByText("Which year?")).toBeVisible();
    await panel.getByLabel("委派指令").fill("2026");
    await panel.getByText("提交补充").click();
    await expect(panel.getByText("Result for 2026")).toBeVisible();
    expect(subscriptions).toBe(1);
    expect(received).toHaveLength(2);
    expect(received[1]).toMatchObject({
      taskId: "research-1",
      contextId: "session-1",
      parts: [{ text: "2026" }],
    });
    expect(credentials).toBe(false);
    await panel.screenshot({ path: test.info().outputPath("external.png") });
    await panel.getByRole("button", { name: "断开", exact: true }).click();
    await expect(panel.getByLabel("Agent 来源")).toBeVisible();
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
