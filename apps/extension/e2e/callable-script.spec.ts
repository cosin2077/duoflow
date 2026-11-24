import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { openOptionsCategory } from "./fixtures/options-navigation";
import { regionAcceptanceBackend, reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test.beforeEach(async ({ extension }) => {
  const check = await reserveRegionAcceptanceRunner(extension, regionAcceptanceBackend());
  await check();
});

function toolResult(content: unknown): Record<string, unknown> {
  if (typeof content !== "string") return {};
  try {
    const value = JSON.parse(content) as Record<string, unknown>;
    if (value.__wa_message && typeof value.payload === "string")
      return JSON.parse(value.payload) as Record<string, unknown>;
    return value;
  } catch {
    return {};
  }
}

test("creates, reads and calls a saved function in one run with version-bound approvals", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  await extension.configureProvider(providerServer.primaryUrl);
  const receipts: Record<string, unknown>[] = [];
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "CALLABLE_SAME_RUN") return undefined;
    const toolMessages = messages.filter(({ role }) => role === "tool");
    const rawResults = toolMessages.map(({ content }) => JSON.parse(String(content)));
    const results = toolMessages.map(({ content }) => toolResult(content));
    receipts.splice(0, receipts.length, ...rawResults);
    if (results.length === 0)
      return {
        name: "manage_scripts",
        args: {
          action: "create",
          hook: {
            type: "callable",
            name: "检查任务",
            description: "返回明确任务状态",
            scope: "global",
            executionWorld: "USER_SCRIPT",
            parameters: {
              type: "object",
              properties: { jobId: { type: "string", minLength: 1 } },
              required: ["jobId"],
              additionalProperties: false,
            },
            source:
              "async (args, {runtime,signal}) => { document.body.dataset.callableJob = args.jobId; return {jobId:args.jobId,status:'done',kind:runtime.kind,aborted:signal.aborted}; }",
          },
        },
      };
    const rawHook = results[0]?.hook;
    const hook =
      rawHook && typeof rawHook === "object"
        ? (rawHook as { id?: unknown; revision?: unknown })
        : undefined;
    if (results.length === 1) {
      if (!hook || typeof hook.id !== "string")
        return { error: "Created script result is missing" };
      return { name: "manage_scripts", args: { action: "get", id: hook.id } };
    }
    if (results.length === 2) {
      if (!hook || typeof hook.id !== "string" || typeof hook.revision !== "number")
        return { error: "Created script revision is missing" };
      return {
        name: "call_script",
        args: { id: hook.id, expectedRevision: hook.revision, args: { jobId: "job-1" } },
      };
    }
    return { content: "函数调用完成" };
  };
  try {
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("CALLABLE_SAME_RUN");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect(extension.page.getByRole("button", { name: "批准并继续" })).toBeVisible();
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    await expect
      .poll(async () =>
        (await extension.toolCalls("manage_scripts")).some(({ status }) => status === "committed"),
      )
      .toBe(true);
    await expect(extension.page.getByRole("button", { name: "批准并继续" })).toBeVisible();
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    await expect
      .poll(() => extension.toolCalls("call_script"))
      .toContainEqual(
        expect.objectContaining({
          status: "committed",
          observation: expect.stringContaining('"status":"done"'),
        }),
      );
    await expect(extension.page.getByText("函数调用完成", { exact: true })).toBeVisible();
    await expect(extension.page.locator("body")).toHaveAttribute("data-callable-job", "job-1");
    expect(receipts[2]).toMatchObject({
      __wa_message: { trust: "untrusted", source: "page", tool: "call_script" },
    });
    expect(JSON.parse(String(receipts[2]?.payload))).toMatchObject({
      ok: true,
      result: {
        jobId: "job-1",
        status: "done",
        kind: "web-assist-callable-script",
        aborted: false,
      },
    });
    await extension.page.reload();
    await expect(extension.page.locator("body")).not.toHaveAttribute("data-callable-job", /.+/u);
  } finally {
    delete providerServer.agentResponder;
  }
});

