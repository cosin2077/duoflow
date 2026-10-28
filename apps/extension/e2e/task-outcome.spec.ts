import { createHash } from "node:crypto";
import { expect, test } from "./fixtures/extension";
import { selectOption } from "./fixtures/select-option";

test("keeps model-completed work failed until independent page evidence exists", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = ({ prompt }) =>
    prompt === "OUTCOME_FALSE_COMPLETED" ? { content: "任务已成功完成" } : undefined;
  try {
    const page = extension.page;
    await page.getByRole("button", { name: "打开 Web Assist" }).click();
    await page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("OUTCOME_FALSE_COMPLETED");
    await page.getByRole("button", { name: "发送指令" }).click();
    await expect(page.getByText("任务已成功完成", { exact: true })).toBeVisible();
    await page.locator(".wa-task-verification summary").click();
    await page.getByRole("button", { name: "核验结果", exact: true }).click();
    await expect(page.locator(".wa-task-verification [role=status]")).toContainText(
      "未指定验收条件",
    );
    await page.getByLabel("预期文字", { exact: true }).fill("业务记录已提交");
    await page.getByRole("button", { name: "添加条件", exact: true }).click();
    await page.getByRole("button", { name: "核验结果", exact: true }).click();
    await expect(page.locator(".wa-task-verification [role=status]")).toContainText("条件未通过");
    expect(await extension.runStatuses()).toContain("completed");
    await page.evaluate(() => {
      const receipt = document.createElement("p");
      receipt.textContent = "业务记录已提交";
      document.body.append(receipt);
    });
    await page.getByRole("button", { name: "核验结果", exact: true }).click();
    await expect(page.locator(".wa-task-verification [role=status]")).toContainText("条件已通过");
    await page.reload();
    await page.getByRole("button", { name: "打开 Web Assist" }).click();
    await page.locator(".wa-task-verification summary").click();
    await expect(page.locator(".wa-task-verification li")).toContainText("业务记录已提交");
  } finally {
    delete providerServer.agentResponder;
  }
});

test("verifies actual created file bytes under the current conversation instead of the tool claim", async ({
  extension,
  providerServer,
}) => {
  const content = "independent file bytes",
    sha256 = createHash("sha256").update(content).digest("hex");
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "OUTCOME_FILE") return undefined;
    return messages.some((message) => message.role === "tool")
      ? { content: "文件已生成" }
      : { name: "create_file", args: { filename: "outcome.txt", content } };
  };
  try {
    const page = extension.page;
    await page.getByRole("button", { name: "打开 Web Assist" }).click();
    await page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("OUTCOME_FILE");
    await page.getByRole("button", { name: "发送指令" }).click();
    await page.getByRole("button", { name: "批准并继续", exact: true }).click();
    await expect(page.getByText("文件已生成", { exact: true })).toBeVisible();
    const committed = (await extension.toolCalls("create_file")).filter(
      (call) => call.status === "committed",
    );
    expect(committed).toHaveLength(1);
    const created = JSON.parse(committed[0]?.observation ?? "null") as {
      file?: { path?: string };
    } | null;
    expect(created?.file?.path).toMatch(/^outputs\/.+-outcome\.txt$/u);
    await page.locator(".wa-task-verification summary").click();
    await selectOption(page.getByLabel("验收方式", { exact: true }), "file_sha256");
    await page.getByLabel("当前会话文件路径", { exact: true }).fill(created?.file?.path ?? "");
    await page.getByLabel("预期SHA-256", { exact: true }).fill(sha256);
    await page.getByRole("button", { name: "添加条件", exact: true }).click();
    await page.getByRole("button", { name: "核验结果", exact: true }).click();
    await expect(page.locator(".wa-task-verification [role=status]")).toContainText(
      "完整原件哈希匹配",
    );
    await page.getByRole("button", { name: "删除验收条件 1", exact: true }).click();
    await page.getByLabel("预期SHA-256", { exact: true }).fill("0".repeat(64));
    await page.getByRole("button", { name: "添加条件", exact: true }).click();
    await page.getByRole("button", { name: "核验结果", exact: true }).click();
    await expect(page.locator(".wa-task-verification [role=status]")).toContainText(
      "完整原件哈希不匹配",
    );
  } finally {
    delete providerServer.agentResponder;
  }
});
