import { PRODUCT_NAME } from "@duoflow/brand";
import type { MemoryEntry, SettingsSnapshot } from "@duoflow/contracts";
import { expect, test } from "./fixtures/extension";
import { openOptionsCategory } from "./fixtures/options-navigation";
import { regionAcceptanceBackend, reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test.beforeEach(async ({ extension }) => {
  const check = await reserveRegionAcceptanceRunner(extension, regionAcceptanceBackend());
  await check();
});

test("manages structured Memory through real approvals, reload, and active context", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(90_000);
  await extension.configureProvider(providerServer.primaryUrl);
  const receipts: Array<{
    record?: MemoryEntry;
    records?: MemoryEntry[];
    items?: MemoryEntry[];
    deleted?: boolean | number;
    ok?: boolean;
  }> = [];
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "MEMORY_MANAGEMENT") return undefined;
    const results = messages
      .filter((message) => message.role === "tool")
      .map((message) => {
        const envelope = JSON.parse(String(message.content));
        return envelope.__wa_message && typeof envelope.payload === "string"
          ? JSON.parse(envelope.payload)
          : envelope;
      });
    receipts.splice(0, receipts.length, ...results);
    const step = results.length;
    const command = (args: Record<string, unknown>) => ({ name: "manage_memory", args });
    if (step === 0) {
      return command({
        action: "create",
        scope: "global",
        title: "Created",
        content: "old fact",
      });
    }
    const createdId = results[0]?.record?.id;
    const edit = (action: string, previous: number, extras: Record<string, unknown> = {}) =>
      command({
        action,
        id: results[previous].record.id,
        scope: "global",
        expected_revision: results[previous].record.revision,
        ...extras,
      });
    if (step === 1) return command({ action: "list", scope: "global" });
    if (step === 2) return command({ action: "get", id: createdId, scope: "global" });
    if (step === 3) return edit("update", 2, { content: "new fact" });
    if (step === 4) return edit("disable", 3);
    if (step === 5) return command({ action: "get", id: createdId, scope: "global" });
    if (step === 6) return command({ action: "search", query: "new fact", includeInactive: true });
    if (step === 7) return edit("enable", 5);
    if (step === 8) return edit("delete", 7);
    return { content: "记忆管理完成" };
  };
  try {
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("MEMORY_MANAGEMENT");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    for (let approval = 0; approval < 5; approval++) {
      const approve = extension.page.getByRole("button", { name: "批准并继续" });
      await expect(approve, `approval ${approval}`)
        .toBeVisible()
        .catch((error) => {
          throw new Error(`${String(error)}; receipts=${JSON.stringify(receipts)}`);
        });
      await approve.click();
      await expect
        .poll(
          async () =>
            (await extension.toolCalls("manage_memory")).filter(
              (call) => call.approvalGrantId && call.status === "committed",
            ).length,
        )
        .toBe(approval + 1);
    }
    await expect(extension.page.getByText("记忆管理完成", { exact: true })).toBeVisible();
    expect(receipts).toHaveLength(9);
    expect(receipts[5]?.record).toMatchObject({ content: "new fact", active: false });
    expect(receipts[6]?.items).toContainEqual(
      expect.objectContaining({ content: "new fact", active: false }),
    );
    expect(receipts[8]).toMatchObject({ ok: true, deleted: true });
  } finally {
    delete providerServer.agentResponder;
  }
});

