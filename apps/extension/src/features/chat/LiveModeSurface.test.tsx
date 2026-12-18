// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../platform/i18n/I18nContext";
import type { ManualLiveStateSnapshot } from "../vision-stream/manual-live-session";
import { LiveComposerDock, LiveStageCard } from "./LiveModeSurface";

afterEach(cleanup);

function makeLiveState(overrides: Partial<ManualLiveStateSnapshot> = {}): ManualLiveStateSnapshot {
  return {
    status: "active",
    model: "gemini-live-1",
    isDuplex: false,
    supportsTextInput: true,
    framesSent: 0,
    turnsCompleted: 0,
    toolCallsExecuted: 0,
    duplicateToolCallsSkipped: 0,
    microphoneEnabled: false,
    ...overrides,
  };
}

describe("LiveModeSurface screenMode states", () => {
  it("renders unbound pure-chat Live stage & dock cleanly without page preview", () => {
    const state = makeLiveState({ screenMode: "unbound" });
    render(
      <I18nProvider preference="zh-CN">
        <LiveStageCard liveState={state} micEnabled={false} />
        <LiveComposerDock
          liveState={state}
          micEnabled={false}
          micBusy={false}
          micLevel={0}
          speakerMuted={false}
          sendingText={false}
          onSendText={vi.fn(async () => true)}
          onToggleMic={vi.fn()}
          onToggleSpeaker={vi.fn()}
          onStopLive={vi.fn()}
          onDismissMicError={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("纯对话 Live")).toBeTruthy();
    expect(screen.getByText("纯对话模式 · 未共享画面")).toBeTruthy();
    expect(screen.getByText("纯对话 Live · 未共享画面")).toBeTruthy();
    expect(screen.getByPlaceholderText("直接聊天，或让我打开任意网页…")).toBeTruthy();
    expect(document.querySelector('[data-live-screen-mode="unbound"]')).toBeTruthy();
  });

  it("renders paused screen-share stage & dock with specific reason while keeping controls active", () => {
    const state = makeLiveState({
      screenMode: "paused",
      screenPauseReason: "protected_page",
      pageUrl: "chrome://settings",
    });
    render(
      <I18nProvider preference="zh-CN">
        <LiveStageCard liveState={state} micEnabled={false} />
        <LiveComposerDock
          liveState={state}
          micEnabled={false}
          micBusy={false}
          micLevel={0}
          speakerMuted={false}
          sendingText={false}
          onSendText={vi.fn(async () => true)}
          onToggleMic={vi.fn()}
          onToggleSpeaker={vi.fn()}
          onStopLive={vi.fn()}
          onDismissMicError={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("已暂停看屏")).toBeTruthy();
    expect(screen.getByText("当前页已暂停看屏")).toBeTruthy();
    expect(screen.getByText("已暂停看屏 · 对话保持连接")).toBeTruthy();
    expect(screen.getByRole("combobox")).not.toHaveProperty("disabled", true);
    expect(document.querySelector('[data-live-screen-mode="paused"]')).toBeTruthy();
  });

  it("renders sharing stage with masked preview and frame badge", () => {
    const state = makeLiveState({
      screenMode: "sharing",
      tabId: 42,
      pageTitle: "OAuth Console",
      pageUrl: "https://console.example.test/oauth",
      framesSent: 7,
    });
    render(
      <I18nProvider preference="zh-CN">
        <LiveStageCard
          liveState={state}
          framePreviewUrl="data:image/jpeg;base64,abc"
          micEnabled={false}
        />
        <LiveComposerDock
          liveState={state}
          framePreviewUrl="data:image/jpeg;base64,abc"
          micEnabled={false}
          micBusy={false}
          micLevel={0}
          speakerMuted={false}
          sendingText={false}
          onSendText={vi.fn(async () => true)}
          onToggleMic={vi.fn()}
          onToggleSpeaker={vi.fn()}
          onStopLive={vi.fn()}
          onDismissMicError={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("实时看屏中")).toBeTruthy();
    expect(screen.getByText("1 FPS · 已同步 7 帧")).toBeTruthy();
    expect(screen.getByText("OAuth Console")).toBeTruthy();
    const toggleBtn = screen.getByRole("button", { name: "展开查看传给模型的最新画面" });
    expect(toggleBtn.textContent).toContain("7 帧");
    expect(screen.queryByTestId("live-dock-preview")).toBeNull();

    fireEvent.click(toggleBtn);
    expect(screen.getByTestId("live-dock-preview")).toBeTruthy();
    expect(screen.getByText("模型当前所见画面")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "收起模型实时画面预览" }));
    expect(screen.queryByTestId("live-dock-preview")).toBeNull();
  });
});
