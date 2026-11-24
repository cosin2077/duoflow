import { PRODUCT_NAME } from "@web-assist/brand";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/extension";
import { reserveRegionAcceptanceRunner } from "./fixtures/region-runner";
import { stopExtensionWorkerWithoutNavigating } from "./fixtures/worker-lifecycle";

test.beforeEach(async ({ extension }) => {
  const path = process.env.WEB_ASSIST_E2E_EXTENSION_PATH ?? "";
  const backend = path.endsWith("chrome-mv3-dev")
    ? "playwright-live-wxt-dev"
    : "playwright-production-mv3";
  const check = await reserveRegionAcceptanceRunner(extension, backend);
  await check();
});

function unwrapToolResult(value: unknown): Record<string, unknown> {
  if (typeof value !== "string") return {};
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    return typeof parsed.payload === "string" ? unwrapToolResult(parsed.payload) : parsed;
  } catch {
    return {};
  }
}

async function sendPrompt(page: Page, prompt: string) {
  await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
  await page.getByRole("button", { name: "发送指令" }).click();
}

test("deep research refuses a full-access FileSystem write outside its task directory", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const settings = await extension.rpc<{ agent: Record<string, unknown> }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: {
      ...settings.agent,
      executionMode: "autonomous",
      defaultConversationExecutionMode: "autonomous",
      fullAccessEnabled: true,
    },
  });
  const prompt = "RESEARCH_SCOPE_WRITE";
  providerServer.agentResponder = ({ messages }) => {
    const userIndex = messages.findLastIndex(
      (message) => message.role === "user" && message.content === prompt,
    );
    if (userIndex < 0) return undefined;
    const results = messages.slice(userIndex + 1).filter((message) => message.role === "tool");
    if (results.length === 0)
      return {
        name: "file_system",
        args: { action: "write", path: "outputs/outside.md", content: "must not persist" },
      };
    return { content: "RESEARCH_SCOPE_WRITE completed" };
  };
  try {
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await sendPrompt(extension.page, `/research ${prompt}`);
    await expect(
      extension.page.getByText("RESEARCH_SCOPE_WRITE completed", { exact: true }),
    ).toBeVisible();
    await expect(extension.page.locator(".wa-approval-prompt:visible")).toHaveCount(0);
    const call = (await extension.toolCalls("file_system"))[0];
    expect(call?.status).toBe("failed");
    expect(JSON.stringify(await extension.messages())).toContain("深度研究模式");
  } finally {
    delete providerServer.agentResponder;
  }
});

