import { PRODUCT_NAME } from "@web-assist/brand";
import { createId, ToolCallSchema, toolDefinitionDigest } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { ToolDispatcher } from "../tools/dispatcher";
import { GrantService } from "../tools/grants";
import { ToolRegistry } from "../tools/registry";
import { type NativeBrowserToolDependencies, registerNativeBrowserTools } from "./native-tools";

function dependencies(): NativeBrowserToolDependencies {
  return {
    cookies: {
      getAll: vi.fn(async () => []),
      set: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
    },
    notifications: { create: vi.fn(async (id) => id), clear: vi.fn(async () => false) },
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

  it("requires an explicit grant for sensitive cookie access in autonomous and full-access modes", async () => {
    const native = dependencies();
    const registry = registerNativeBrowserTools(new ToolRegistry(), native);
    const tool = registry.get("manage_cookies");
    if (!tool) throw new Error("Missing manage_cookies");
    const digest = await toolDefinitionDigest(tool.definition);
    const sensitiveCalls = [
      { action: "list", reveal: true },
      { action: "set", name: "fixture", value: "synthetic" },
      { action: "delete", name: "fixture" },
    ].map((arguments_) =>
      ToolCallSchema.parse({
        ...call(registry, "manage_cookies", arguments_),
        definitionDigest: digest,
      }),
    );
    const dispatcher = new ToolDispatcher(
      registry,
      new GrantService({
        get: async () => ({}),
        set: async () => undefined,
        remove: async () => undefined,
      }),
    );
    const context = {
      mode: "autonomous" as const,
      fullAccessEnabled: true,
      source: "user" as const,
      surface: "agent" as const,
      site: "https://example.test/article",
    };

    for (const cookieCall of sensitiveCalls) {
      expect(await dispatcher.requiresApproval(cookieCall, context)).toBe(true);
      await expect(dispatcher.dispatch(cookieCall, context)).resolves.toMatchObject({
        ok: false,
        error: { code: "APPROVAL_REQUIRED" },
      });
    }
    expect(native.cookies.getAll).not.toHaveBeenCalled();
    expect(native.cookies.set).not.toHaveBeenCalled();
    expect(native.cookies.remove).not.toHaveBeenCalled();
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

  it("does not submit a notification when the run stops while permission is pending", async () => {
    const native = dependencies();
    let resolvePermission: ((permission: "granted" | "denied") => void) | undefined;
    native.notifications.getPermissionLevel = vi.fn(
      () =>
        new Promise<"granted" | "denied">((resolve) => {
          resolvePermission = resolve;
        }),
    );
    const registry = registerNativeBrowserTools(new ToolRegistry(), native);
    const controller = new AbortController();
    const pending = execute(
      registry,
      "notify_user",
      { text: "完成" },
      { signal: controller.signal },
    );
    await vi.waitFor(() => expect(native.notifications.getPermissionLevel).toHaveBeenCalledOnce());

    controller.abort(new DOMException("Stopped", "AbortError"));
    resolvePermission?.("granted");

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(native.notifications.create).not.toHaveBeenCalled();
    expect(native.notifications.clear).not.toHaveBeenCalled();
  });

  it("clears a notification if the run stops while Chrome is creating it", async () => {
    const native = dependencies();
    let resolveCreate: ((notificationId: string) => void) | undefined;
    native.notifications.create = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    const registry = registerNativeBrowserTools(new ToolRegistry(), native);
    const controller = new AbortController();
    const pending = execute(
      registry,
      "notify_user",
      { text: "完成" },
      { signal: controller.signal },
    );
    await vi.waitFor(() => expect(native.notifications.create).toHaveBeenCalledOnce());
    const notificationId = vi.mocked(native.notifications.create).mock.calls[0]?.[0];
    expect(notificationId).toEqual(expect.any(String));

    controller.abort(new DOMException("Stopped", "AbortError"));
    resolveCreate?.(notificationId ?? "");

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(native.notifications.clear).toHaveBeenCalledWith(notificationId);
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
        title: PRODUCT_NAME,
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
      title: PRODUCT_NAME,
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
});