test("rejects a saved function changed while its old approval is pending", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  await extension.configureProvider(providerServer.primaryUrl);
  const now = Date.now();
  const hook = {
    id: "hook_stale_callable",
    type: "callable",
    name: "旧版本检查",
    description: "检查版本",
    scope: "global",
    triggers: [],
    parameters: { type: "object", properties: {}, additionalProperties: false },
    source: "async () => { document.body.dataset.staleCallable='old'; return {status:'old'}; }",
    executionWorld: "USER_SCRIPT",
    enabled: true,
    revision: 1,
    createdAt: now,
    updatedAt: now,
  };
  await extension.rpc("settings.lifecycle-hooks.save", { hooks: [hook] });
  providerServer.agentResponder = ({ prompt }) =>
    prompt === "CALLABLE_STALE"
      ? providerServer.requestCount("CALLABLE_STALE") > 1
        ? { content: "已检查版本变化" }
        : { name: "call_script", args: { id: hook.id, expectedRevision: 1 } }
      : undefined;
  try {
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("CALLABLE_STALE");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect(extension.page.getByRole("button", { name: "批准并继续" })).toBeVisible();
    await extension.rpc("settings.lifecycle-hooks.save", {
      hooks: [
        {
          ...hook,
          revision: 2,
          source: "async()=>{document.body.dataset.staleCallable='new';return {status:'new'}}",
          updatedAt: Date.now(),
        },
      ],
    });
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    await expect
      .poll(() => extension.toolCalls("call_script"))
      .toContainEqual(
        expect.objectContaining({ status: "failed", observation: expect.stringContaining("版本") }),
      );
    await expect(extension.page.getByText("已检查版本变化", { exact: true })).toBeVisible();
    await expect(extension.page.locator("body")).not.toHaveAttribute("data-stale-callable", /.+/u);
  } finally {
    delete providerServer.agentResponder;
  }
});

test("keeps nested tools independently approved and bound to the calling conversation", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  await extension.configureProvider(providerServer.primaryUrl);
  const hook = {
    id: "hook_nested_callable",
    type: "callable",
    name: "嵌套工作区检查",
    description: "读取本次工作区",
    scope: "global",
    triggers: [],
    parameters: { type: "object", properties: {}, additionalProperties: false },
    source:
      "async (_args,{callTool})=>{const result=await callTool('file_system',{action:'info'});document.body.dataset.nestedCallable=JSON.stringify(result);return result;}",
    executionWorld: "USER_SCRIPT",
    allowedToolNames: ["file_system"],
    enabled: true,
    revision: 1,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  await extension.rpc("settings.lifecycle-hooks.save", { hooks: [hook] });
  providerServer.agentResponder = ({ prompt, messages }) =>
    prompt === "CALLABLE_NESTED"
      ? messages.some(({ role }) => role === "tool")
        ? { content: "嵌套检查完成" }
        : { name: "call_script", args: { id: hook.id, expectedRevision: 1 } }
      : undefined;
  try {
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("CALLABLE_NESTED");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect(extension.page.getByRole("button", { name: "批准并继续" })).toBeVisible();
    const runs = await extension.rpc<
      Array<{ id: string; conversationId: string; target?: { tabId: number } }>
    >("run.list", {});
    const owner = runs.at(-1);
    if (!owner) throw new Error("missing parent run");
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    const nestedApproval = extension.page.locator("[data-web-assist-hook-approval]");
    await expect(nestedApproval).toHaveAttribute("data-state", "pending");
    await expect(extension.page.locator("body")).not.toHaveAttribute("data-nested-callable", /.+/u);
    await expect
      .poll(() =>
        extension.page.evaluate(() =>
          document.activeElement?.matches("[data-web-assist-hook-approval]"),
        ),
      )
      .toBe(true);
    await extension.page.keyboard.press("Tab");
    await extension.page.keyboard.press("Enter");
    await expect(extension.page.getByText("嵌套检查完成", { exact: true })).toBeVisible();
    const value = await extension.page.locator("body").getAttribute("data-nested-callable");
    expect(value).toContain(owner.conversationId);
    await expect
      .poll(() => extension.toolCalls("call_script"))
      .toContainEqual(expect.objectContaining({ status: "committed" }));
  } finally {
    delete providerServer.agentResponder;
  }
});

