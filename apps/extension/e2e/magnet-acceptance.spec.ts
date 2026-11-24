import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { startMagnetServer } from "./fixtures/magnet-server";

test("uses the live extension and real Server for successful indexes, failures and recovery", async ({
  extension,
  providerServer,
}) => {
  const server = await startMagnetServer();
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (!prompt.startsWith("MAGNET_ACCEPTANCE_")) return undefined;
    const index = messages.findLastIndex(
      (message) => message.role === "user" && message.content === prompt,
    );
    if (messages.slice(index + 1).some((message) => message.role === "tool"))
      return { content: `完成 ${prompt}` };
    return {
      name: "search_magnet",
      args: { keyword: prompt.slice("MAGNET_ACCEPTANCE_".length), sites: "all", limit: 1 },
    };
  };
  try {
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.configureServer(server.url, "synthetic-magnet-token");
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    for (const [position, keyword] of [
      "Fixture",
      "HTTP_502",
      "TRUNCATED",
      "REDIRECT_PRIVATE",
      "Recovered",
    ].entries()) {
      const prompt = `MAGNET_ACCEPTANCE_${keyword}`;
      await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
      await extension.page.getByRole("button", { name: "发送指令" }).click();
      await expect
        .poll(async () =>
          (await extension.toolCalls("search_magnet")).filter((call) => call.observation),
        )
        .toHaveLength(position + 1);
      const calls = (await extension.toolCalls("search_magnet")).filter((call) => call.observation);
      const observation = calls.find(
        (call) => call.observation && JSON.parse(call.observation).keyword === keyword,
      )?.observation;
      if (!observation) throw new Error("Magnet tool receipt missing");
      const result = JSON.parse(observation) as {
        ok: boolean;
        found: Array<{
          ok: boolean;
          error?: string;
          items?: Array<{ title: string; sizeMB?: number; magnet?: string }>;
        }>;
      };
      const succeeded = keyword === "Fixture" || keyword === "Recovered";
      expect(result.ok, observation).toBe(succeeded);
      expect(result.found).toHaveLength(3);
      for (const site of result.found) {
        expect(site.ok).toBe(succeeded);
        if (succeeded)
          expect(site.items).toEqual([
            expect.objectContaining({
              title: `${keyword} release`,
              sizeMB: 1024,
              magnet: "magnet:?xt=urn:btih:FIXTURE",
            }),
          ]);
        else expect(site.error).toBeTruthy();
      }
      await expect(extension.page.getByText(`完成 ${prompt}`, { exact: true })).toBeVisible();
    }
    const screenshot = test.info().outputPath("magnet-server-failure-recovery.png");
    await extension.page.screenshot({ path: screenshot });
    await test.info().attach("magnet-server-failure-recovery", { path: screenshot });
  } finally {
    delete providerServer.agentResponder;
    await server.stop();
  }
});