test("externalizes a large result and lets the model read the same FileSystem fileRef", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const settings = await extension.rpc<{ agent: Record<string, unknown> }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: {
      ...settings.agent,
      executionMode: "autonomous",
      defaultConversationExecutionMode: "autonomous",
      fullAccessEnabled: true,
    },
  });
  const prompt = "TOOL_RESULT_FILE_REF_ROUNDTRIP";
  const storedValue = "tool-result-fixture-".repeat(1_000);
  providerServer.agentResponder = ({ messages }) => {
    const userIndex = messages.findLastIndex(
      (message) => message.role === "user" && message.content === prompt,
    );
    if (userIndex < 0) return undefined;
    const results = messages.slice(userIndex + 1).filter((message) => message.role === "tool");
    if (results.length === 0)
      return { name: "var_save", args: { name: "large_result_fixture", value: storedValue } };
    if (results.length === 1) return { name: "var_load", args: { name: "large_result_fixture" } };
    if (results.length === 2) {
      const receipt = unwrapToolResult(results[1]?.content);
      const fileRef = typeof receipt.fileRef === "string" ? receipt.fileRef : "";
      if (!fileRef) return { content: "TOOL_RESULT_FILE_REF_MISSING" };
      return {
        name: "file_system",
        args: { action: "read", fileRef, maxChars: 30_000, maxOutputTokens: 8_000 },
      };
    }
    return { content: "TOOL_RESULT_FILE_REF_READ_OK" };
  };
  try {
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await sendPrompt(extension.page, prompt);
    await expect
      .poll(async () =>
        (await extension.toolCalls("var_save")).find((call) => call.status === "committed"),
      )
      .toBeDefined();
    await expect
      .poll(async () =>
        (await extension.toolCalls("var_load")).find((call) => call.status === "committed"),
      )
      .toBeDefined();
    const resultCall = (await extension.toolCalls("var_load")).find(
      (call) => call.status === "committed",
    );
    const resultReceipt = JSON.parse(resultCall?.observation ?? "{}") as {
      fileRef?: string;
    };
    expect(resultReceipt).toMatchObject({
      resultType: "file",
      saved: true,
      fileRef: expect.any(String),
    });
    await expect
      .poll(async () =>
        (await extension.toolCalls("file_system")).some((call) => call.status === "committed"),
      )
      .toBe(true);
    await expect(
      extension.page.getByText("TOOL_RESULT_FILE_REF_READ_OK", { exact: true }),
    ).toBeVisible();
    const readCall = (await extension.toolCalls("file_system")).find(
      (call) => call.status === "committed",
    );
    expect(readCall?.observation).toContain(storedValue);

    const restartPrompt = "TOOL_RESULT_FILE_REF_AFTER_WORKER_RESTART";
    const fileRef = resultReceipt.fileRef;
    if (!fileRef) throw new Error("Externalized result did not include a fileRef");
    providerServer.agentResponder = ({ messages }) => {
      const userIndex = messages.findLastIndex(
        (message) => message.role === "user" && message.content === restartPrompt,
      );
      if (userIndex < 0) return undefined;
      const results = messages.slice(userIndex + 1).filter((message) => message.role === "tool");
      if (results.length === 0)
        return {
          name: "file_system",
          args: { action: "read", fileRef, maxChars: 30_000, maxOutputTokens: 8_000 },
        };
      return { content: "TOOL_RESULT_FILE_REF_AFTER_WORKER_RESTART_OK" };
    };
    await stopExtensionWorkerWithoutNavigating(extension);
    await sendPrompt(extension.page, restartPrompt);
    await expect(
      extension.page.getByText("TOOL_RESULT_FILE_REF_AFTER_WORKER_RESTART_OK", { exact: true }),
    ).toBeVisible();
    const callsAfterRestart = await extension.toolCalls("file_system");
    expect(callsAfterRestart.at(-1)?.observation).toContain(storedValue);
  } finally {
    delete providerServer.agentResponder;
  }
});

test("a repeated trusted Enter cannot approve the next tool request", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const prompt = "APPROVAL_REPEAT_KEY";
  providerServer.agentResponder = ({ messages }) => {
    const userIndex = messages.findLastIndex(
      (message) => message.role === "user" && message.content === prompt,
    );
    if (userIndex < 0) return undefined;
    const results = messages.slice(userIndex + 1).filter((message) => message.role === "tool");
    return results.length === 0
      ? { name: "create_file", args: { filename: "approval-repeat.txt", content: "fixture" } }
      : { content: "APPROVAL_REPEAT_KEY completed" };
  };
  try {
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await sendPrompt(extension.page, prompt);
    await expect(extension.page.locator(".wa-approval-prompt:visible")).toBeVisible();

    const promptCard = extension.page.locator(".wa-approval-prompt:visible");
    await expect(promptCard.locator(".wa-approval-action")).toBeVisible();
    await extension.page.screenshot({ path: testInfo.outputPath("approval-card.png") });
    await extension.page.setViewportSize({ width: 400, height: 640 });
    await expect
      .poll(async () => (await extension.page.locator(".wa-page-panel").boundingBox())?.x)
      .toBeLessThanOrEqual(1);
    await expect(promptCard.getByRole("button", { name: "批准并继续" })).toBeVisible();
    await extension.page.screenshot({ path: testInfo.outputPath("approval-card-400.png") });
    const detailsSummary = promptCard.getByText("技术信息", { exact: true });
    const approve = promptCard.getByRole("button", { name: "批准并继续", exact: true });
    await detailsSummary.focus();
    await extension.page.keyboard.down("Enter");
    await approve.focus();
    await extension.page.keyboard.down("Enter");
    await extension.page.keyboard.up("Enter");

    await expect
      .poll(async () => (await extension.toolCalls("create_file"))[0]?.status)
      .toBe("planned");
    await promptCard.getByRole("button", { name: "拒绝", exact: true }).click();
    await expect(
      extension.page.getByText("APPROVAL_REPEAT_KEY completed", { exact: true }),
    ).toBeVisible();
  } finally {
    delete providerServer.agentResponder;
  }
});
