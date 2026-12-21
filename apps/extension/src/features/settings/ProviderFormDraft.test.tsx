import "@testing-library/jest-dom/vitest";

import { AgentBehaviorSettingsSchema, ProviderProfileSchema } from "@duoflow/contracts";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderForm } from "./ProviderForm";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const profile = ProviderProfileSchema.parse({
  id: "primary",
  name: "主模型",
  kind: "openai-compatible",
  baseUrl: "https://provider.example/v1",
  model: "old-model",
  apiKey: "synthetic-saved-key",
});

function renderForm(
  overrides: Partial<ComponentProps<typeof ProviderForm>> = {},
  initiallyEmpty = false,
) {
  const props: ComponentProps<typeof ProviderForm> = {
    ...(initiallyEmpty ? {} : { profile }),
    agent: AgentBehaviorSettingsSchema.parse({}),
    onSave: vi.fn(),
    onTest: vi.fn(async () => ({ latencyMs: 12 })),
    onAgentChange: vi.fn(),
    search: { provider: "tavily", apiKey: "", endpoint: "" },
    onSearchSave: vi.fn(),
    onConversationCount: vi.fn(async () => 0),
    ...overrides,
  };
  const view = render(<ProviderForm {...props} />);
  return {
    ...view,
    props,
    update: (next: Partial<ComponentProps<typeof ProviderForm>>) => {
      Object.assign(props, next);
      view.rerender(<ProviderForm {...props} />);
    },
  };
}

function input(label: string, value: string) {
  fireEvent.input(screen.getByLabelText(label), { target: { value } });
}

function flushAutoSave() {
  act(() => vi.advanceTimersByTime(500));
}