test("stale Extensions drafts cannot overwrite another page's newer manual memory", async ({
  extension,
}) => {
  const base = await extension.rpc<SettingsSnapshot>("settings.get", {});
  await extension.rpc("settings.extensions.save", {
    settings: { ...base.extensions, globalMemory: "original memory" },
  });
  const older = await extension.openExtensionPage("options.html");
  const current = await extension.openExtensionPage("options.html");
  try {
    await openOptionsCategory(older, "自定义扩展");
    await openOptionsCategory(current, "自定义扩展");
    const stale = older.getByRole("textbox", { name: "全局长期记忆" });
    await expect(stale).toHaveValue("original memory");
    await stale.focus();
    await current.getByRole("textbox", { name: "全局长期记忆" }).fill("new authoritative memory");
    await current.getByRole("textbox", { name: "全局用户指令" }).focus();
    await expect
      .poll(
        async () =>
          (await extension.rpc<SettingsSnapshot>("settings.get", {})).extensions.globalMemory,
      )
      .toBe("new authoritative memory");
    await stale.fill("stale memory draft");
    await older.getByRole("textbox", { name: "全局用户指令" }).focus();
    await expect(
      older.getByRole("status").filter({ hasText: "扩展配置已被其他页面修改，请重新读取后保存" }),
    ).toBeVisible();
    const after = (await extension.rpc<SettingsSnapshot>("settings.get", {})).extensions;
    expect(after.globalMemory).toBe("new authoritative memory");
    await older.reload();
    await openOptionsCategory(older, "自定义扩展");
    await expect(older.getByRole("textbox", { name: "全局长期记忆" })).toHaveValue(
      "new authoritative memory",
    );
  } finally {
    await current.close();
    await older.close();
  }
});

test("excludes a disabled structured Memory from the next run after reload", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  let hiddenId = "";
  let memoryContext: unknown[] = [];
  providerServer.agentResponder = ({ prompt, messages }) => {
    const results = messages
      .filter((message) => message.role === "tool")
      .map((message) => {
        const envelope = JSON.parse(String(message.content));
        return envelope.__wa_message && typeof envelope.payload === "string"
          ? JSON.parse(envelope.payload)
          : envelope;
      });
    if (prompt === "MEMORY_SEED_AND_DISABLE") {
      if (results.length === 0) {
        return {
          name: "manage_memory",
          args: { action: "create", scope: "global", content: "hidden runtime fact" },
        };
      }
      if (results.length === 1) {
        hiddenId = String(results[0]?.record?.id ?? "");
        return {
          name: "manage_memory",
          args: { action: "create", scope: "global", content: "visible runtime fact" },
        };
      }
      if (results.length === 2) {
        return {
          name: "manage_memory",
          args: {
            action: "disable",
            scope: "global",
            id: hiddenId,
            expected_revision: results[0].record.revision,
          },
        };
      }
      return { content: "记忆已停用" };
    }
    if (prompt !== "MEMORY_CHECK_NEXT_RUN") return undefined;
    memoryContext = messages.flatMap((message) => {
      if (typeof message.content !== "string") return [];
      try {
        const parsed = JSON.parse(message.content);
        return parsed.__wa_message?.source === "memory" ? [parsed.payload] : [];
      } catch {
        return [];
      }
    });
    return { content: "上下文检查完成" };
  };
  try {
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("MEMORY_SEED_AND_DISABLE");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    for (let approval = 0; approval < 3; approval++) {
      const approve = extension.page.getByRole("button", { name: "批准并继续" });
      await expect(approve).toBeVisible();
      await approve.click();
      await expect
        .poll(
          async () =>
            (await extension.toolCalls("manage_memory")).filter(
              (call) => call.approvalGrantId && call.status === "committed",
            ).length,
        )
        .toBe(approval + 1);
    }
    await expect(extension.page.getByText("记忆已停用", { exact: true })).toBeVisible();
    await extension.page.reload();
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("MEMORY_CHECK_NEXT_RUN");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect(extension.page.getByText("上下文检查完成", { exact: true })).toBeVisible();
    expect(JSON.stringify(memoryContext)).toContain("visible runtime fact");
    expect(JSON.stringify(memoryContext)).not.toContain("hidden runtime fact");
    expect(JSON.stringify(memoryContext)).not.toContain(hiddenId);
  } finally {
    delete providerServer.agentResponder;
  }
});
