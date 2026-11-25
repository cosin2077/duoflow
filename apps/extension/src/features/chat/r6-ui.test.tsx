import "@testing-library/jest-dom/vitest";
import { CanonicalMessageSchema, createId } from "@duoflow/contracts";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CompactionFeedback,
  ContextSummaryCard,
  useCompactionFeedback,
} from "./CompactionFeedback";
import { MessageList } from "./MessageList";
import { StopConfirmBar, useStopConfirmation } from "./StopConfirmBar";
import { useSlashCommandAutocomplete } from "./use-slash-command-autocomplete";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function SlashHarness({ running = false, onComplete = vi.fn(), onEscape = vi.fn() }) {
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const autocomplete = useSlashCommandAutocomplete(
    value,
    (command, name, execute) => {
      onComplete(command.action, name, execute);
      setValue(`${name} `);
    },
    { running, inputRef },
  );
  return (
    <section
      aria-label="命令测试"
      onKeyDown={(event) => {
        if (event.key === "Escape") onEscape();
      }}
    >
      {autocomplete.menu}
      <div>
        {autocomplete.ghost}
        <textarea
          {...autocomplete.inputProps}
          ref={inputRef}
          aria-label="命令"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={autocomplete.onKeyDown}
        />
      </div>
    </section>
  );
}

describe("R6 slash acceptance 1–6", () => {
  it("slices the slash once, follows the caret and suppresses IME and keyCode 229", async () => {
    const onComplete = vi.fn();
    render(<SlashHarness onComplete={onComplete} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "/" } });
    expect(document.querySelector(".rest")).toHaveTextContent(/^help$/u);
    fireEvent.change(input, { target: { value: "/co" } });
    expect(document.querySelector(".rest")).toHaveTextContent(/^mpact$/u);
    const textarea = input as HTMLTextAreaElement;
    textarea.focus();
    textarea.setSelectionRange(2, 2);
    fireEvent.select(textarea);
    expect(document.querySelector(".wa-composer-ghost")).toBeNull();
    textarea.setSelectionRange(3, 3);
    fireEvent.select(textarea);
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    fireEvent.compositionStart(input);
    expect(document.querySelector(".wa-composer-ghost")).toBeNull();
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onComplete).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);
    expect(document.querySelector(".rest")).toHaveTextContent(/^mpact$/u);
  });

  it("has a single pointer/keyboard selection with fixed order, wrapping and ARIA references", async () => {
    render(<SlashHarness />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "/" } });
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(12);
    expect(
      options.slice(0, 5).map((row) => row.querySelector(".wa-slash-name")?.textContent),
    ).toEqual(["/help", "/export", "/compact", "/super-compact", "/model"]);
    expect(screen.getByText("12 个命令")).toHaveAttribute("aria-live", "polite");
    fireEvent.mouseEnter(options[2]!);
    expect(screen.getAllByRole("option", { selected: true })).toEqual([options[2]]);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getAllByRole("option", { selected: true })).toEqual([options[3]]);
    expect(input).toHaveAttribute("aria-activedescendant", options[3]!.id);
    expect(input).toHaveAttribute("aria-controls", screen.getByRole("listbox").id);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(options[11]).toHaveAttribute("aria-selected", "true");
  });

  it("completes the matching alias, shows parameter guidance and only matches the first token", () => {
    render(<SlashHarness />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "/superc" } });
    expect(screen.getByText("别名 /supercompact")).toBeVisible();
    expect(document.querySelector(".rest")).toHaveTextContent(/^ompact$/u);
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input).toHaveValue("/supercompact ");
    fireEvent.change(input, { target: { value: "/model " } });
    expect(screen.getByRole("note")).toHaveTextContent("/model [模型名] | --clear");
    fireEvent.change(input, { target: { value: "hello /co" } });
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.change(input, { target: { value: "/pact" } });
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("does not intercept unknown Enter, but consumes Escape without clearing or bubbling", () => {
    const onEscape = vi.fn();
    render(<SlashHarness onEscape={onEscape} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "/xyz" } });
    expect(screen.getByText("没有匹配的命令")).toBeVisible();
    expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(true);
    expect(fireEvent.keyDown(input, { key: "Escape" })).toBe(false);
    expect(onEscape).not.toHaveBeenCalled();
    expect(input).toHaveValue("/xyz");
    expect(input).toHaveAttribute("aria-expanded", "false");
  });

  it("only includes stop while running and reports 13 commands", () => {
    const { rerender } = render(<SlashHarness />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "/st" } });
    expect(screen.queryByRole("option")).toBeNull();
    rerender(<SlashHarness running />);
    expect(screen.getByRole("option")).toHaveTextContent("/stop");
    fireEvent.change(input, { target: { value: "/" } });
    expect(screen.getByText("13 个命令")).toBeVisible();
  });
});

