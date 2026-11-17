import "@testing-library/jest-dom/vitest";

import { act, cleanup, render } from "@testing-library/react";
import { CanonicalMessageSchema, createId } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageList } from "./MessageList";

const { markdownContentSyncs } = vi.hoisted(() => ({
  markdownContentSyncs: [] as string[],
}));

// Count how often assistant markdown content is (re)presented to the markdown renderer:
// streaming coalescing exists precisely to keep this bounded.
vi.mock("./SafeMarkdown", () => ({
  SafeMarkdown: ({ children }: { children: string }) => {
    if (markdownContentSyncs.at(-1) !== children) markdownContentSyncs.push(children);
    return null;
  },
}));

afterEach(() => {
  cleanup();
  markdownContentSyncs.length = 0;
});

function message(role: "user" | "assistant", content: string, extra: Record<string, unknown> = {}) {
  return CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId: createId("conversation"),
    role,
    content,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  });
}

function renderList(messages: Array<ReturnType<typeof message>>) {
  return render(<MessageList messages={messages} />);
}

describe("message list streaming render cost", () => {
  it("does not re-parse markdown of unchanged assistant messages across streaming flushes", () => {
    const history = message("assistant", "历史回复内容");
    const streaming = message("assistant", "流式片段", { status: "streaming" });
    const view = renderList([history, streaming]);

    // Simulate snapshot-driven rerenders where only the streaming message grew.
    const grown = [
      history,
      CanonicalMessageSchema.parse({ ...streaming, content: "流式片段+", updatedAt: 2 }),
    ];
    act(() => {
      view.rerender(<MessageList messages={grown} />);
    });
    act(() => {
      view.rerender(<MessageList messages={grown} />);
    });

    const historySyncs = markdownContentSyncs.filter((c) => c === "历史回复内容").length;
    expect(historySyncs).toBe(1);
    expect(markdownContentSyncs).toContain("流式片段");
  });

  it("bounds streaming markdown content syncs while the message grows", () => {
    vi.useFakeTimers();
    try {
      let content = "片段0";
      const streaming = message("assistant", content, { status: "streaming" });
      const view = render(<MessageList messages={[streaming]} streaming />);

      // 20 rapid content updates within one coalesce window.
      for (let i = 1; i <= 20; i++) {
        content = `片段${i}`;
        const next = CanonicalMessageSchema.parse({
          ...streaming,
          content,
          updatedAt: 1 + i,
        });
        act(() => {
          view.rerender(<MessageList messages={[next]} streaming />);
        });
      }
      // Leading sync + one trailing sync; not 21 parses.
      const syncsForStream = markdownContentSyncs.filter((c) => c.startsWith("片段")).length;
      expect(syncsForStream).toBeLessThanOrEqual(2);

      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(markdownContentSyncs.at(-1)).toBe("片段20");

      // Stream settles: the final content must be presented, not the last throttled value.
      act(() => {
        view.rerender(
          <MessageList
            messages={[CanonicalMessageSchema.parse({ ...streaming, content: "片段终稿" })]}
          />,
        );
      });
      expect(markdownContentSyncs.at(-1)).toBe("片段终稿");
    } finally {
      vi.useRealTimers();
    }
  });
});
