import { PRODUCT_NAME } from "@web-assist/brand";
import type { MemoryEntry, SettingsSnapshot } from "@web-assist/contracts";
import { expect, test } from "./fixtures/extension";
import { openOptionsCategory } from "./fixtures/options-navigation";
import { regionAcceptanceBackend, reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test.beforeEach(async ({ extension }) => {
  const check = await reserveRegionAcceptanceRunner(extension, regionAcceptanceBackend());
  await check();
});

test("manages old text and new Memory through real approvals, reload and active text", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(90_000);
  await extension.configureProvider(providerServer.primaryUrl);
  const base = await extension.rpc<SettingsSnapshot>("settings.get", {});
  await extension.rpc("settings.extensions.save", {
    settings: { ...base.extensions, globalMemory: "old fact\nretained fact" },
  });
  const receipts: Array<{
    record?: MemoryEntry;
    records?: MemoryEntry[];
    items?: MemoryEntry[];
    deleted?: boolean;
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
    const fact = results[0]?.records?.find((row: MemoryEntry) => row.title === "old fact");
    const command = (args: Record<string, unknown>) => ({ name: "manage_memory", args });
    if (step === 0) return command({ action: "list", scope: "global" });
    if (step === 1) {
      if (!fact) return { content: `Missing old fact: ${JSON.stringify(results)}` };
      return command({ action: "get", id: fact.id, scope: "global" });
    }
    const edit = (action: string, previous: number, extras: Record<string, unknown> = {}) =>
      command({
        action,
        id: results[previous].record.id,
        scope: "global",
        expected_revision: results[previous].record.revision,
        ...extras,
      });
    if (step === 2) return edit("update", 1, { content: "new fact" });
    if (step === 3) return edit("disable", 2);
    if (step === 4) return command({ action: "get", id: fact.id, scope: "global" });
    if (step === 5) return command({ action: "search", query: "new fact", includeInactive: true });
    if (step === 6) return edit("enable", 4);
    if (step === 7) return edit("delete", 6);
    if (step === 8)
      return command({
        action: "create",
        scope: "global",
        content: "fresh fact",
        title: "Created",
      });
    if (step === 9) return edit("disable", 8);
    if (step === 10) return edit("enable", 9);
    if (step === 11) return command({ action: "delete", scope: "global", contains: "fresh" });
    return { content: "记忆管理完成" };
  };
  try {
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("MEMORY_MANAGEMENT");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    for (let approval = 0; approval < 8; approval++) {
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
      if (approval === 1) {
        const saved = await extension.rpc<SettingsSnapshot>("settings.get", {});
        expect(saved.extensions.globalMemory).not.toContain("new fact");
        expect(saved.extensions.globalMemoryRecords).toContainEqual(
          expect.objectContaining({ content: "new fact", active: false }),
        );
      }
    }
    await expect(extension.page.getByText("记忆管理完成", { exact: true })).toBeVisible();
    expect(receipts).toHaveLength(12);
    expect(receipts[4]?.record).toMatchObject({ content: "new fact", active: false });
    expect(receipts[5]?.items).toContainEqual(
      expect.objectContaining({ preview: "new fact", active: false }),
    );
    expect(receipts[8]?.record).toMatchObject({ content: "fresh fact", revision: 1 });
    const saved = await extension.rpc<SettingsSnapshot>("settings.get", {});
    expect(saved.extensions.globalMemory).toBe("retained fact");
    expect(saved.extensions.globalMemoryRecords).toHaveLength(1);
    await extension.page.reload();
    const options = await extension.openExtensionPage("options.html");
    try {
      await openOptionsCategory(options, "自定义扩展");
      await expect(options.getByRole("textbox", { name: "全局长期记忆" })).toHaveValue(
        "retained fact",
      );
    } finally {
      await options.close();
    }
  } finally {
    delete providerServer.agentResponder;
  }
});

test("stale Memory drafts cannot revive another page's newer body and index", async ({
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
    const before = (await extension.rpc<SettingsSnapshot>("settings.get", {})).extensions;
    await stale.fill("stale memory draft");
    await older.getByRole("textbox", { name: "全局用户指令" }).focus();
    await expect(
      older.getByRole("status").filter({ hasText: "记忆已被其他页面修改，请重新读取后保存" }),
    ).toBeVisible();
    const after = (await extension.rpc<SettingsSnapshot>("settings.get", {})).extensions;
    expect(after.globalMemory).toBe(before.globalMemory);
    expect(after.globalMemoryRecords).toEqual(before.globalMemoryRecords);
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

test("excludes a disabled indexed Memory body from the next run after reload", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const base = await extension.rpc<SettingsSnapshot>("settings.get", {});
  await extension.rpc("settings.extensions.save", {
    settings: { ...base.extensions, globalMemory: "hidden runtime fact\nvisible runtime fact" },
  });
  const ready = await extension.rpc<SettingsSnapshot>("settings.get", {});
  const row = ready.extensions.globalMemoryRecords.find(
    (record) => record.content === "hidden runtime fact",
  );
  if (!row) throw new Error("Missing indexed Memory");
  let memoryContext: unknown[] = [];
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt === "MEMORY_DISABLE_FOR_NEXT_RUN") {
      if (!messages.some((message) => message.role === "tool"))
        return {
          name: "manage_memory",
          args: { action: "disable", scope: "global", id: row.id, expected_revision: row.revision },
        };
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
      .fill("MEMORY_DISABLE_FOR_NEXT_RUN");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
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
    expect(JSON.stringify(memoryContext)).not.toContain(row.id);
  } finally {
    delete providerServer.agentResponder;
  }
});