function StopHarness({ running = true, onStop = vi.fn() }) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState("/stop");
  const stop = useStopConfirmation({
    running,
    inputRef,
    onConfirm: () => {
      setValue("");
      onStop();
    },
  });
  return (
    <div>
      <textarea
        aria-label="草稿"
        ref={inputRef}
        value={value}
        readOnly={stop.open}
        onChange={(e) => setValue(e.target.value)}
      />
      <button type="button" onClick={stop.request}>
        停止
      </button>
      {stop.open ? (
        <StopConfirmBar
          inputRef={inputRef}
          onCancel={stop.cancel}
          onConfirm={() => void stop.confirm()}
        />
      ) : null}
    </div>
  );
}

describe("R6 stop acceptance 7–8", () => {
  it("locks and preserves the draft, focuses confirm, traps Tab and restores on Escape/outside/finish", async () => {
    const user = userEvent.setup();
    const onStop = vi.fn();
    const { rerender } = render(<StopHarness onStop={onStop} />);
    const input = screen.getByRole("textbox");
    await user.click(screen.getByRole("button", { name: "停止" }));
    const bar = screen.getByRole("alertdialog", { name: "停止当前任务？" });
    expect(bar).not.toHaveAttribute("aria-modal", "true");
    expect(input).toHaveAttribute("readonly");
    await waitFor(() =>
      expect(within(bar).getByRole("button", { name: "确认停止" })).toHaveFocus(),
    );
    await user.tab();
    expect(within(bar).getByRole("button", { name: "继续运行" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(within(bar).getByRole("button", { name: "确认停止" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(input).toHaveFocus();
    expect(input).toHaveValue("/stop");
    await user.click(screen.getByRole("button", { name: "停止" }));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "停止" }));
    rerender(<StopHarness running={false} onStop={onStop} />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(input).toHaveValue("/stop");
    expect(onStop).not.toHaveBeenCalled();
  });
});

function CompactHarness({
  onCompact,
  onToast,
  count = 24,
}: {
  onCompact: () => Promise<void>;
  onToast: (toast: import("../notifications/page-toasts").ToastInput) => void;
  count?: number;
}) {
  const { feedback, compact } = useCompactionFeedback({
    conversationId: "conversation_test",
    count,
    onCompact,
    onToast,
  });
  return (
    <>
      <button type="button" onClick={() => void compact("super")}>
        压缩
      </button>
      {feedback ? (
        <CompactionFeedback state={feedback} onRetry={(mode) => void compact(mode)} />
      ) : null}
    </>
  );
}

describe("R6 compression acceptance 9", () => {
  it("shows progress, allows same-mode retry on failure, and reports success", async () => {
    let resolve!: () => void;
    const onCompact = vi
      .fn()
      .mockRejectedValueOnce(new Error("provider down"))
      .mockImplementationOnce(
        () =>
          new Promise<void>((done) => {
            resolve = done;
          }),
      );
    const onToast = vi.fn();
    render(<CompactHarness onCompact={onCompact} onToast={onToast} />);
    await userEvent.setup().click(screen.getByText("压缩"));
    expect(await screen.findByText(/压缩失败，继续使用原始历史/u)).toBeVisible();
    await userEvent.setup().click(screen.getByText("重试"));
    expect(screen.getByText("正在压缩 24 条消息…")).toBeVisible();
    expect(onCompact.mock.calls).toEqual([["super"], ["super"]]);
    await act(async () => resolve());
    expect(onToast).toHaveBeenCalledTimes(1);
    expect(onToast).not.toHaveBeenCalledWith(expect.objectContaining({ kind: "success" }));
  });

  it("warns without calling compression for short histories", async () => {
    const onCompact = vi.fn();
    const onToast = vi.fn();
    render(<CompactHarness count={2} onCompact={onCompact} onToast={onToast} />);
    await userEvent.setup().click(screen.getByText("压缩"));
    expect(onCompact).not.toHaveBeenCalled();
    expect(onToast).toHaveBeenCalledWith({
      key: "compaction",
      kind: "warning",
      title: "当前历史无需压缩",
    });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("reports the 300-second timeout", async () => {
    vi.useFakeTimers();
    const onToast = vi.fn();
    render(<CompactHarness onCompact={() => new Promise(() => {})} onToast={onToast} />);
    fireEvent.click(screen.getByText("压缩"));
    await act(async () => vi.advanceTimersByTimeAsync(300_000));
    expect(onToast).toHaveBeenCalledWith({
      key: "compaction",
      kind: "error",
      title: "压缩超时（300 秒）",
    });
  });

  it("renders folded summaries, token savings, three-point preview and legacy fallback", async () => {
    const make = (tokens: boolean) =>
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId: createId("conversation"),
        role: "system",
        content: "## Goal\n- one\n## Work\n- two\n## Next\n- three\n## More\n- four",
        contextSummary: {
          throughMessageId: createId("message"),
          mode: "super",
          originalMessageCount: 24,
          estimatedTokens: 99999,
          ...(tokens ? { sourceTokens: 4800, summaryTokens: 1600 } : {}),
        },
        createdAt: 1,
        updatedAt: 1,
      });
    const { rerender } = render(<ContextSummaryCard message={make(true)} />);
    const toggle = screen.getByRole("button", { name: "展开较早对话摘要" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("24 条消息 · 约 1.6k tokens")).toBeInTheDocument();
    expect(screen.getByText(/已彻底压缩 24 条 · 节省 3.2k tokens/u)).toBeInTheDocument();
    await userEvent.setup().click(toggle);
    expect(screen.queryByText("four")).toBeNull();
    const expandAll = screen.getByRole("button", { name: "展开全部 4 节" });
    expect(expandAll).toHaveAttribute("aria-expanded", "false");
    await userEvent.setup().click(expandAll);
    expect(screen.getByText("four")).toBeVisible();
    const collapseAll = screen.getByRole("button", { name: "收起全部" });
    expect(collapseAll).toHaveAttribute("aria-expanded", "true");
    await userEvent.setup().click(collapseAll);
    expect(screen.queryByText("four")).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "收起较早对话摘要" }));
    expect(screen.queryByText("展开全部 4 节")).toBeNull();
    rerender(<ContextSummaryCard message={make(false)} />);
    expect(screen.getByText("24 条消息")).toBeInTheDocument();
    expect(screen.getByText("已彻底压缩 24 条")).toBeInTheDocument();
    expect(screen.queryByText(/节省/u)).toBeNull();
  });

  it("renders a trailing compaction divider after sourceLastMessageId when normal compaction hoists the summary", async () => {
    const conversationId = createId("conversation");
    const lastAssistantId = createId("message");
    const summaryId = createId("message");
    const summary = CanonicalMessageSchema.parse({
      id: summaryId,
      conversationId,
      role: "system",
      content: "## 目标\n- 梳理今日热点",
      contextSummary: {
        throughMessageId: createId("message"),
        sourceLastMessageId: lastAssistantId,
        mode: "normal",
        originalMessageCount: 12,
        estimatedTokens: 1200,
        sourceTokens: 9600,
        summaryTokens: 1800,
      },
      createdAt: 1,
      updatedAt: 1,
    });
    const recentUser = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: "user",
      content: "继续整理最后一条",
      createdAt: 2,
      updatedAt: 2,
    });
    const lastAssistant = CanonicalMessageSchema.parse({
      id: lastAssistantId,
      conversationId,
      role: "assistant",
      content: "整理完成，以上是核心要点。",
      createdAt: 3,
      updatedAt: 3,
    });
    const { container } = render(
      <MessageList messages={[summary, recentUser, lastAssistant]} streaming={false} />,
    );
    const markerEntry = container.querySelector(".wa-compaction-marker-entry");
    expect(markerEntry).not.toBeNull();
    expect(markerEntry?.previousElementSibling?.getAttribute("data-message-id")).toBe(
      lastAssistantId,
    );
    const jumpButton = screen.getByRole("button", {
      name: /已压缩 12 条 · 节省 7\.8k tokens/u,
    });
    const scrollIntoView = vi.fn();
    const summaryCard = container.querySelector<HTMLElement>(`[data-summary-id="${summaryId}"]`);
    if (summaryCard) summaryCard.scrollIntoView = scrollIntoView;
    await userEvent.setup().click(jumpButton);
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
  });
});
