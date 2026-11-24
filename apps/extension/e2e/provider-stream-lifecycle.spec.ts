import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";

test("cancels the actual provider HTTP stream after DONE while preserving the final answer", async ({
  extension,
  providerServer,
}) => {
  const initialCloses = providerServer.earlyStreamCloses;
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("STREAM_DONE_KEEP_OPEN");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByText("流结束文本已保留", { exact: true })).toBeVisible();
  await expect.poll(async () => (await extension.runStatuses()).includes("completed")).toBe(true);
  await expect.poll(() => providerServer.earlyStreamCloses).toBe(initialCloses + 1);
  expect(providerServer.requests.get("STREAM_DONE_KEEP_OPEN")).toBe(1);
});

test("preserves partial output, fails native stream errors and dispatches no buffered tool", async ({
  extension,
  providerServer,
}) => {
  const initialCloses = providerServer.earlyStreamCloses;
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("STREAM_NATIVE_ERROR");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByText("连接失败前的正文已保留", { exact: true })).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("failed");
  expect(await extension.toolCalls("page_snapshot")).toEqual([]);
  expect(providerServer.requestCount("STREAM_NATIVE_ERROR")).toBe(1);
  await expect.poll(() => providerServer.earlyStreamCloses).toBe(initialCloses + 1);
});

test("retains the real final SSE payload without a trailing newline", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("STREAM_EOF_FINAL");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByText("最终正文🙂已保留", { exact: true })).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
  expect(providerServer.requestCount("STREAM_EOF_FINAL")).toBe(1);
});

test("accepts padded DONE and metadata and closes the actual HTTP stream", async ({
  extension,
  providerServer,
}) => {
  const initialCloses = providerServer.earlyStreamCloses;
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("STREAM_PADDED_DONE");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByText("带空白结束标记已处理", { exact: true })).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
  await expect.poll(() => providerServer.earlyStreamCloses).toBe(initialCloses + 1);
});

test("does not replay or dispatch interrupted tool-only generation", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("STREAM_TOOL_INTERRUPTED");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect.poll(() => extension.runStatuses()).toContain("failed");
  expect(await extension.toolCalls("page_snapshot")).toEqual([]);
  expect(providerServer.requestCount("STREAM_TOOL_INTERRUPTED")).toBe(1);
});

for (const kind of ["anthropic", "gemini"] as const) {
  test(`fails real ${kind} in-stream errors without replaying partial output`, async ({
    extension,
    providerServer,
  }) => {
    const prompt = kind === "anthropic" ? "STREAM_ANTHROPIC_ERROR" : "STREAM_GEMINI_ERROR";
    await extension.rpc("settings.provider.save", {
      profile: {
        id: "e2e",
        name: "E2E native provider",
        kind,
        baseUrl: `${providerServer.primaryUrl}/v1`,
        model: "e2e-agent",
        apiKey: "e2e-local-key",
      },
    });
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect(extension.page.getByText("原生流失败前正文", { exact: true })).toBeVisible();
    await expect.poll(() => extension.runStatuses()).toContain("failed");
    expect(providerServer.requestCount(prompt)).toBe(1);
    await expect.poll(() => providerServer.streamCloses.get(prompt)).toBe(1);
  });
}

test("settles Anthropic message_stop and cancels a server-kept-open HTTP body", async ({
  extension,
  providerServer,
}) => {
  await extension.rpc("settings.provider.save", {
    profile: {
      id: "e2e",
      name: "E2E native provider",
      kind: "anthropic",
      baseUrl: `${providerServer.primaryUrl}/v1`,
      model: "e2e-agent",
      apiKey: "e2e-local-key",
    },
  });
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("STREAM_ANTHROPIC_STOP");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByText("原生流正常结束", { exact: true })).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
  expect(providerServer.requestCount("STREAM_ANTHROPIC_STOP")).toBe(1);
  await expect.poll(() => providerServer.streamCloses.get("STREAM_ANTHROPIC_STOP")).toBe(1);
});