describe("ProviderForm draft synchronization", () => {
  it("shows normalized AnySearch key counts and tests with the runtime rotation path", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response("expired", { status: 401 }))
      .mockResolvedValueOnce(Response.json({ data: { results: [] } }));
    vi.stubGlobal("fetch", fetch);
    const onSearchSave = vi.fn();
    renderForm({
      search: { provider: "anysearch", apiKey: "", endpoint: "" },
      onSearchSave,
    });

    const keys = screen.getByLabelText("搜索 API Key");
    fireEvent.change(keys, { target: { value: "first，first\n, second;" } });
    expect(screen.getByText("已识别 2 个 Key · 忽略 2 个空项 · 去重 1 项")).toBeInTheDocument();
    fireEvent.blur(keys);
    expect(onSearchSave).toHaveBeenLastCalledWith({
      provider: "anysearch",
      apiKey: "first，first\n, second;",
      apiKeys: {
        anysearch: "first，first\n, second;",
      },
      endpoint: "",
    });

    fireEvent.click(screen.getByRole("button", { name: "测试搜索" }));
    await screen.findByText(/^搜索可用/);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(
      fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get("authorization")),
    ).toEqual(["Bearer first", "Bearer second"]);
  });

  it("disables AnySearch testing when no non-empty key remains", () => {
    renderForm({ search: { provider: "anysearch", apiKey: " , ， ;\n", endpoint: "" } });
    const feedback = document.querySelector(".wa-search-key-feedback");
    expect(feedback).toHaveTextContent("未识别有效 Key");
    expect(feedback).toHaveTextContent("忽略 5 个空项");
    expect(screen.getByRole("button", { name: "测试搜索" })).toBeDisabled();
  });

  it("shows the parsed key summary for valid AnySearch keys", () => {
    renderForm({ search: { provider: "anysearch", apiKey: "one,two", endpoint: "" } }, false);
    const feedback = document.querySelector(".wa-search-key-feedback");
    expect(feedback).toBeVisible();
    expect(feedback).toHaveTextContent("已识别 2 个 Key");
  });

  it("preserves later typing when an earlier save returns and synchronizes untouched fields", () => {
    vi.useFakeTimers();
    const onSave = vi.fn();
    const form = renderForm({ onSave });
    input("主模型", "saved-model");
    flushAutoSave();
    const saved = onSave.mock.calls[0]?.[0];
    expect(saved).toMatchObject({ model: "saved-model", visionModel: "" });

    input("视觉模型（可选）", "v");
    input("主模型", "later-model");
    input("API Key", "synthetic-new-key");
    form.update({ profile: { ...saved, translationModel: "external-translation" } });

    expect(screen.getByLabelText("视觉模型（可选）")).toHaveValue("v");
    expect(screen.getByLabelText("主模型")).toHaveValue("later-model");
    expect(screen.getByLabelText("API Key")).toHaveValue("synthetic-new-key");
    expect(screen.getByLabelText("翻译模型（可选）")).toHaveValue("external-translation");
    input("视觉模型（可选）", "vision-model");
    flushAutoSave();
    expect(onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({
        model: "later-model",
        visionModel: "vision-model",
        apiKey: "synthetic-new-key",
      }),
      undefined,
    );
  });

  it("preserves typing after the first save creates the primary profile", () => {
    vi.useFakeTimers();
    const onSave = vi.fn();
    const form = renderForm({ onSave }, true);
    input("API Base", "https://provider.example/v1");
    input("主模型", "saved-model");
    input("API Key", "synthetic-first-key");
    flushAutoSave();
    const saved = onSave.mock.calls[0]?.[0];
    expect(saved).toMatchObject({ id: "primary", model: "saved-model" });

    input("视觉模型（可选）", "v");
    form.update({ profile: saved });

    expect(screen.getByLabelText("视觉模型（可选）")).toHaveValue("v");
    expect(screen.getByLabelText("API Key")).toHaveValue("synthetic-first-key");
  });

  it("fully rolls back drafts and clears a queued save on an explicit reset", () => {
    vi.useFakeTimers();
    const onSave = vi.fn();
    const form = renderForm({ onSave, resetSignal: 0 });
    input("主模型", "discarded-model");
    input("API Key", "synthetic-draft-key");
    form.update({ resetSignal: 1 });

    expect(screen.getByLabelText("主模型")).toHaveValue("old-model");
    expect(screen.getByLabelText("API Key")).toHaveValue("");
    flushAutoSave();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("fully resets drafts when switching to another profile", () => {
    vi.useFakeTimers();
    const onSave = vi.fn();
    const form = renderForm({ onSave });
    input("主模型", "discarded-model");
    input("API Key", "synthetic-draft-key");
    form.update({ profile: { ...profile, id: "other", model: "other-model" } });

    expect(screen.getByLabelText("主模型")).toHaveValue("other-model");
    expect(screen.getByLabelText("API Key")).toHaveValue("");
    flushAutoSave();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("accepts external field changes after a local save has been acknowledged", () => {
    vi.useFakeTimers();
    const onSave = vi.fn();
    const form = renderForm({ onSave });
    input("主模型", "site-model");
    flushAutoSave();
    const saved = onSave.mock.calls[0]?.[0];
    form.update({ profile: saved });
    expect(screen.getByLabelText("主模型")).toHaveValue("site-model");
    form.update({ profile: { ...saved, model: "global-model" } });
    expect(screen.getByLabelText("主模型")).toHaveValue("global-model");
    expect(screen.getByLabelText("API Key")).toHaveValue("");
  });

  it("recognizes acknowledged Headers despite JSON whitespace and key order differences", () => {
    vi.useFakeTimers();
    const onSave = vi.fn();
    const form = renderForm({ onSave });
    input("LLM 自定义 Headers", '{"x-second":"2","x-first":"1"}');
    flushAutoSave();
    const saved = onSave.mock.calls[0]?.[0];
    expect(saved).toMatchObject({ customHeaders: { "x-first": "1", "x-second": "2" } });
    form.update({ profile: saved });
    form.update({
      profile: { ...saved, customHeaders: { "x-first": "1", "x-second": "2" } },
    });
    form.update({ profile: { ...saved, customHeaders: { "x-external": "updated" } } });
    expect(screen.getByLabelText("LLM 自定义 Headers")).toHaveValue(
      JSON.stringify({ "x-external": "updated" }, null, 2),
    );
  });

  it("does not restore the old key from a queued save after clearing is acknowledged", async () => {
    vi.useFakeTimers();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    let resolveSave: (() => void) | undefined;
    const onSave = vi.fn<ComponentProps<typeof ProviderForm>["onSave"]>(
      () =>
        new Promise<void>((resolve) => {
          resolveSave = resolve;
        }),
    );
    const form = renderForm({ onSave });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "清除 API Key" }));
    });
    flushAutoSave();
    const saved = onSave.mock.calls[0]?.[0];
    if (!saved) throw new Error("Missing clear save");
    expect(saved.apiKey).toBeUndefined();
    expect(onSave).toHaveBeenLastCalledWith(saved, { clearApiKey: true });

    input("视觉模型（可选）", "vision-model");
    form.update({ profile: saved });
    await act(async () => resolveSave?.());
    flushAutoSave();

    expect(onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({ visionModel: "vision-model", apiKey: undefined }),
      undefined,
    );
    expect(screen.getByLabelText("API Key")).toHaveValue("");
    expect(screen.getByLabelText("API Key")).toHaveAttribute("placeholder", "未配置");
  });

  it("keeps the clear intent while optimistic props arrive before persistence", async () => {
    vi.useFakeTimers();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const onSave = vi.fn<ComponentProps<typeof ProviderForm>["onSave"]>(
      () => new Promise<void>(() => {}),
    );
    const form = renderForm({ onSave });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "清除 API Key" }));
    });
    flushAutoSave();
    const optimistic = onSave.mock.calls[0]?.[0];
    if (!optimistic) throw new Error("Missing optimistic clear save");
    form.update({ profile: optimistic });
    input("视觉模型（可选）", "vision-model");
    flushAutoSave();
    expect(onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({ visionModel: "vision-model", apiKey: undefined }),
      { clearApiKey: true },
    );
  });
});

