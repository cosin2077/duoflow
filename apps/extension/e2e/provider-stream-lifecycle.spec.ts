import { expect, test } from "./fixtures/extension";

test("cancels the actual provider HTTP stream after DONE while preserving the final answer", async ({
  extension,
  providerServer,
}) => {
  const initialCloses = providerServer.earlyStreamCloses;
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page
    .getByRole("textbox", { name: "给 Agent 的指令" })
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
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page
    .getByRole("textbox", { name: "给 Agent 的指令" })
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
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("STREAM_EOF_FINAL");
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
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("STREAM_PADDED_DONE");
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
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page
    .getByRole("textbox", { name: "给 Agent 的指令" })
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
    await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
    await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill(prompt);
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
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page
    .getByRole("textbox", { name: "给 Agent 的指令" })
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
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page
    .getByRole("textbox", { name: "给 Agent 的指令" })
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
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page
    .getByRole("textbox", { name: "给 Agent 的指令" })
    .fill("CONTEXT_AFTER_TOOL_FRAGMENT");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect.poll(() => extension.runStatuses()).toContain("failed");
  expect(await extension.toolCalls("page_snapshot")).toEqual([]);
  expect(providerServer.requestCount("CONTEXT_AFTER_TOOL_FRAGMENT")).toBe(1);
});