test("keeps the configured budget and session when a legacy provider explicitly rejects the new field", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.rpc("settings.provider.save", {
    profile: {
      id: "e2e",
      name: "Legacy test provider",
      kind: "openai-compatible",
      baseUrl: `${providerServer.primaryUrl}/v1`,
      model: "e2e-agent",
      apiKey: "e2e-local-key",
      maxOutputTokens: 12345,
    },
  });
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("OUTPUT_LEGACY_PARAMETER");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByText("旧协议输出预算已保留", { exact: true })).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
  const attempts = providerServer.outputParameterAttempts.filter(
    (attempt) => attempt.prompt === "OUTPUT_LEGACY_PARAMETER",
  );
  expect(attempts.map((attempt) => attempt.parameter)).toEqual([
    "max_completion_tokens",
    "max_tokens",
  ]);
  expect(attempts.map((attempt) => attempt.value)).toEqual([12345, 12345]);
  expect(attempts[0]?.session).toBeTruthy();
  expect(attempts[1]?.session).toBe(attempts[0]?.session);
});

test("never retries context recovery after an actual tool parameter fragment", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("CONTEXT_AFTER_TOOL_FRAGMENT");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect.poll(() => extension.runStatuses()).toContain("failed");
  expect(await extension.toolCalls("page_snapshot")).toEqual([]);
  expect(providerServer.requestCount("CONTEXT_AFTER_TOOL_FRAGMENT")).toBe(1);
});

for (const { successful, restart } of [
  { successful: true, restart: false },
  { successful: false, restart: false },
  { successful: true, restart: true },
]) {
  test(`persists automatic overflow summary with successful=${successful} restart=${restart} before a main retry`, async ({
    extension,
    providerServer,
  }) => {
    const oldResult = "独立历史结果".repeat(600);
    let summaryRequests = 0;
    providerServer.agentResponder = ({ prompt, messages }) => {
      if (String(messages[0]?.content).startsWith("你是对话摘要助手")) {
        summaryRequests++;
        return {
          content: successful
            ? "1. 用户的最终目标与偏好：核对页面。\n2. 关键技术概念与使用的工具：HTTP。\n3. 涉及的页面与操作：当前页。\n4. 错误与修复：上下文溢出。\n5. 已解决的问题与进行中的排查：历史已归纳。\n6. 所有用户消息：由程序保留。\n7. 待办任务：完成最新请求。\n8. 当前工作：继续核对。\n9. 可选的下一步：验证。"
            : "",
        };
      }
      if (prompt === "AUTO_CONTEXT_HISTORY") return { content: oldResult };
      if (prompt === "AUTO_CONTEXT_RECOVER" || prompt === "AUTO_CONTEXT_WORKER")
        return { content: "自动摘要后完成最新请求" };
      return undefined;
    };
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const composer = extension.page.getByRole("combobox", { name: "给 Agent 的指令" });
    await composer.fill("AUTO_CONTEXT_HISTORY");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect.poll(() => extension.runStatuses()).toContain("completed");
    const prompt = restart
      ? "AUTO_CONTEXT_WORKER"
      : successful
        ? "AUTO_CONTEXT_RECOVER"
        : "AUTO_CONTEXT_FAIL";
    if (restart) {
      await extension.enableAutomaticRecovery();
      providerServer.holdNextSummary = true;
    }
    await composer.fill(prompt);
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    if (restart) {
      await expect.poll(() => providerServer.heldSummaries).toBe(1);
      await extension.reload();
      await extension.page.reload();
      await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    }
    await expect
      .poll(async () =>
        (await extension.runStatuses()).includes(successful ? "completed" : "failed"),
      )
      .toBe(true);
    if (successful)
      await expect(
        extension.page.getByText("自动摘要后完成最新请求", { exact: true }),
      ).toBeVisible();
    else
      await expect(
        extension.page.getByText("历史压缩未完成，已保留完整历史；可在任务结束后重试。", {
          exact: true,
        }),
      ).toBeVisible();
    expect(summaryRequests).toBeGreaterThan(0);
    const attempts = providerServer.contextRecoveryRequests.filter(
      (attempt) => attempt.prompt === prompt,
    );
    expect(attempts.map((attempt) => attempt.summarized)).toEqual(
      successful ? [false, true] : [false, false],
    );
    if (successful) expect(attempts[1]?.contentChars).toBeLessThan(attempts[0]?.contentChars ?? 0);
    const stored = await extension.messages();
    expect(stored.some((message) => message.content === oldResult)).toBe(true);
    expect(stored.some((message) => message.content === prompt)).toBe(true);
  });
}

