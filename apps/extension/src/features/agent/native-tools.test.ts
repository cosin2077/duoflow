import { createId, ToolCallSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { ToolRegistry } from "../tools/registry";
import { type NativeBrowserToolDependencies, registerNativeBrowserTools } from "./native-tools";

function dependencies(): NativeBrowserToolDependencies {
  return {
    cookies: {
      getAll: vi.fn(async () => []),
      set: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
    },
    notifications: { create: vi.fn(async (id) => id) },
    clipboard: { writeText: vi.fn(async () => undefined) },
    runtime: { getURL: (path) => `chrome-extension://test/${path}` },
  };
}

function call(registry: ToolRegistry, name: string, args: Record<string, unknown>) {
  const definition = registry.get(name)?.definition;
  if (!definition) throw new Error(`Missing tool ${name}`);
  return ToolCallSchema.parse({
    id: createId("tool"),
    runId: createId("run"),
    name,
    arguments: args,
    capability: definition.capability,
    definitionDigest: "0".repeat(64),
    status: "dispatched",
    idempotencyKey: crypto.randomUUID(),
    createdAt: 1,
    updatedAt: 1,
  });
}

async function execute(
  registry: ToolRegistry,
  name: string,
  args: Record<string, unknown>,
  options: { approvalGranted?: boolean; signal?: AbortSignal; site?: string } = {},
) {
  const tool = registry.get(name);
  if (!tool) throw new Error(`Missing tool ${name}`);
  return tool.execute(call(registry, name, args), {
    site: options.site ?? "https://example.test/article",
    ...(options.approvalGranted === undefined ? {} : { approvalGranted: options.approvalGranted }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
}

describe("native browser tools", () => {
  it("advertises the conservative cookie mutation risk while downgrading masked lists", () => {
    const registry = registerNativeBrowserTools(new ToolRegistry(), dependencies());
    const tool = registry.get("manage_cookies");
    if (!tool) throw new Error("Missing manage_cookies");

    expect(tool.definition.capability).toMatchObject({
      effect: "external-write",
      risk: "high",
      replay: "never",
    });
    expect(
      tool.classifyCapability?.(call(registry, "manage_cookies", { action: "list" })),
    ).toMatchObject({ effect: "read", risk: "low", replay: "safe" });
  });

  it("lists at most 100 cookies with masked values and reports the complete count", async () => {
    const native = dependencies();
    vi.mocked(native.cookies.getAll).mockResolvedValue(
      Array.from({ length: 101 }, (_, index) => ({
        name: `cookie-${index}`,
        value: "secret",
        domain: ".example.test",
        path: "/",
        session: index === 0,
        expirationDate: 2_000_000_000,
        httpOnly: true,
        secure: true,
      })),
    );
    const registry = registerNativeBrowserTools(new ToolRegistry(), native);

    const result = JSON.parse(
      (
        await execute(registry, "manage_cookies", {
          action: "list",
          domain: "example.test",
          name: "sid",
        })
      ).observation,
    );

    expect(native.cookies.getAll).toHaveBeenCalledWith({
      domain: "example.test",
      name: "sid",
    });
    expect(result).toMatchObject({ ok: true, action: "list", count: 101, truncated: true });
    expect(result.cookies).toHaveLength(100);
    expect(result.cookies[0]).toEqual({
      name: "cookie-0",
      value: "••••（6 字符）",
      domain: ".example.test",
      path: "/",
      expires: "（会话）",
      httpOnly: true,
      secure: true,
    });
  });

  it("reveals cookie values only after trusted approval", async () => {
    const native = dependencies();
    vi.mocked(native.cookies.getAll).mockResolvedValue([
      {
        name: "sid",
        value: "secret",
        domain: "example.test",
        path: "/",
        session: false,
        expirationDate: 2_000_000_000,
        httpOnly: true,
        secure: true,
      },
    ]);
    const registry = registerNativeBrowserTools(new ToolRegistry(), native);

    await expect(
      execute(registry, "manage_cookies", { action: "list", reveal: true }),
    ).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    const approved = JSON.parse(
      (
        await execute(
          registry,
          "manage_cookies",
          { action: "list", reveal: true },
          { approvalGranted: true },
        )
      ).observation,
    );
    expect(approved).toMatchObject({ ok: true, reveal: true });
    expect(approved.cookies[0].value).toBe("secret");
  });

  it("sets and deletes browser cookies with the full native attributes", async () => {
    const native = dependencies();
    const registry = registerNativeBrowserTools(new ToolRegistry(), native);

    await execute(
      registry,
      "manage_cookies",
      {
        action: "set",
        name: "sid",
        value: "secret",
        domain: ".example.test",
        path: "/account",
        expires: 2_000_000_000,
        httpOnly: true,
        secure: true,
      },
      { approvalGranted: true, site: "https://example.test/current" },
    );
    await execute(
      registry,
      "manage_cookies",
      { action: "delete", name: "sid", domain: ".example.test", path: "/account" },
      { approvalGranted: true },
    );

    expect(native.cookies.set).toHaveBeenCalledWith({
      url: "https://example.test/current",
      name: "sid",
      value: "secret",
      domain: ".example.test",
      path: "/account",
      expirationDate: 2_000_000_000,
      httpOnly: true,
      secure: true,
    });
    expect(native.cookies.remove).toHaveBeenCalledWith({
      url: "https://example.test/account",
      name: "sid",
    });
  });

  it("does not report a cookie set without a receipt as success or retryable", async () => {
    const native = dependencies();
    const registry = registerNativeBrowserTools(new ToolRegistry(), native);
    const result = await execute(
      registry,
      "manage_cookies",
      { action: "set", name: "sid", value: "fixture" },
      { approvalGranted: true },
    );
    expect(JSON.parse(result.observation)).toMatchObject({
      ok: false,
      completionUnknown: true,
      retryRecommended: false,
    });
    const tool = registry.get("manage_cookies");
    if (!tool) throw new Error("cookie tool missing");
    native.cookies.set = vi.fn(async () => ({ name: "sid" }));
    await tool.execute(
      call(registry, "manage_cookies", { action: "set", name: "sid", value: "fixture" }),
      { site: "https://example.test", approvalGranted: true, verifyWriteLease: async () => false },
    );
    expect(native.cookies.set).not.toHaveBeenCalled();
  });

  it("does not prompt or submit notifications when browser permission is denied", async () => {
    const native = dependencies();
    const notifications = {
      ...native.notifications,
      getPermissionLevel: async () => "denied" as const,
    };
    const registry = registerNativeBrowserTools(new ToolRegistry(), { ...native, notifications });
    const tool = registry.get("notify_user");
    if (!tool) throw new Error("missing notify_user");
    const result = JSON.parse(
      (
        await tool.execute(call(registry, "notify_user", { text: "完成" }), {
          site: "https://example.test",
        })
      ).observation,
    );
    expect(result).toMatchObject({ ok: false, code: "notification_permission_denied" });
    expect(native.notifications.create).not.toHaveBeenCalled();
  });

  it("uses stable notification IDs and the extension icon", async () => {
    const native = dependencies();
    const registry = registerNativeBrowserTools(new ToolRegistry(), native);
    const planned = call(registry, "notify_user", { text: "任务完成" });
    const tool = registry.get("notify_user");
    if (!tool) throw new Error("Missing notify_user");

    const result = JSON.parse(
      (await tool.execute(planned, { site: "https://example.test" })).observation,
    );

    expect(native.notifications.create).toHaveBeenCalledWith(
      `web-assist.tool:${planned.runId}:${planned.id}`,
      {
        type: "basic",
        iconUrl: "chrome-extension://test/icons/icon-128.png",
        title: "Web Assist",
        message: "任务完成",
        priority: 1,
      },
    );
    expect(result).toEqual({
      ok: true,
      notificationId: `web-assist.tool:${planned.runId}:${planned.id}`,
      status: "submitted",
      deliveryConfirmed: false,
      warning: "通知已提交，但系统未提供实际显示回执",
      title: "Web Assist",
      text: "任务完成",
    });
  });

  it("writes clipboard text independently of page focus and forwards cancellation", async () => {
    const native = dependencies();
    const registry = registerNativeBrowserTools(new ToolRegistry(), native);
    const signal = new AbortController().signal;

    const result = JSON.parse(
      (await execute(registry, "copy_text", { text: "完整内容" }, { signal })).observation,
    );

    expect(native.clipboard.writeText).toHaveBeenCalledWith("完整内容", signal);
    expect(result).toEqual({ ok: true, length: 4 });
  });

  it("keeps the baseline copy_text description without an explicit-request restriction", () => {
    const registry = registerNativeBrowserTools(new ToolRegistry(), dependencies());

    // 协调人决策：该描述保持与油猴基线一致，不额外限定使用场景。
    expect(registry.get("copy_text")?.definition.description).toBe(
      "把文本写入系统剪贴板，不依赖当前页面焦点或站点剪贴板策略",
    );
  });
});