test("edits and persists callable metadata without adding lifecycle triggers", async ({
  extension,
}) => {
  const options = await extension.openExtensionPage("options.html");
  try {
    await openOptionsCategory(options, "自定义扩展");
    const editor = options.locator(".wa-lifecycle-hooks");
    await editor.getByRole("button", { name: "新建脚本" }).click();
    await editor.getByRole("radio", { name: "Agent 按需调用" }).check();
    await expect(editor.getByText("生命周期触发器", { exact: true })).not.toBeVisible();
    await editor.getByRole("textbox", { name: "脚本名称" }).fill("编辑器检查函数");
    await editor.getByRole("textbox", { name: "函数说明" }).fill("返回任务检查结果");
    await editor.getByRole("textbox", { name: "可调用函数参数 JSON Schema" }).fill(
      JSON.stringify({
        type: "object",
        properties: { jobId: { type: "string" } },
        required: ["jobId"],
        additionalProperties: false,
      }),
    );
    await editor
      .getByRole("textbox", { name: "完整函数源码" })
      .fill("async ({jobId}, {runtime}) => ({jobId,kind:runtime.kind})");
    await editor.getByRole("button", { name: "保存脚本", exact: true }).click();
    await editor.getByRole("button", { name: "确认保存", exact: true }).click();
    await expect(editor.getByText("编辑器检查函数", { exact: true }).first()).toBeVisible();
    const saved = await extension.rpc<
      Array<{
        name: string;
        type?: string;
        triggers: string[];
        description?: string;
        parameters?: { required: string[] };
      }>
    >("settings.lifecycle-hooks.load", {});
    expect(saved).toContainEqual(
      expect.objectContaining({
        name: "编辑器检查函数",
        type: "callable",
        triggers: [],
        description: "返回任务检查结果",
        parameters: expect.objectContaining({ required: ["jobId"] }),
      }),
    );
    await options.reload();
    await openOptionsCategory(options, "自定义扩展");
    const row = options.locator(".wa-hook-row").filter({ hasText: "编辑器检查函数" });
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    await expect(options.getByRole("radio", { name: "Agent 按需调用" })).toBeChecked();
    await expect(options.getByRole("textbox", { name: "函数说明" })).toHaveValue(
      "返回任务检查结果",
    );
  } finally {
    await options.close();
  }
});

for (const ending of ["timeout", "stop"] as const) {
  test(`cancels a cooperative callable on ${ending} without a late page write`, async ({
    extension,
    providerServer,
  }) => {
    await extension.enableUserScripts();
    await extension.enableEnhancedControl();
    await extension.configureProvider(providerServer.primaryUrl);
    const hook = {
      id: `hook_${ending}_callable`,
      type: "callable",
      name: "中止检查",
      description: "等待后写入标记",
      scope: "global",
      triggers: [],
      parameters: { type: "object", properties: {}, additionalProperties: false },
      source:
        "async (_args,{runtime})=>{document.body.dataset.cancelCallableStarted='yes';await runtime.sleep(3000);document.body.dataset.cancelCallableLate='yes';return {ok:true};}",
      executionWorld: "USER_SCRIPT",
      enabled: true,
      revision: 1,
      options: {
        timeoutMs: ending === "timeout" ? 300 : 10000,
        debounceMs: 200,
        maxRunsPerDocument: 100,
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await extension.rpc("settings.lifecycle-hooks.save", { hooks: [hook] });
    providerServer.agentResponder = ({ prompt }) =>
      prompt === `CALLABLE_CANCEL_${ending}`
        ? providerServer.requestCount(prompt) > 1
          ? { content: "中止检查结束" }
          : { name: "call_script", args: { id: hook.id, expectedRevision: 1 } }
        : undefined;
    try {
      await extension.page.goto(`${providerServer.primaryUrl}/basic`);
      await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
      await extension.page
        .getByRole("combobox", { name: "给 Agent 的指令" })
        .fill(`CALLABLE_CANCEL_${ending}`);
      await extension.page.getByRole("button", { name: "发送指令" }).click();
      await expect(extension.page.getByRole("button", { name: "批准并继续" })).toBeVisible();
      await extension.page.getByRole("button", { name: "批准并继续" }).click();
      await expect(extension.page.locator("body")).toHaveAttribute(
        "data-cancel-callable-started",
        "yes",
      );
      if (ending === "stop") {
        await extension.page.getByRole("button", { name: "停止任务" }).click();
        await extension.page
          .getByRole("alertdialog", { name: "停止当前任务？" })
          .getByRole("button", { name: "确认停止" })
          .click();
      }
      await expect
        .poll(() => extension.toolCalls("call_script"))
        .toContainEqual(
          expect.objectContaining({ status: ending === "timeout" ? "failed" : "uncertain" }),
        );
      if (ending === "stop") await expect.poll(() => extension.runStatuses()).toContain("aborted");
      // A business condition proves the wait passed while the cancelled script had no late write.
      await expect
        .poll(() => extension.page.evaluate(() => performance.now()), { timeout: 5000 })
        .toBeGreaterThan(3500);
      await expect(extension.page.locator("body")).not.toHaveAttribute(
        "data-cancel-callable-late",
        /.+/u,
      );
    } finally {
      delete providerServer.agentResponder;
    }
  });
}