test("continues once after failed soft compaction when the complete request is inside the hard budget", async ({
  extension,
  providerServer,
}) => {
  let summaryCalls = 0;
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (String(messages[0]?.content).startsWith("你是对话摘要助手")) {
      summaryCalls++;
      return { content: "" };
    }
    if (prompt === "BUDGET_PROBE") return { content: "baseline ready" };
    if (prompt.startsWith("BUDGET_SOFT:")) return { content: "硬预算内请求正常完成" };
    return undefined;
  };
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  const composer = extension.page.getByRole("combobox", { name: "给 Agent 的指令" });
  await composer.fill("BUDGET_PROBE");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByText("baseline ready", { exact: true })).toBeVisible();
  const runs = await extension.rpc<Array<{ id: string }>>("run.list", {});
  const run = runs[0];
  if (!run) throw new Error("Probe run missing");
  const snapshot = await extension.rpc<{ usageContext?: { tokens?: number } }>("agent.get", {
    runId: run.id,
  });
  const baseline = snapshot.usageContext?.tokens;
  if (baseline === undefined) throw new Error("Complete request estimate missing");
  const contextWindow = Math.max(16384, Math.ceil((baseline + 4000) / 0.7));
  await extension.rpc("settings.provider.save", {
    profile: {
      id: "e2e",
      name: "Soft gate fixture",
      kind: "openai-compatible",
      baseUrl: `${providerServer.primaryUrl}/v1`,
      model: "e2e-agent",
      apiKey: "e2e-local-key",
      contextWindow,
    },
  });
  const prompt = `BUDGET_SOFT:${"文".repeat(4000)}`;
  await composer.fill(prompt);
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByText("硬预算内请求正常完成", { exact: true })).toBeVisible();
  expect(summaryCalls).toBeGreaterThan(0);
  expect(providerServer.requestCount(prompt)).toBe(1);
  await expect(
    extension.page.getByText("历史压缩未完成，已保留完整历史；可在任务结束后重试。", {
      exact: true,
    }),
  ).toBeVisible();
  expect((await extension.messages()).some((message) => message.content === prompt)).toBe(true);
});

test("settles and cancels an unfinished capped HTTP error without replaying or leaking headers", async ({
  extension,
  providerServer,
}) => {
  const secret = "fixture-http-header-secret";
  await extension.rpc("settings.provider.save", {
    profile: {
      id: "e2e",
      name: "HTTP error test provider",
      kind: "openai-compatible",
      baseUrl: `${providerServer.primaryUrl}/v1`,
      model: "e2e-agent",
      apiKey: "e2e-local-key",
      customHeaders: { "x-fixture-secret": secret },
    },
  });
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("HTTP_ERROR_KEEP_OPEN");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect.poll(() => extension.runStatuses()).toContain("failed");
  await expect.poll(() => providerServer.streamCloses.get("HTTP_ERROR_KEEP_OPEN")).toBe(1);
  expect(providerServer.requestCount("HTTP_ERROR_KEEP_OPEN")).toBe(1);
  expect(await extension.toolCalls("page_snapshot")).toEqual([]);
  const messages = await extension.messages();
  expect(
    messages.some(
      ({ content }) => content.includes("HTTP 401") && content.includes("fixture HTTP error"),
    ),
  ).toBe(true);
  expect(JSON.stringify(messages)).not.toContain(secret);
});