describe("ProviderForm custom Headers validation", () => {
  it("flags malformed JSON while typing", () => {
    vi.useFakeTimers();
    const onSave = vi.fn();
    renderForm({ onSave }, false);
    const headers = screen.getByLabelText("LLM 自定义 Headers");
    expect(headers).toHaveAttribute("aria-invalid", "false");

    input("LLM 自定义 Headers", "{ bad json");
    expect(headers).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("有效的 JSON 字符串对象");
    // The half-typed draft must not be persisted either.
    flushAutoSave();
    expect(onSave).not.toHaveBeenCalled();

    input("LLM 自定义 Headers", '{"x-org":"org_1"}');
    expect(headers).toHaveAttribute("aria-invalid", "false");
    expect(screen.queryByRole("alert")).toBeNull();
    flushAutoSave();
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({ customHeaders: { "x-org": "org_1" } });
  });

  it("rejects a JSON array and treats an empty box as no headers", () => {
    vi.useFakeTimers();
    renderForm();
    const headers = screen.getByLabelText("LLM 自定义 Headers");

    input("LLM 自定义 Headers", '["x-org"]');
    expect(headers).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("必须是一个 JSON 对象");

    input("LLM 自定义 Headers", "");
    expect(headers).toHaveAttribute("aria-invalid", "false");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks confirmation before a cross-origin preset clears an existing API key", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    const onSave = vi.fn();
    renderForm({ onSave });

    const deepseek = screen.getByRole("button", { name: "DeepSeek" });
    fireEvent.click(deepseek);
    await waitFor(() => expect(confirmSpy).toHaveBeenCalledOnce());

    expect(screen.getByLabelText("主模型")).toHaveValue("old-model");
    expect(screen.getByLabelText("API Base")).toHaveValue("https://provider.example/v1");
    expect(onSave).not.toHaveBeenCalled();

    confirmSpy.mockReturnValue(true);
    fireEvent.click(deepseek);
    await waitFor(() => expect(screen.getByLabelText("主模型")).toHaveValue("deepseek-chat"));
    expect(screen.getByLabelText("API Base")).toHaveValue("https://api.deepseek.com/v1");
    expect(screen.getByText(/还差一步：粘贴 DeepSeek API Key/u)).toBeInTheDocument();
    confirmSpy.mockRestore();
  });

  it("fetches /v1/models in ProviderForm and shows Start Using CTA after test connection succeeds", async () => {
    const onFetchModels = vi.fn(async () => ({
      models: ["relay-gpt-4o", "relay-deepseek-r1"],
      source: "remote",
    }));
    const onStartUsing = vi.fn();
    renderForm({ onFetchModels, onStartUsing });

    fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));
    const chip = await screen.findByRole("option", { name: "relay-deepseek-r1" });
    fireEvent.click(chip);
    expect(screen.getByLabelText("主模型")).toHaveValue("relay-deepseek-r1");

    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    const startBtn = await screen.findByRole("button", { name: "打开侧栏开始使用" });
    expect(screen.getByRole("status")).toHaveTextContent("连接成功");
    fireEvent.click(startBtn);
    expect(onStartUsing).toHaveBeenCalledOnce();
  });
});
