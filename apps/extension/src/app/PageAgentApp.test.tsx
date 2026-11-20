import { selectOption } from "../../tests/select-option";
import "@testing-library/jest-dom/vitest";

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  AgentRunSchema,
  type AgentSessionSnapshot,
  AnnotationRecordSchema,
  ArtifactIdSchema,
  CanonicalMessageSchema,
  ConversationSchema,
  createId,
  PageAnnotationRecordSchema,
  QueuedInstructionSchema,
  ResearchAnchorRecordSchema,
  RuntimeTaskSchema,
  SettingsSnapshotSchema,
  ToolCallSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { publishShellCommand } from "../content/shell-command-bus";
import type { AgentSource } from "../features/agent/source";
import { type ArtifactSource, createMemoryArtifactSource } from "../features/artifacts/source";
import { createMemoryConversationDraftSource } from "../features/chat/draft-source";
import * as sidePanelNotifications from "../features/notifications/sidepanel-notifications";
import type { ResearchSource } from "../features/research/source";
import {
  PublicSettingsSnapshotSchema,
  type PublicSettingsSource,
} from "../features/settings/public";
import type { ExtensionSource } from "../features/shell/source";
import { PageUiState } from "../platform/ui/page-ui-state";
import { PageAgentApp } from "./PageAgentApp";

const defaultShortcuts = SettingsSnapshotSchema.parse({
  providers: { profiles: [] },
}).shortcuts;

function selectPassage(element: HTMLElement, selectedText = element.textContent ?? "") {
  const text = element.firstChild;
  if (!(text instanceof Text)) throw new Error("Selection fixture has no text");
  const start = text.data.indexOf(selectedText);
  if (start < 0) throw new Error("Selection fixture does not contain the requested text");
  const range = document.createRange();
  range.setStart(text, start);
  range.setEnd(text, start + selectedText.length);
  document.getSelection()?.removeAllRanges();
  document.getSelection()?.addRange(range);
  fireEvent.pointerUp(document);
}

function parseTranslationResearchRecord(input: unknown) {
  const record = ResearchAnchorRecordSchema.parse(input);
  if (record.kind !== "translation") throw new Error("Expected a translation research record");
  return record;
}

function extensionReadiness(shortcuts: typeof defaultShortcuts = defaultShortcuts) {
  return {
    providerConfigured: true,
    historyDisplayMode: "context" as const,
    uiMode: "full" as const,
    showUsageStats: true,
    maxTurns: 2_000,
    contextWindow: 1_000_000,
    shortcuts,
  };
}

afterEach(() => {
  cleanup();
  // The page panel remembers it was open in sessionStorage, keyed by the document URL. Without
  // this reset one open-panel test leaves "1" behind and every later launcher lookup fails.
  window.sessionStorage.clear();
});

describe("selection card ownership", () => {
  const passage = (text: string) => {
    const element = document.createElement("p");
    element.textContent = text;
    document.body.append(element);
    return element;
  };
  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
    document.getSelection()?.removeAllRanges();
  });

  it("keeps the latest Inline selection when question start replies arrive out of order", async () => {
    const first = passage("First selection A");
    const second = passage("Second selection B");
    const startA = Promise.withResolvers<AgentSessionSnapshot>();
    const startB = Promise.withResolvers<AgentSessionSnapshot>();
    const agents = agentSource({
      start: vi.fn().mockReturnValueOnce(startA.promise).mockReturnValueOnce(startB.promise),
    });
    const research = researchSource();
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={agents} researchSource={research} />);
    selectPassage(first);
    await user.click(await screen.findByRole("button", { name: "问 Agent" }));
    await user.type(await screen.findByRole("combobox", { name: "围绕选区提问" }), "Question A");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));
    await waitFor(() => expect(agents.start).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "关闭 Inline Agent" }));
    selectPassage(second);
    await user.click(await screen.findByRole("button", { name: "问 Agent" }));
    await user.type(await screen.findByRole("combobox", { name: "围绕选区提问" }), "Question B");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));
    await waitFor(() => expect(agents.start).toHaveBeenCalledTimes(2));
    expect(agents.create).not.toHaveBeenCalled();
    expect(research.createResearchAnchor).not.toHaveBeenCalled();
    const [firstStart, secondStart] = vi.mocked(agents.start).mock.calls;
    const firstSession = session("completed", ["Question A", "Late answer A"], firstStart?.[4]);
    const secondSession = session("completed", ["Question B", "Answer B"], secondStart?.[4]);
    await act(async () => startB.resolve(secondSession));
    expect(await screen.findByText("Answer B")).toBeInTheDocument();
    expect(await screen.findByRole("dialog", { name: "Inline Agent" })).toHaveTextContent(
      "Second selection B",
    );
    await act(async () => startA.resolve(firstSession));
    await waitFor(() => expect(research.createResearchAnchor).toHaveBeenCalledTimes(2));
    expect(research.createResearchAnchor).toHaveBeenCalledWith(
      expect.objectContaining({
        anchor: expect.objectContaining({ exact: "First selection A" }),
        conversationId: firstSession.conversation.id,
      }),
    );
    expect(research.createResearchAnchor).toHaveBeenCalledWith(
      expect.objectContaining({
        anchor: expect.objectContaining({ exact: "Second selection B" }),
        conversationId: secondSession.conversation.id,
      }),
    );
    expect(screen.queryByText("Late answer A")).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Inline Agent" })).toHaveTextContent(
      "Second selection B",
    );
  });

  it.each(["closed", "another selection"])(
    "does not restore an old Inline card after its start fails while %s is current",
    async (destination) => {
      const first = passage("First selection A");
      const second = passage("Second selection B");
      const pending = Promise.withResolvers<AgentSessionSnapshot>();
      const agents = agentSource({ start: vi.fn(() => pending.promise) });
      const user = userEvent.setup();
      render(<PageAgentApp agentSource={agents} researchSource={researchSource()} />);
      selectPassage(first);
      await user.click(await screen.findByRole("button", { name: "问 Agent" }));
      await user.type(await screen.findByRole("combobox", { name: "围绕选区提问" }), "Question A");
      await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));
      await waitFor(() => expect(agents.start).toHaveBeenCalledOnce());
      await user.click(screen.getByRole("button", { name: "关闭 Inline Agent" }));
      if (destination === "another selection") {
        selectPassage(second);
        await user.click(await screen.findByRole("button", { name: "问 Agent" }));
        expect(await screen.findByRole("dialog", { name: "Inline Agent" })).toHaveTextContent(
          "Second selection B",
        );
      }
      await act(async () => pending.reject(new Error("Start A failed")));
      if (destination === "closed") {
        expect(screen.queryByRole("dialog", { name: "Inline Agent" })).not.toBeInTheDocument();
      } else {
        expect(screen.getByRole("dialog", { name: "Inline Agent" })).toHaveTextContent(
          "Second selection B",
        );
      }
    },
  );

  it("keeps a different same-text Inline conversation isolated from a late start result", async () => {
    const first = passage("A context Shared inline A tail");
    const second = passage("B context Shared inline B tail");
    const firstSession = session("created", []);
    const secondSession = session("created", []);
    const pending = Promise.withResolvers<AgentSessionSnapshot>();
    const agents = agentSource({
      create: vi.fn().mockResolvedValueOnce(firstSession).mockResolvedValueOnce(secondSession),
      start: vi.fn(() => pending.promise),
    });
    const drafts = createMemoryConversationDraftSource();
    const consume = vi.spyOn(drafts, "consume");
    const user = userEvent.setup();
    render(
      <PageAgentApp agentSource={agents} researchSource={researchSource()} draftSource={drafts} />,
    );
    selectPassage(first, "Shared inline");
    await user.click(await screen.findByRole("button", { name: "问 Agent" }));
    await user.type(await screen.findByRole("combobox", { name: "围绕选区提问" }), "Question A");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));
    await waitFor(() => expect(agents.start).toHaveBeenCalledOnce());
    await user.click(screen.getByRole("button", { name: "关闭 Inline Agent" }));
    selectPassage(second, "Shared inline");
    await user.click(await screen.findByRole("button", { name: "问 Agent" }));
    await user.type(
      await screen.findByRole("combobox", { name: "围绕选区提问" }),
      "B unsent draft",
    );
    const answer = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: firstSession.conversation.id,
      role: "assistant",
      content: "A late answer",
      createdAt: 4,
      updatedAt: 4,
    });
    await act(async () =>
      pending.resolve({
        ...firstSession,
        run: { ...firstSession.run, status: "completed", revision: 4, updatedAt: 4 },
        conversation: {
          ...firstSession.conversation,
          messageIds: [answer.id],
          revision: 4,
          updatedAt: 4,
        },
        messages: [answer],
      }),
    );
    await waitFor(() => expect(consume).toHaveBeenCalledOnce());
    expect(screen.getByRole("dialog", { name: "Inline Agent" })).not.toHaveTextContent(
      "A late answer",
    );
    expect(screen.getByRole("combobox", { name: "围绕选区提问" })).toHaveValue("B unsent draft");
  });

  it.each(["succeeds", "fails"])(
    "keeps a later Inline selection when an earlier /new request %s",
    async (outcome) => {
      const first = passage("First selection A");
      const second = passage("Second selection B");
      const pending = Promise.withResolvers<AgentSessionSnapshot>();
      const agents = agentSource({
        create: vi.fn(() => pending.promise),
      });
      const user = userEvent.setup();
      render(<PageAgentApp agentSource={agents} researchSource={researchSource()} />);
      selectPassage(first);
      await user.click(await screen.findByRole("button", { name: "问 Agent" }));
      await user.type(await screen.findByRole("combobox", { name: "围绕选区提问" }), "/new");
      await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));
      await waitFor(() => expect(agents.create).toHaveBeenCalledOnce());
      await user.click(screen.getByRole("button", { name: "关闭 Inline Agent" }));
      selectPassage(second);
      await user.click(await screen.findByRole("button", { name: "问 Agent" }));
      expect(agents.create).toHaveBeenCalledOnce();
      expect(await screen.findByRole("dialog", { name: "Inline Agent" })).toHaveTextContent(
        "Second selection B",
      );
      await user.type(screen.getByRole("combobox", { name: "围绕选区提问" }), "B unsent draft");
      await act(async () => {
        if (outcome === "succeeds") pending.resolve(session("created", []));
        else pending.reject(new Error("A new conversation failed"));
      });
      const card = screen.getByRole("dialog", { name: "Inline Agent" });
      expect(card).toHaveTextContent("Second selection B");
      expect(card).not.toHaveTextContent("A new conversation failed");
      expect(within(card).getByRole("combobox", { name: "围绕选区提问" })).toHaveValue(
        "B unsent draft",
      );
    },
  );

  it.each(["pending", "saved"])(
    "translates a repeated passage at its own location when the first result is %s",
    async (firstStatus) => {
      const text = `${"x".repeat(80)}Shared quote${"y".repeat(80)}`;
      const first = passage(text);
      const second = passage(text);
      const pending = Promise.withResolvers<{ text: string; model: string }>();
      const saved = new Map<string, ReturnType<typeof ResearchAnchorRecordSchema.parse>>();
      const research = researchSource({
        complete: vi
          .fn()
          .mockReturnValueOnce(pending.promise)
          .mockResolvedValueOnce({ text: "Second location result", model: "model-b" }),
        createResearchAnchor: vi.fn(async (input) => {
          const { pageUrl, ...payload } = input;
          const record = ResearchAnchorRecordSchema.parse({
            id: createId("research"),
            ...payload,
            pageKey: pageUrl,
            createdAt: 1,
            updatedAt: 1,
          });
          saved.set(record.id, record);
          return record;
        }),
        updateResearchTranslation: vi.fn(async (id, input) => {
          const current = saved.get(id);
          if (!current) throw new Error("Missing translation at the requested location");
          const updated = ResearchAnchorRecordSchema.parse({
            ...current,
            content: input.content,
            model: input.model,
            updatedAt: 2,
          });
          saved.set(id, updated);
          return updated;
        }),
      });
      const user = userEvent.setup();
      try {
        render(<PageAgentApp researchSource={research} />);
        selectPassage(first, "Shared quote");
        await user.click(await screen.findByRole("button", { name: "翻译" }));
        await waitFor(() => expect(research.complete).toHaveBeenCalledOnce());
        if (firstStatus === "saved") {
          await act(async () =>
            pending.resolve({ text: "First location result", model: "model-a" }),
          );
          expect(await screen.findByText("First location result")).toBeInTheDocument();
        }
        await user.click(screen.getByRole("button", { name: "关闭翻译" }));
        selectPassage(second, "Shared quote");
        await user.click(await screen.findByRole("button", { name: "翻译" }));
        await waitFor(() => expect(research.complete).toHaveBeenCalledTimes(2));
        expect(await screen.findByText("Second location result")).toBeInTheDocument();
        await act(async () => pending.resolve({ text: "First location result", model: "model-a" }));
        await waitFor(() => expect(research.updateResearchTranslation).toHaveBeenCalledTimes(2));
        expect(screen.getByRole("dialog", { name: "翻译" })).toHaveTextContent(
          "Second location result",
        );
        expect(screen.getByRole("dialog", { name: "翻译" })).not.toHaveTextContent(
          "First location result",
        );
        const records = [...saved.values()].sort(
          (left, right) => left.anchor.start - right.anchor.start,
        );
        expect(records.map((record) => record.anchor.start)).toEqual([80, 252]);
        expect(
          records.map((record) => (record.kind === "agent" ? undefined : record.content)),
        ).toEqual(["First location result", "Second location result"]);
      } finally {
        await act(async () => pending.resolve({ text: "First location result", model: "model-a" }));
      }
    },
  );

  it("keeps a reopened saved translation when another same-text request finishes", async () => {
    const first = passage("A context Shared quote A tail");
    const second = passage("B context Shared quote B tail");
    const pending = Promise.withResolvers<{ text: string; model: string }>();
    const saved = new Map<string, ReturnType<typeof ResearchAnchorRecordSchema.parse>>();
    const research = researchSource({
      complete: vi
        .fn()
        .mockResolvedValueOnce({ text: "B saved translation", model: "model-b" })
        .mockReturnValueOnce(pending.promise),
      createResearchAnchor: vi.fn(async (input) => {
        const { pageUrl, ...payload } = input;
        const record = ResearchAnchorRecordSchema.parse({
          id: createId("research"),
          ...payload,
          pageKey: pageUrl,
          createdAt: 1,
          updatedAt: 1,
        });
        saved.set(record.id, record);
        return record;
      }),
      updateResearchTranslation: vi.fn(async (id, input) => {
        const current = saved.get(id);
        if (!current) throw new Error("Missing saved translation fixture");
        const next = ResearchAnchorRecordSchema.parse({
          ...current,
          content: input.content,
          model: input.model,
          updatedAt: 2,
        });
        saved.set(id, next);
        return next;
      }),
    });
    const user = userEvent.setup();
    render(<PageAgentApp researchSource={research} />);
    selectPassage(second, "Shared quote");
    await user.click(await screen.findByRole("button", { name: "翻译" }));
    expect(await screen.findByText("B saved translation")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "关闭翻译" }));
    selectPassage(first, "Shared quote");
    await user.click(await screen.findByRole("button", { name: "翻译" }));
    await waitFor(() => expect(research.complete).toHaveBeenCalledTimes(2));
    await user.click(screen.getByRole("button", { name: "关闭翻译" }));
    const mark = second.querySelector("mark.wa-research-text");
    if (!mark) throw new Error("Saved B translation is missing its marker");
    await user.click(mark);
    expect(await screen.findByText("B saved translation")).toBeInTheDocument();
    await act(async () => pending.resolve({ text: "A late translation", model: "model-a" }));
    await waitFor(() => expect(research.updateResearchTranslation).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("dialog", { name: "翻译" })).toHaveTextContent("B saved translation");
    expect(
      [...saved.values()].map((record) => (record.kind === "agent" ? undefined : record.content)),
    ).toEqual(["B saved translation", "A late translation"]);
  });

  it("saves a late translation to its original page without adding its marker to a new SPA page", async () => {
    const originalUrl = location.href;
    const pageA = new URL("/ownership-page-a", originalUrl).href;
    const pageB = new URL("/ownership-page-b", originalUrl).href;
    history.replaceState({}, "", pageA);
    const article = passage("A passage shared by both SPA pages");
    const pending = Promise.withResolvers<{ text: string; model: string }>();
    let record: ReturnType<typeof ResearchAnchorRecordSchema.parse> | undefined;
    const research = researchSource({
      complete: vi.fn(() => pending.promise),
      createResearchAnchor: vi.fn(async (input) => {
        const { pageUrl, ...payload } = input;
        record = ResearchAnchorRecordSchema.parse({
          id: createId("research"),
          ...payload,
          pageKey: pageUrl,
          createdAt: 1,
          updatedAt: 1,
        });
        return record;
      }),
      updateResearchTranslation: vi.fn(async (id, input) => {
        if (!record || record.id !== id) throw new Error("Unknown original-page anchor");
        record = ResearchAnchorRecordSchema.parse({
          ...record,
          content: input.content,
          model: input.model,
          updatedAt: 2,
        });
        return record;
      }),
    });
    const user = userEvent.setup();
    try {
      render(<PageAgentApp researchSource={research} />);
      selectPassage(article);
      await user.click(await screen.findByRole("button", { name: "翻译" }));
      await waitFor(() => expect(research.complete).toHaveBeenCalledOnce());
      await waitFor(() => expect(article.querySelector("mark.wa-research-text")).not.toBeNull());
      act(() => {
        history.pushState({}, "", pageB);
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      await waitFor(() => expect(research.listResearchAnchors).toHaveBeenCalledWith(pageB));
      await waitFor(() => expect(article.querySelector("mark.wa-research-text")).toBeNull());
      await act(async () =>
        pending.resolve({ text: "A result saved after navigation", model: "model-a" }),
      );
      await waitFor(() => expect(research.updateResearchTranslation).toHaveBeenCalledOnce());
      expect(record).toMatchObject({ pageKey: pageA, content: "A result saved after navigation" });
      expect(article.querySelector("mark.wa-research-text")).toBeNull();
      expect(screen.queryByRole("dialog", { name: "翻译" })).not.toBeInTheDocument();
    } finally {
      await act(async () =>
        pending.resolve({ text: "A result saved after navigation", model: "model-a" }),
      );
      history.replaceState({}, "", originalUrl);
    }
  });

  it.each(["original request", "reopened retry"])(
    "finishes an original-page pending translation explicitly reopened from the site library: %s",
    async (sourceTask) => {
      const originalUrl = location.href;
      const pageA = new URL("/pending-source-page", originalUrl).href;
      const pageB = new URL("/pending-viewing-page", originalUrl).href;
      history.replaceState({}, "", pageA);
      const article = passage("Cross-page pending translation");
      const pending = Promise.withResolvers<{ text: string; model: string }>();
      const retry = Promise.withResolvers<{ text: string; model: string }>();
      let saved: ReturnType<typeof ResearchAnchorRecordSchema.parse> | undefined;
      const research = researchSource({
        complete: vi.fn().mockReturnValueOnce(pending.promise).mockReturnValueOnce(retry.promise),
        listLibrary: vi.fn(async () => ({
          annotations: [],
          researchAnchors: saved ? [saved] : [],
        })),
        createResearchAnchor: vi.fn(async (input) => {
          const { pageUrl, ...payload } = input;
          saved = ResearchAnchorRecordSchema.parse({
            id: createId("research"),
            ...payload,
            pageKey: pageUrl,
            createdAt: 1,
            updatedAt: 1,
          });
          return saved;
        }),
        updateResearchTranslation: vi.fn(async (id, input) => {
          if (!saved || saved.id !== id) throw new Error("Missing original-page translation");
          saved = ResearchAnchorRecordSchema.parse({
            ...saved,
            content: input.content,
            model: input.model,
            updatedAt: 2,
          });
          return saved;
        }),
      });
      const user = userEvent.setup();
      try {
        render(<PageAgentApp agentSource={agentSource({})} researchSource={research} />);
        selectPassage(article);
        await user.click(await screen.findByRole("button", { name: "翻译" }));
        await waitFor(() => expect(research.complete).toHaveBeenCalledOnce());
        act(() => {
          history.pushState({}, "", pageB);
          window.dispatchEvent(new PopStateEvent("popstate"));
        });
        await waitFor(() => expect(research.listResearchAnchors).toHaveBeenCalledWith(pageB));
        await waitFor(() => expect(article.querySelector("mark.wa-research-text")).toBeNull());
        await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
        await user.click(screen.getByRole("button", { name: "工作台" }));
        await user.click(screen.getByRole("tab", { name: "摘录" }));
        await user.click(
          within(screen.getByRole("tabpanel", { name: "摘录" })).getByRole("button", {
            name: "当前网站",
          }),
        );
        await user.click(
          await screen.findByRole("button", { name: "查看翻译：Cross-page pending translation" }),
        );
        expect(await screen.findByRole("dialog", { name: "翻译" })).toHaveTextContent("正在翻译");
        if (sourceTask === "reopened retry") {
          await user.click(screen.getByRole("button", { name: "重新翻译" }));
          await waitFor(() => expect(research.complete).toHaveBeenCalledTimes(2));
          await user.click(screen.getByRole("button", { name: "关闭翻译" }));
          await user.click(screen.getByRole("button", { name: "工作台" }));
          await user.click(
            await screen.findByRole("button", { name: "查看翻译：Cross-page pending translation" }),
          );
        }
        await act(async () =>
          (sourceTask === "reopened retry" ? retry : pending).resolve({
            text: "Finished original-page translation",
            model: "model-a",
          }),
        );
        await waitFor(() => expect(research.updateResearchTranslation).toHaveBeenCalledOnce());
        expect(screen.getByRole("dialog", { name: "翻译" })).toHaveTextContent(
          "Finished original-page translation",
        );
        expect(saved).toMatchObject({
          pageKey: pageA,
          content: "Finished original-page translation",
        });
        expect(article.querySelector("mark.wa-research-text")).toBeNull();
        if (sourceTask === "reopened retry") {
          expect(research.complete).toHaveBeenLastCalledWith(
            expect.objectContaining({ pageUrl: pageA }),
          );
          await act(async () =>
            pending.resolve({ text: "Superseded original translation", model: "old-model" }),
          );
          expect(research.updateResearchTranslation).toHaveBeenCalledOnce();
          expect(saved).toMatchObject({ content: "Finished original-page translation" });
        }
      } finally {
        await act(async () =>
          pending.resolve({ text: "Finished original-page translation", model: "model-a" }),
        );
        await act(async () =>
          retry.resolve({ text: "Finished original-page translation", model: "model-a" }),
        );
        history.replaceState({}, "", originalUrl);
      }
    },
  );

  it("finishes a pending translation reopened from its own marker after a hash-only navigation", async () => {
    const originalUrl = location.href;
    const article = passage("Pending translation to reopen");
    const pending = Promise.withResolvers<{ text: string; model: string }>();
    let saved: ReturnType<typeof ResearchAnchorRecordSchema.parse> | undefined;
    const research = researchSource({
      complete: vi.fn(() => pending.promise),
      createResearchAnchor: vi.fn(async (input) => {
        const { pageUrl, ...payload } = input;
        saved = ResearchAnchorRecordSchema.parse({
          id: createId("research"),
          ...payload,
          pageKey: pageUrl,
          createdAt: 1,
          updatedAt: 1,
        });
        return saved;
      }),
      updateResearchTranslation: vi.fn(async (id, input) => {
        if (!saved || saved.id !== id) throw new Error("Missing pending translation");
        saved = ResearchAnchorRecordSchema.parse({
          ...saved,
          content: input.content,
          model: input.model,
          updatedAt: 2,
        });
        return saved;
      }),
    });
    const user = userEvent.setup();
    try {
      render(<PageAgentApp researchSource={research} />);
      selectPassage(article);
      await user.click(await screen.findByRole("button", { name: "翻译" }));
      await waitFor(() => expect(research.complete).toHaveBeenCalledOnce());
      await user.click(screen.getByRole("button", { name: "关闭翻译" }));
      const marker = article.querySelector("mark.wa-research-text");
      if (!marker) throw new Error("Missing pending translation marker");
      await user.click(marker);
      expect(await screen.findByRole("dialog", { name: "翻译" })).toBeInTheDocument();
      act(() => {
        history.pushState({}, "", `${originalUrl}#same-page-section`);
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      expect(screen.getByRole("dialog", { name: "翻译" })).toBeInTheDocument();
      await act(async () =>
        pending.resolve({ text: "Reopened translation result", model: "model-a" }),
      );
      expect(await screen.findByText("Reopened translation result")).toBeInTheDocument();
      expect(research.complete).toHaveBeenCalledOnce();
    } finally {
      await act(async () =>
        pending.resolve({ text: "Reopened translation result", model: "model-a" }),
      );
      history.replaceState({}, "", originalUrl);
    }
  });
});

function session(
  status: "created" | "running" | "waiting_model" | "paused" | "completed" | "failed" | "aborted",
  contents: string[],
  conversationId = createId("conversation"),
): AgentSessionSnapshot {
  const messages = contents.map((content, index) =>
    CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId,
      role: index === 0 ? "user" : "assistant",
      content,
      createdAt: index + 1,
      updatedAt: index + 1,
    }),
  );
  return {
    run: AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId,
      mode: "guarded",
      status,
      target: {
        tabId: 1,
        frameId: 0,
        documentId: "document-1",
        // The panel only lists conversations whose target shares the host page's origin, so the
        // fixture has to follow the jsdom document rather than a fixed example.test URL.
        url: `${location.origin}/`,
      },
      revision: status === "running" ? 2 : 3,
      eventSequence: status === "running" ? 2 : 3,
      createdAt: 1,
      updatedAt: status === "running" ? 2 : 3,
    }),
    conversation: ConversationSchema.parse({
      id: conversationId,
      title: contents[0] ?? "会话",
      messageIds: messages.map(({ id }) => id),
      createdAt: 1,
      updatedAt: messages.length,
      revision: messages.length,
    }),
    messages,
  };
}

function agentSource(overrides: Partial<AgentSource>): AgentSource {
  return {
    current: vi.fn(async () => undefined),
    list: vi.fn(async () => []),
    create: vi.fn(async () => session("created", [])),
    start: vi.fn(async () => session("running", [])),
    rename: vi.fn(async () => session("created", [])),
    setMessageCollapsed: vi.fn(async () => session("completed", [])),
    getAutoSteeringPrompt: vi.fn(async () => ({ text: "", source: "builtin" as const })),
    setAutoSteeringPrompt: vi.fn(async () => session("created", [])),
    delete: vi.fn(async () => undefined),
    compact: vi.fn(async () => session("completed", [])),
    retryConversationSave: vi.fn(async () => session("completed", [])),
    dismissTaskError: vi.fn(async () => session("completed", [])),
    fork: vi.fn(async () => session("created", [])),
    restart: vi.fn(async () => session("running", [])),
    get: vi.fn(async () => undefined),
    recoveryPending: vi.fn(async () => false),
    resolveRecovery: vi.fn(async () => session("aborted", [])),
    steer: vi.fn(async () => undefined),
    listQueue: vi.fn(async () => []),
    enqueue: vi.fn(async () => {
      throw new Error("not configured");
    }),
    updateQueued: vi.fn(async () => {
      throw new Error("not configured");
    }),
    removeQueued: vi.fn(async () => undefined),
    reorderQueue: vi.fn(async () => []),
    steerQueued: vi.fn(async () => undefined),
    runQueued: vi.fn(async () => session("running", [])),
    stop: vi.fn(async () => undefined),
    subscribe: () => () => undefined,
    ...overrides,
  };
}

function researchSource(overrides: Partial<ResearchSource> = {}): ResearchSource {
  return {
    listPageAnnotations: vi.fn(async () => []),
    updatePageAnnotation: vi.fn(async () => {
      throw new Error("not configured");
    }),
    listAnnotations: vi.fn(async () => []),
    listResearchAnchors: vi.fn(async () => []),
    listLibrary: vi.fn(async () => ({ annotations: [], researchAnchors: [] })),
    createAnnotation: vi.fn(async () => {
      throw new Error("not configured");
    }),
    createAnnotationBatch: vi.fn(async () => {
      throw new Error("not configured");
    }),
    createResearchAnchor: vi.fn(async (input) => {
      const { pageUrl, ...payload } = input;
      return ResearchAnchorRecordSchema.parse({
        id: createId("research"),
        ...payload,
        pageKey: pageUrl,
        createdAt: 1,
        updatedAt: 1,
      });
    }),
    deleteResearchAnchor: vi.fn(async () => undefined),
    updateResearchTranslation: vi.fn(async () => {
      throw new Error("not configured");
    }),
    updateAnnotation: vi.fn(async () => {
      throw new Error("not configured");
    }),
    deleteAnnotation: vi.fn(async () => undefined),
    complete: vi.fn(async () => ({ text: "研究结果", model: "test-model" })),
    ...overrides,
  };
}

function artifactSource(id = "artifact_00000000-0000-4000-8000-000000000001") {
  const artifactId = ArtifactIdSchema.parse(id);
  const stored: Awaited<ReturnType<ArtifactSource["create"]>>[] = [];
  const source: ArtifactSource = {
    create: vi.fn(async (file: File) => {
      const artifact = {
        id: artifactId,
        kind: "file" as const,
        mimeType: file.type || "application/octet-stream",
        name: file.name,
        size: file.size,
        sha256: "a".repeat(64),
        createdAt: 1,
      };
      stored.push(artifact);
      return artifact;
    }),
    list: vi.fn(async () => stored),
    get: vi.fn(async () => {
      throw new Error("not configured");
    }),
  };
  return { artifactId, source };
}

function publicSettingsSnapshot() {
  return PublicSettingsSnapshotSchema.parse({
    status: {
      providerConfigured: true,
      enhancedControlEnabled: false,
      companionEnabled: false,
      driveConfigured: false,
    },
    agent: { historyDisplayMode: "context", settingsDensity: "medium", desktopNotifications: true },
    capabilities: { showUsageStats: false },
    shortcuts: {
      panel: "a",
      translate: "alt+t",
      highlight: "alt+y",
      note: "alt+n",
      screenshot: "alt+s",
      screenshotMode: "page",
      highlightEngine: "mark",
      highlightColor: "yellow",
      noteColor: "blue",
    },
    pageLayout: {},
  });
}

describe("PageAgentApp agent workflow", () => {
  it("selects another tab with @ and sends its text as separate environment context", async () => {
    const start = vi.fn(async () => session("running", ["关联页面已接收"]));
    const source = agentSource({
      start,
      listContextTabs: vi.fn(async () => [
        { id: 9, title: "参考页", url: "https://reference.test/" },
      ]),
      readContextTab: vi.fn(async () => ({
        title: "参考页",
        url: "https://reference.test/",
        text: "参考页正文",
      })),
    });
    render(<PageAgentApp agentSource={source} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "打开 Web Assist" }));
    const input = screen.getByRole("combobox", { name: "给 Agent 的指令" });
    await userEvent.setup().type(input, "总结 @");
    await userEvent.setup().click(await screen.findByRole("option", { name: /参考页/u }));
    await waitFor(() => expect(input).toHaveValue("总结 "));
    await userEvent.setup().click(screen.getByRole("button", { name: "发送指令" }));
    await waitFor(() =>
      expect(start).toHaveBeenCalledWith(
        "总结",
        undefined,
        [],
        expect.objectContaining({
          relatedPages: [{ title: "参考页", url: "https://reference.test/", text: "参考页正文" }],
        }),
        expect.any(String),
      ),
    );
  });
  it("dismisses only this document's UI, keeps live tasks subscribed and blocks reopening until a new document", async () => {
    const pageUiState = new PageUiState();
    const running = session("running", ["后台继续"]);
    let publish: Parameters<AgentSource["subscribe"]>[0] = () => undefined;
    const source = agentSource({
      current: vi.fn(async () => running),
      list: vi.fn(async () => [running]),
      get: vi.fn(async () => running),
      subscribe: (listener) => {
        publish = listener;
        return () => undefined;
      },
    });
    const settingsSource: PublicSettingsSource = {
      load: vi.fn(async () => publicSettingsSnapshot()),
      patch: vi.fn(async () => publicSettingsSnapshot()),
    };
    const extensionSource = {
      readiness: vi.fn(async () => extensionReadiness()),
      openSettings: vi.fn(async () => undefined),
      reportVisibleConversations: vi.fn(async () => undefined),
    };
    const user = userEvent.setup();
    const host = document.createElement("button");
    host.textContent = "宿主按钮";
    document.body.append(host);
    const view = render(
      <PageAgentApp
        pageUiState={pageUiState}
        agentSource={source}
        researchSource={researchSource()}
        extensionSource={extensionSource}
        settingsSource={settingsSource}
      />,
    );
    await user.click(screen.getByRole("button", { name: /打开 Web Assist/u }));
    await user.click(screen.getByRole("button", { name: "更多对话操作" }));
    await user.click(await screen.findByRole("menuitem", { name: "关闭本页 Web Assist" }));
    await user.click(screen.getByRole("button", { name: "确认关闭本页" }));
    await waitFor(() =>
      expect(view.container.querySelector(".wa-page-root")).toHaveAttribute("hidden"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(host.inert).toBeFalsy();
    expect(source.stop).not.toHaveBeenCalled();
    expect(settingsSource.patch).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(extensionSource.reportVisibleConversations).toHaveBeenLastCalledWith([]),
    );
    const shortcut = new KeyboardEvent("keydown", {
      key: defaultShortcuts.panel,
      cancelable: true,
      bubbles: true,
    });
    fireEvent(document, shortcut);
    expect(shortcut.defaultPrevented).toBe(false);
    act(() => publishShellCommand({ type: "web-assist.shell.open" }));
    expect(screen.queryByRole("button", { name: /打开 Web Assist/u })).toBeNull();
    const reads = vi.mocked(source.get).mock.calls.length;
    act(() => publish({ ...running.run, revision: running.run.revision + 1 }));
    await waitFor(() => expect(vi.mocked(source.get).mock.calls.length).toBeGreaterThan(reads));
    view.unmount();
    const remount = render(
      <PageAgentApp pageUiState={pageUiState} researchSource={researchSource()} />,
    );
    expect(remount.container.querySelector(".wa-page-root")).toHaveAttribute("hidden");
    remount.unmount();
    render(<PageAgentApp pageUiState={new PageUiState()} researchSource={researchSource()} />);
    expect(screen.getByRole("button", { name: "打开 Web Assist" })).toBeVisible();
    host.remove();
  });

  it("keeps saved conversation permissions when an older snapshot arrives later", async () => {
    const old = session("completed", ["newer"]);
    const saved = {
      ...old,
      conversation: ConversationSchema.parse({
        ...old.conversation,
        executionMode: "read_only",
        revision: old.conversation.revision + 1,
      }),
    };
    let publish: Parameters<AgentSource["subscribe"]>[0] | undefined;
    const source = agentSource({
      current: vi.fn(async () => saved),
      list: vi.fn(async () => [saved]),
      get: vi.fn(async () => old),
      setConversationPermission: vi.fn(async () => saved),
      subscribe(listener) {
        publish = listener;
        return () => {};
      },
    });
    render(<PageAgentApp agentSource={source} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await screen.findByRole("button", { name: "会话运行权限：只读" });
    await act(async () => {
      publish?.(old.run);
      await Promise.resolve();
    });
    await waitFor(() => expect(source.get).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "会话运行权限：只读" })).toBeInTheDocument();
  });
  it("loads persisted runtime tasks into the page workbench and disables one", async () => {
    const task = RuntimeTaskSchema.parse({
      id: "daily-check",
      pluginId: "system",
      schedule: { type: "interval", intervalMs: 60_000 },
      action: { type: "agent", instruction: "定时检查页面", trigger: "queue" },
      misfire: "coalesce",
      enabled: true,
      nextRunAt: 60_000,
      failureCount: 0,
      lastStatus: "pending",
      createdAt: 1,
      updatedAt: 1,
    });
    const disabled = RuntimeTaskSchema.parse({ ...task, enabled: false, updatedAt: 2 });
    const runtimeTaskSource = {
      list: vi.fn(async () => [task]),
      cancel: vi.fn(async () => true),
      setEnabled: vi.fn(async () => disabled),
    };
    const user = userEvent.setup();
    render(<PageAgentApp runtimeTaskSource={runtimeTaskSource} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await user.click(screen.getByRole("button", { name: "工作台" }));
    await user.click(screen.getByRole("tab", { name: "任务" }));
    await user.click(screen.getByRole("button", { name: "停用定时任务：定时检查页面" }));

    expect(runtimeTaskSource.setEnabled).toHaveBeenCalledWith("daily-check", false);
    expect(screen.queryByRole("article", { name: "定时检查页面" })).not.toBeInTheDocument();
  });

  it("retries only the final save from the task center", async () => {
    const failed = session("completed", ["执行任务", "任务完成"]);
    const failedRun = AgentRunSchema.parse({
      ...failed.run,
      taskError: {
        message: "会话最终状态未确认保存",
        at: 4,
        retry: { kind: "save" },
      },
    });
    const failedSnapshot = { ...failed, run: failedRun };
    const clearedSnapshot = {
      ...failedSnapshot,
      run: AgentRunSchema.parse({
        ...failedRun,
        taskError: undefined,
        revision: 4,
        eventSequence: 4,
      }),
    };
    const source = agentSource({
      current: vi.fn(async () => failedSnapshot),
      list: vi.fn(async () => [failedSnapshot]),
      retryConversationSave: vi.fn(async () => clearedSnapshot),
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} />);
    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await user.click(screen.getByRole("button", { name: "工作台" }));
    await user.click(screen.getByRole("tab", { name: "任务" }));

    await user.click(screen.getByRole("button", { name: /^重试保存：/u }));
    await waitFor(() => expect(source.retryConversationSave).toHaveBeenCalledWith(failed.run.id));
  });

  it("persistently dismisses a terminal task error from the task center", async () => {
    const failed = session("completed", ["执行任务", "任务完成"]);
    const failedRun = AgentRunSchema.parse({
      ...failed.run,
      taskError: {
        message: "会话最终状态未确认保存",
        at: 4,
        retry: { kind: "save" },
      },
    });
    const failedSnapshot = { ...failed, run: failedRun };
    const clearedSnapshot = {
      ...failedSnapshot,
      run: AgentRunSchema.parse({
        ...failedRun,
        taskError: undefined,
        revision: 4,
        eventSequence: 4,
      }),
    };
    const source = agentSource({
      current: vi.fn(async () => failedSnapshot),
      list: vi.fn(async () => [failedSnapshot]),
      dismissTaskError: vi.fn(async () => clearedSnapshot),
    });
    const user = userEvent.setup();

    render(<PageAgentApp agentSource={source} />);
    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await user.click(screen.getByRole("button", { name: "工作台" }));
    await user.click(screen.getByRole("tab", { name: "任务" }));
    await user.click(screen.getByRole("button", { name: /^清除错误：/u }));

    await waitFor(() => expect(source.dismissTaskError).toHaveBeenCalledWith(failed.run.id));
  });

  it("rehydrates background state when the document returns from BFCache", async () => {
    const source = agentSource({
      current: vi.fn(async () => undefined),
      list: vi.fn(async () => []),
    });
    const extensionSource = {
      readiness: vi.fn(async () => extensionReadiness()),
      openSettings: vi.fn(async () => undefined),
    };
    render(<PageAgentApp agentSource={source} extensionSource={extensionSource} />);
    await waitFor(() => expect(source.current).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledTimes(1));

    const pagehide = new Event("pagehide");
    Object.defineProperty(pagehide, "persisted", { value: true });
    const pageshow = new Event("pageshow");
    Object.defineProperty(pageshow, "persisted", { value: true });
    act(() => {
      window.dispatchEvent(pagehide);
      window.dispatchEvent(pageshow);
    });

    await waitFor(() => expect(source.current).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledTimes(2));
  });

  it("shows the exact pending approval and refuses synthetic approval in the page Agent", async () => {
    const paused = session("paused", ["生成文件", ""]);
    const pending = ToolCallSchema.parse({
      id: createId("tool"),
      runId: paused.run.id,
      name: "create_file",
      arguments: { name: "report.txt", mimeType: "text/plain" },
      capability: {
        scope: "local",
        effect: "reversible-write",
        risk: "medium",
        executor: "background",
        replay: "reconcile",
        permissions: ["storage"],
      },
      definitionDigest: "a".repeat(64),
      status: "planned",
      idempotencyKey: "approval-fixture",
      createdAt: 1,
      updatedAt: 1,
    });
    const resolveApproval = vi.fn(async () => undefined);
    const agents = agentSource({
      current: vi.fn(async () => paused),
      list: vi.fn(async () => [paused]),
      getPendingApproval: vi.fn(async () => pending),
      resolveApproval,
    });
    const user = userEvent.setup();

    render(
      <PageAgentApp
        agentSource={agents}
        extensionSource={{
          readiness: vi.fn(async () => extensionReadiness()),
          openSettings: vi.fn(async () => undefined),
        }}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "打开 Web Assist" }));

    expect(await screen.findByRole("heading", { name: "Agent 请求权限" })).toBeInTheDocument();
    expect(screen.getByText("创建文件")).toBeVisible();
    expect(screen.getByText(/工具：create_file/u)).not.toBeVisible();
    await user.click(screen.getByText("技术信息"));
    expect(screen.getByText(/工具：create_file/u)).toBeVisible();
    expect(screen.getByText(/report\.txt/u)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "批准并继续" }));

    expect(resolveApproval).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Agent 请求权限" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "本会话允许" })).not.toBeInTheDocument();
  });

  it("opens region capture from the configured screenshot shortcut", async () => {
    let resolveCapture!: (frame: { dataUrl: string; width: number; height: number }) => void;
    const pendingCapture = new Promise<{ dataUrl: string; width: number; height: number }>(
      (resolve) => {
        resolveCapture = resolve;
      },
    );
    const captureSource = {
      capture: vi.fn(() => pendingCapture),
      crop: vi.fn(),
      copy: vi.fn(),
      download: vi.fn(),
    };
    const extensionSource = {
      readiness: vi.fn(async () => ({
        ...extensionReadiness({
          ...defaultShortcuts,
          screenshot: "alt+s",
          screenshotMode: "page",
        }),
      })),
      openSettings: vi.fn(async () => undefined),
      savePageLayout: vi.fn(async () => undefined),
    };

    render(<PageAgentApp extensionSource={extensionSource} captureSource={captureSource} />);
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledOnce());
    fireEvent.keyDown(document, { key: "s", altKey: true });
    fireEvent.keyDown(document, { key: "s", altKey: true });
    await waitFor(() => expect(captureSource.capture).toHaveBeenCalledOnce());

    await act(async () => {
      resolveCapture({
        dataUrl: "data:image/png;base64,fixture",
        width: 1280,
        height: 800,
      });
    });
    const dialog = await screen.findByRole("dialog", { name: "区域截图" });
    fireEvent.keyDown(document, { key: "s", altKey: true });
    expect(captureSource.capture).toHaveBeenCalledOnce();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "区域截图" })).toBeNull());
    fireEvent.keyDown(document, { key: "s", altKey: true });

    await waitFor(() => expect(captureSource.capture).toHaveBeenCalledWith("page"));
    await waitFor(() => expect(captureSource.capture).toHaveBeenCalledTimes(2));
    expect(dialog).not.toBeInTheDocument();
    expect(await screen.findByRole("dialog", { name: "区域截图" })).toBeInTheDocument();
  });

  it("routes an Agent screenshot into the open Inline conversation and persists it on send", async () => {
    const screenshot = new File(["pixels"], "capture.png", { type: "image/png" });
    let resolveCrop!: (file: File) => void;
    const pendingCrop = new Promise<File>((resolve) => {
      resolveCrop = resolve;
    });
    const captureSource = {
      capture: vi.fn(async () => ({
        dataUrl: "data:image/png;base64,fixture",
        width: 1_000,
        height: 500,
      })),
      crop: vi.fn(() => pendingCrop),
      copy: vi.fn(),
      download: vi.fn(),
    };
    const extensionSource = {
      readiness: vi.fn(async () =>
        extensionReadiness({
          ...defaultShortcuts,
          screenshot: "alt+s",
          screenshotMode: "page",
        }),
      ),
      openSettings: vi.fn(async () => undefined),
      savePageLayout: vi.fn(async () => undefined),
    };
    const agents = agentSource({
      start: vi.fn(async () => session("completed", ["检查截图", "截图结论"])),
    });
    const artifacts = artifactSource();
    const user = userEvent.setup();
    const view = render(
      <PageAgentApp
        agentSource={agents}
        artifactSource={artifacts.source}
        captureSource={captureSource}
        extensionSource={extensionSource}
        researchSource={researchSource()}
      />,
    );

    act(() => {
      publishShellCommand({
        type: "web-assist.shell.ask-selection",
        selectionText: "需要结合截图分析的文本",
      });
    });
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledOnce());
    fireEvent.keyDown(document, { key: "s", altKey: true });

    const dialog = await screen.findByRole("dialog", { name: "区域截图" });
    const stage = view.container.querySelector<HTMLElement>(".wa-capture-stage");
    if (!stage) throw new Error("capture stage missing");
    vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 1_000,
      bottom: 500,
      width: 1_000,
      height: 500,
      toJSON: () => ({}),
    });
    const pointer = (type: string, x: number, y: number) => {
      const event = new MouseEvent(type, {
        bubbles: true,
        button: 0,
        clientX: x,
        clientY: y,
      });
      Object.defineProperty(event, "pointerId", { value: 1 });
      fireEvent(stage, event);
    };
    pointer("pointerdown", 100, 100);
    pointer("pointermove", 400, 300);
    pointer("pointerup", 400, 300);
    const attachButton = screen.getByRole("button", { name: /交给 Agent/ });
    await user.click(attachButton);
    expect(attachButton).toBeDisabled();
    await user.click(attachButton);
    expect(captureSource.crop).toHaveBeenCalledOnce();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.keyDown(document, { key: "s", altKey: true });
    expect(captureSource.capture).toHaveBeenCalledOnce();

    await act(async () => {
      resolveCrop(screenshot);
    });

    expect(await screen.findByText("capture.png")).toBeInTheDocument();
    expect(dialog).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: "s", altKey: true });
    await waitFor(() => expect(captureSource.capture).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("dialog", { name: "区域截图" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Web Assist 对话" })).not.toBeInTheDocument();
    await user.type(screen.getByRole("combobox", { name: "围绕选区提问" }), "检查截图证据");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));

    await waitFor(() => expect(artifacts.source.create).toHaveBeenCalledWith(screenshot));
    expect(agents.start).toHaveBeenCalledWith(
      expect.stringContaining("检查截图证据"),
      undefined,
      [artifacts.artifactId],
      undefined,
      expect.any(String),
    );
    expect(screen.queryByText("capture.png")).not.toBeInTheDocument();
  });

  it("restores saved launcher and panel geometry from trusted settings", async () => {
    const extensionSource = {
      readiness: vi.fn(async () => ({
        ...extensionReadiness(),
        pageLayout: {
          launcher: { x: 24, y: 32 },
          // Above the 600px panel minimum, so the restore is a pure round trip and not a clamp.
          panel: { x: 140, y: 96, width: 520, height: 620 },
        },
      })),
      openSettings: vi.fn(async () => undefined),
      savePageLayout: vi.fn(async () => undefined),
    };

    render(<PageAgentApp extensionSource={extensionSource} />);
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledOnce());

    const launcher = screen.getByRole("button", { name: "打开 Web Assist" });
    const launcherAnchor = document.querySelector(".wa-fab-anchor");
    if (!(launcherAnchor instanceof HTMLElement)) throw new Error("launcher anchor is missing");
    await waitFor(() => {
      expect(launcherAnchor).toHaveStyle({ left: "24px", top: "32px" });
    });
    fireEvent.click(launcher);
    const panel = screen.getByRole("region", { name: "Web Assist 对话" }).parentElement;
    expect(panel).toHaveStyle({ left: "140px", top: "96px", width: "520px", height: "620px" });
  });

  it("restores an open page panel after the tab reloads", async () => {
    window.sessionStorage.setItem(`wa:page-panel-open:${location.href}`, "1");
    render(<PageAgentApp />);
    expect(await screen.findByRole("region", { name: "Web Assist 对话" })).toBeInTheDocument();
    window.sessionStorage.clear();
  });

  it("covers a narrow viewport instead of leaving a gap above the panel", async () => {
    const originalInnerWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    try {
      render(<PageAgentApp />);
      await userEvent.setup().click(await screen.findByRole("button", { name: "打开 Web Assist" }));
      const panel = screen.getByRole("region", { name: "Web Assist 对话" }).parentElement;
      expect(panel).toHaveStyle({ top: "0px", height: "100dvh", width: "100vw" });
    } finally {
      window.sessionStorage.clear();
      if (originalInnerWidth) Object.defineProperty(window, "innerWidth", originalInnerWidth);
      else Reflect.deleteProperty(window, "innerWidth");
    }
  });

  it("keeps the panel docked right after the viewport passes through the narrow breakpoint", async () => {
    const originalInnerWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const originalInnerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");
    window.sessionStorage.clear();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1_500 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
    try {
      render(<PageAgentApp />);
      await userEvent.setup().click(await screen.findByRole("button", { name: "打开 Web Assist" }));
      const read = () => {
        const panel = screen.getByRole("region", { name: "Web Assist 对话" }).parentElement;
        if (!(panel instanceof HTMLElement)) throw new Error("Page Agent panel is missing");
        return {
          left: Number.parseFloat(panel.style.left),
          width: Number.parseFloat(panel.style.width),
        };
      };

      // Default width for 1500 is 675, docked 12px from the right edge.
      expect(read()).toEqual({ left: 813, width: 675 });

      // 480 is the narrow drawer: full-bleed, and the drawer must not overwrite the geometry.
      act(() => {
        Object.defineProperty(window, "innerWidth", { configurable: true, value: 480 });
        window.dispatchEvent(new Event("resize"));
      });
      const drawer = screen.getByRole("region", { name: "Web Assist 对话" }).parentElement;
      expect(drawer).toHaveStyle({ width: "100vw" });

      // Back at 1500 the panel must return to its right-hand dock, not fall to the left edge.
      act(() => {
        Object.defineProperty(window, "innerWidth", { configurable: true, value: 1_500 });
        window.dispatchEvent(new Event("resize"));
      });
      expect(read()).toEqual({ left: 813, width: 675 });
    } finally {
      window.sessionStorage.clear();
      if (originalInnerWidth) Object.defineProperty(window, "innerWidth", originalInnerWidth);
      else Reflect.deleteProperty(window, "innerWidth");
      if (originalInnerHeight) Object.defineProperty(window, "innerHeight", originalInnerHeight);
      else Reflect.deleteProperty(window, "innerHeight");
    }
  });

  it("lifts the mobile page Agent while the visual viewport is covered by the keyboard", async () => {
    const originalInnerWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const originalInnerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");
    const originalVisualViewport = Object.getOwnPropertyDescriptor(window, "visualViewport");
    const visualViewport = new EventTarget();
    let visualHeight = 844;
    Object.defineProperties(visualViewport, {
      offsetTop: { configurable: true, get: () => 0 },
      height: { configurable: true, get: () => visualHeight },
    });
    window.sessionStorage.clear();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: visualViewport,
    });

    try {
      render(<PageAgentApp />);
      await userEvent.setup().click(await screen.findByRole("button", { name: "打开 Web Assist" }));
      const panel = screen.getByRole("region", { name: "Web Assist 对话" }).parentElement;
      expect(panel).not.toBeNull();

      visualHeight = 360;
      act(() => visualViewport.dispatchEvent(new Event("resize")));
      await waitFor(() => {
        expect(panel).toHaveStyle({ bottom: "484px", height: "344px", minHeight: "344px" });
      });

      visualHeight = 844;
      act(() => visualViewport.dispatchEvent(new Event("resize")));
      await waitFor(() => {
        expect(panel).toHaveStyle({ top: "0px", height: "100dvh" });
      });
    } finally {
      if (originalInnerWidth) Object.defineProperty(window, "innerWidth", originalInnerWidth);
      else Reflect.deleteProperty(window, "innerWidth");
      if (originalInnerHeight) Object.defineProperty(window, "innerHeight", originalInnerHeight);
      else Reflect.deleteProperty(window, "innerHeight");
      if (originalVisualViewport) {
        Object.defineProperty(window, "visualViewport", originalVisualViewport);
      } else {
        Reflect.deleteProperty(window, "visualViewport");
      }
    }
  });

  it("locks host page scroll while the mobile sheet is open and releases it after close", async () => {
    const originalInnerWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    try {
      render(<PageAgentApp />);
      await userEvent.setup().click(await screen.findByRole("button", { name: "打开 Web Assist" }));
      expect(document.body.style.overflow).toBe("hidden");

      // The exit animation keeps the panel mounted, so the lock holds through data-closing.
      await userEvent.setup().click(screen.getByRole("button", { name: "关闭 Web Assist" }));
      expect(document.body.style.overflow).toBe("hidden");

      // Once the 260ms exit window ends, the host page scrolls again.
      await waitFor(() => expect(document.body.style.overflow).toBe(""));
    } finally {
      if (originalInnerWidth) Object.defineProperty(window, "innerWidth", originalInnerWidth);
      else Reflect.deleteProperty(window, "innerWidth");
    }
  });

  it("does not lock host page scroll on desktop where the panel reserves padding instead", async () => {
    render(<PageAgentApp />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "打开 Web Assist" }));
    expect(document.body.style.overflow).toBe("");
    await userEvent.setup().click(screen.getByRole("button", { name: "关闭 Web Assist" }));
    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "Web Assist 对话" })).not.toBeInTheDocument();
    });
    expect(document.body.style.overflow).toBe("");
  });

  it.each([
    [390, 1024],
    [1024, 390],
  ])(
    "updates host layout and scroll locking when the open panel crosses %ipx to %ipx",
    async (from, to) => {
      const originalWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
      const originalRootStyle = document.documentElement.style.cssText;
      const originalBodyStyle = document.body.style.cssText;
      Object.defineProperty(window, "innerWidth", { configurable: true, value: from });
      document.documentElement.style.paddingLeft = "";
      document.documentElement.style.paddingRight = "48px";
      document.body.style.overflow = "auto";
      try {
        const view = render(<PageAgentApp initialDocked />);
        await userEvent.setup().click(screen.getByRole("button", { name: "打开 Web Assist" }));
        expect(document.body.style.overflow).toBe(from <= 480 ? "hidden" : "auto");
        act(() => {
          Object.defineProperty(window, "innerWidth", { configurable: true, value: to });
          window.dispatchEvent(new Event("resize"));
        });
        await waitFor(() =>
          expect(document.body.style.overflow).toBe(to <= 480 ? "hidden" : "auto"),
        );
        if (to <= 480) expect(document.documentElement.style.paddingRight).toBe("48px");
        else
          expect([
            document.documentElement.style.paddingLeft,
            document.documentElement.style.paddingRight,
          ]).not.toEqual(["", "48px"]);
        view.unmount();
        expect(document.body.style.overflow).toBe("auto");
        expect(document.documentElement.style.paddingRight).toBe("48px");
      } finally {
        cleanup();
        document.documentElement.style.cssText = originalRootStyle;
        document.body.style.cssText = originalBodyStyle;
        if (originalWidth) Object.defineProperty(window, "innerWidth", originalWidth);
        else Reflect.deleteProperty(window, "innerWidth");
      }
    },
  );

  it("saves panel geometry after a completed drag", async () => {
    const savePageLayout = vi.fn(async () => undefined);
    const extensionSource = {
      readiness: vi.fn(async () => ({
        ...extensionReadiness(),
        pageLayout: {
          launcher: { x: 900, y: 680 },
          panel: { x: 140, y: 96, width: 520, height: 620 },
        },
      })),
      openSettings: vi.fn(async () => undefined),
      savePageLayout,
    };

    render(<PageAgentApp extensionSource={extensionSource} />);
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    const header = document.querySelector(".wa-chat-header");
    if (!(header instanceof HTMLElement)) throw new Error("Page Agent header is missing");

    fireEvent(header, new MouseEvent("pointerdown", { bubbles: true, clientX: 200, clientY: 120 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 240, clientY: 170 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true }));

    await waitFor(() =>
      expect(savePageLayout).toHaveBeenCalledWith({
        launcher: { x: 900, y: 680 },
        // The drag would land at y=146, but jsdom's 768px viewport leaves only 136 below the
        // 12px gap once the panel is 620px tall, so the move is clamped as designed.
        panel: { x: 180, y: 136, width: 520, height: 620 },
      }),
    );
  });

  it("snaps and saves the launcher without opening the panel", async () => {
    const savePageLayout = vi.fn(async () => undefined);
    const extensionSource = {
      readiness: vi.fn(async () => ({
        ...extensionReadiness(),
        pageLayout: { launcher: { x: 24, y: 32 } },
      })),
      openSettings: vi.fn(async () => undefined),
      savePageLayout,
    };

    render(<PageAgentApp extensionSource={extensionSource} />);
    const launcher = await screen.findByRole("button", { name: "打开 Web Assist" });
    const launcherAnchor = launcher.parentElement;
    expect(launcherAnchor).toHaveClass("wa-fab-anchor");
    await waitFor(() => expect(launcherAnchor).toHaveStyle({ left: "24px", top: "32px" }));

    fireEvent(launcher, new MouseEvent("pointerdown", { bubbles: true, clientX: 30, clientY: 40 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 70, clientY: 90 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true }));

    await waitFor(() =>
      expect(savePageLayout).toHaveBeenCalledWith({
        launcher: { x: 24, y: 82 },
      }),
    );
    expect(screen.queryByRole("region", { name: "Web Assist 对话" })).not.toBeInTheDocument();
  });

  it("clamps a centered Inline Agent back into the viewport after resize", async () => {
    const width = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const height = Object.getOwnPropertyDescriptor(window, "innerHeight");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1_280 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    const nativeRect = HTMLElement.prototype.getBoundingClientRect;
    const measure = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains("wa-inline-agent"))
          return DOMRect.fromRect({ width: 320, height: 160 });
        return nativeRect.call(this);
      });
    try {
      render(<PageAgentApp researchSource={researchSource()} />);
      act(() => {
        publishShellCommand({
          type: "web-assist.shell.ask-selection",
          selectionText: "需要在缩放后保持可见的文本",
        });
      });
      const dialog = await screen.findByRole("dialog", { name: "Inline Agent" });
      // The measured card is centred on the requested position before the viewport shrinks.
      expect(dialog).toHaveStyle({ left: "480px" });

      Object.defineProperty(window, "innerWidth", { configurable: true, value: 600 });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 500 });
      fireEvent(window, new Event("resize"));

      await waitFor(() => expect(dialog).toHaveStyle({ left: "272px" }));
    } finally {
      measure.mockRestore();
      if (width) Object.defineProperty(window, "innerWidth", width);
      if (height) Object.defineProperty(window, "innerHeight", height);
    }
  });

  it("repositions the selection toolbar inside the viewport after resize", async () => {
    const width = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const originalRangeBounds = Object.getOwnPropertyDescriptor(
      Range.prototype,
      "getBoundingClientRect",
    );
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 1_000, top: 300, right: 1_080, bottom: 320, width: 80, height: 20 }),
    });
    const article = document.createElement("p");
    article.textContent = "缩放后仍可操作的选区";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    const currentRange = document.getSelection();
    currentRange?.removeAllRanges();
    currentRange?.addRange(range);
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1_280 });
    try {
      render(<PageAgentApp />);
      fireEvent(
        document,
        new MouseEvent("pointerup", { bubbles: true, clientX: 1_080, clientY: 320 }),
      );
      const toolbar = screen.getByRole("toolbar", { name: /缩放后仍可操作的选区/ });
      expect(toolbar).toHaveStyle({ left: "952px" });
      expect((toolbar as HTMLElement).style.left).toBe(`${1_280 - 320 - 8}px`);

      Object.defineProperty(window, "innerWidth", { configurable: true, value: 600 });
      fireEvent(window, new Event("resize"));

      await waitFor(() => expect(toolbar).toHaveStyle({ left: "272px" }));
    } finally {
      article.remove();
      document.getSelection()?.removeAllRanges();
      if (width) Object.defineProperty(window, "innerWidth", width);
      if (originalRangeBounds) {
        Object.defineProperty(Range.prototype, "getBoundingClientRect", originalRangeBounds);
      } else {
        Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
      }
    }
  });

  it("repositions the selection toolbar while scrolling and hides it after the selection leaves the viewport", async () => {
    const originalRangeBounds = Object.getOwnPropertyDescriptor(
      Range.prototype,
      "getBoundingClientRect",
    );
    let bounds = { left: 120, top: 300, right: 220, bottom: 320, width: 100, height: 20 };
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => bounds,
    });
    const article = document.createElement("p");
    article.textContent = "随页面滚动重新定位的选区";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    const currentRange = document.getSelection();
    currentRange?.removeAllRanges();
    currentRange?.addRange(range);

    try {
      render(<PageAgentApp />);
      fireEvent(
        document,
        new MouseEvent("pointerup", { bubbles: true, clientX: 220, clientY: 320 }),
      );
      const toolbar = screen.getByRole("toolbar", { name: /随页面滚动重新定位的选区/ });
      expect(toolbar).toHaveStyle({ left: "120px", top: "292px" });

      bounds = { left: 240, top: 420, right: 340, bottom: 440, width: 100, height: 20 };
      fireEvent.scroll(document);

      await waitFor(() => expect(toolbar).toHaveStyle({ left: "240px", top: "412px" }));

      bounds = { left: 240, top: 800, right: 340, bottom: 820, width: 100, height: 20 };
      fireEvent.scroll(document);

      await waitFor(() => expect(screen.queryByRole("toolbar")).not.toBeInTheDocument());
    } finally {
      article.remove();
      document.getSelection()?.removeAllRanges();
      if (originalRangeBounds) {
        Object.defineProperty(Range.prototype, "getBoundingClientRect", originalRangeBounds);
      } else {
        Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
      }
    }
  });

  it("loads page shortcuts on mount and hides the selection toolbar for the current site", async () => {
    const article = document.createElement("p");
    article.textContent = "由网站处理的选区";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const extensionSource = {
      readiness: vi.fn(async () =>
        extensionReadiness({
          ...defaultShortcuts,
          hostSelectionBySite: { [location.hostname]: true },
        }),
      ),
      openSettings: vi.fn(async () => undefined),
    };

    render(<PageAgentApp extensionSource={extensionSource} />);
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledOnce());
    fireEvent.pointerUp(document);

    expect(screen.queryByRole("toolbar", { name: /选中文本/ })).not.toBeInTheDocument();
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("uses the pointer position when a browser reports a zero-size selection rectangle", () => {
    const article = document.createElement("p");
    article.textContent = "零尺寸选区";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    Object.defineProperty(range, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    });
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    render(<PageAgentApp />);

    fireEvent(document, new MouseEvent("pointerup", { bubbles: true, clientX: 700, clientY: 420 }));

    expect(screen.getByRole("toolbar", { name: /零尺寸选区/ })).toHaveStyle({
      left: "696px",
      top: "412px",
    });
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("uses configured panel and highlight shortcuts with the configured highlight color", async () => {
    const article = document.createElement("p");
    article.textContent = "快捷高亮文本";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const research = researchSource({
      createAnnotation: vi.fn(async (input) =>
        AnnotationRecordSchema.parse({
          id: createId("annotation"),
          pageKey: input.pageUrl,
          anchor: input.anchor,
          color: input.color,
          createdAt: 1,
          updatedAt: 1,
        }),
      ),
    });
    const extensionSource = {
      readiness: vi
        .fn()
        .mockResolvedValueOnce(extensionReadiness())
        .mockResolvedValue(
          extensionReadiness({
            ...defaultShortcuts,
            panel: "ctrl+shift+x",
            highlight: "alt+h",
            highlightColor: "green",
          }),
        ),
      openSettings: vi.fn(async () => undefined),
    };

    render(<PageAgentApp researchSource={research} extensionSource={extensionSource} />);
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledOnce());
    await act(async () => {
      await extensionSource.readiness.mock.results[0]?.value;
    });
    window.dispatchEvent(new Event("web-assist:settings-changed"));
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledTimes(2));
    await act(async () => {
      await extensionSource.readiness.mock.results[1]?.value;
    });
    fireEvent.keyDown(document, { key: "x", ctrlKey: true, shiftKey: true });
    expect(screen.getByRole("region", { name: "Web Assist 对话" })).toBeInTheDocument();

    fireEvent.pointerUp(document);
    fireEvent.keyDown(document, { key: "h", altKey: true });
    await waitFor(() =>
      expect(research.createAnnotation).toHaveBeenCalledWith(
        expect.objectContaining({ color: "green" }),
      ),
    );
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("opens annotation editing with the configured note shortcut and default color", async () => {
    const article = document.createElement("p");
    article.textContent = "快捷批注文本";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const extensionSource = {
      readiness: vi.fn(async () =>
        extensionReadiness({ ...defaultShortcuts, note: "ctrl+n", noteColor: "pink" }),
      ),
      openSettings: vi.fn(async () => undefined),
    };
    const research = researchSource();

    render(<PageAgentApp researchSource={research} extensionSource={extensionSource} />);
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledOnce());
    fireEvent.pointerUp(document);
    fireEvent.keyDown(document, { key: "n", ctrlKey: true });

    expect(await screen.findByRole("dialog", { name: "编辑批注" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "粉色批注" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "保存批注" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("注释内容不能为空");
    expect(research.createAnnotation).not.toHaveBeenCalled();
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("edits an exact V3 note without losing its draft on a revision conflict", async () => {
    const article = document.createElement("p");
    article.textContent = "需要修改的批注";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const record = PageAnnotationRecordSchema.parse({
      schemaVersion: 3,
      id: createId("annotation"),
      pageKey: location.href,
      target: {
        kind: "text",
        anchor: {
          exact: text.data,
          prefix: "",
          suffix: "",
          startHint: 0,
          endHint: text.data.length,
        },
      },
      presentation: { style: "note", color: "pink" },
      content: { sections: [{ title: "注释", markdown: "原备注" }] },
      purpose: "note",
      revision: 2,
      createdAt: 1,
      updatedAt: 2,
      provenance: { source: "user" },
      tombstone: false,
    });
    const source = researchSource({
      listPageAnnotations: vi.fn(async () => [record]),
      updatePageAnnotation: vi.fn(async () => {
        throw new Error("REVISION_CONFLICT");
      }),
    });
    render(<PageAgentApp researchSource={source} />);

    fireEvent.pointerUp(document);
    await userEvent.click(await screen.findByRole("button", { name: "注释" }));

    const editor = await screen.findByRole("dialog", { name: "编辑批注" });
    const note = within(editor).getByRole("textbox", { name: "批注备注" });
    expect(note).toHaveValue("原备注");
    await userEvent.clear(note);
    await userEvent.type(note, "保留这份草稿");
    await userEvent.click(within(editor).getByRole("button", { name: "保存批注" }));

    expect(await screen.findByText("注释已被更新，请重新打开后重试")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "编辑批注" })).toBeInTheDocument();
    expect(
      within(screen.getByRole("dialog", { name: "编辑批注" })).getByRole("textbox", {
        name: "批注备注",
      }),
    ).toHaveValue("保留这份草稿");
    expect(source.updatePageAnnotation).toHaveBeenCalledWith(
      record,
      expect.objectContaining({
        presentation: expect.objectContaining({ style: "note" }),
        purpose: "note",
        content: expect.objectContaining({
          sections: [{ title: "注释", markdown: "保留这份草稿" }],
        }),
      }),
    );

    const holdPointer = (type: "pointerdown" | "pointerup", x: number) => {
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: 12 });
      Object.defineProperties(event, {
        pointerId: { value: 7 },
        pointerType: { value: "mouse" },
        isPrimary: { value: true },
      });
      fireEvent(article, event);
    };
    document.getSelection()?.removeAllRanges();
    fireEvent.keyDown(document, { key: "Alt", repeat: false });
    holdPointer("pointerdown", 10);
    document.getSelection()?.addRange(range);
    holdPointer("pointerup", 40);
    expect(screen.getByRole("dialog", { name: "编辑批注" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "解释" })).not.toBeInTheDocument();

    const originalUrl = location.href;
    history.pushState({}, "", "/spa-note-next");
    await waitFor(() => expect(source.listAnnotations).toHaveBeenCalledWith(location.href), {
      timeout: 1_500,
    });
    expect(screen.queryByRole("dialog", { name: "编辑批注" })).not.toBeInTheDocument();
    history.replaceState({}, "", new URL(originalUrl).pathname);
  });

  it("uses the configured translation shortcut for the active selection", async () => {
    const article = document.createElement("p");
    article.textContent = "translate with shortcut";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const research = researchSource({
      complete: vi.fn(async () => ({ text: "快捷键译文", model: "translation-model" })),
    });
    const extensionSource = {
      readiness: vi.fn(async () => extensionReadiness({ ...defaultShortcuts, translate: "alt+g" })),
      openSettings: vi.fn(async () => undefined),
    };

    render(<PageAgentApp researchSource={research} extensionSource={extensionSource} />);
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledOnce());
    fireEvent.pointerUp(document);
    fireEvent.keyDown(document, { key: "g", altKey: true });

    expect(await screen.findByText("快捷键译文")).toBeInTheDocument();
    expect(research.complete).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "translate",
        text: "translate with shortcut",
        targetLanguage: "zh-CN",
        pageUrl: location.href,
        context: expect.objectContaining({ paragraph: "translate with shortcut" }),
      }),
    );
    expect(research.createResearchAnchor).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "translation",
        content: "正在翻译…关闭卡片后仍会继续。",
        model: "pending",
        targetLanguage: "zh-CN",
      }),
    );
    expect(research.updateResearchTranslation).toHaveBeenCalledWith(
      expect.any(String),
      {
        content: "快捷键译文",
        model: "translation-model",
        readingAid: null,
      },
      // 归属校验需要 pageUrl，否则服务端无法确认这次写入属于当前页面。
      expect.any(String),
    );
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("reloads page research records after SPA navigation", async () => {
    const originalUrl = location.href;
    const research = researchSource();
    render(<PageAgentApp researchSource={research} />);
    await waitFor(() => expect(research.listAnnotations).toHaveBeenCalledWith(originalUrl));

    history.pushState({}, "", "/spa-next");

    await waitFor(
      () => {
        expect(research.listAnnotations).toHaveBeenCalledWith(location.href);
        expect(research.listResearchAnchors).toHaveBeenCalledWith(location.href);
      },
      { timeout: 1_500 },
    );
    history.replaceState({}, "", new URL(originalUrl).pathname);
  });

  it("toggles the page Agent from the browser command event", () => {
    render(<PageAgentApp />);

    act(() => {
      publishShellCommand({ type: "web-assist.shell.toggle" });
    });

    expect(screen.getByRole("region", { name: "Web Assist 对话" })).toBeInTheDocument();
  });

  it("opens the page Agent from an explicit browser command", () => {
    render(<PageAgentApp />);

    act(() => {
      publishShellCommand({ type: "web-assist.shell.open" });
    });

    expect(screen.getByRole("region", { name: "Web Assist 对话" })).toBeInTheDocument();
  });

  it("ignores a page-forged shell-command event that would start an Agent run", async () => {
    const start = vi.fn(async () => session("running", []));
    const agents = agentSource({ start });
    render(<PageAgentApp agentSource={agents} />);

    act(() => {
      window.dispatchEvent(
        new CustomEvent("web-assist:shell-command", {
          detail: { type: "web-assist.shell.ask-ui", question: "伪造的页面提问" },
        }),
      );
    });

    expect(screen.queryByRole("region", { name: "Web Assist 对话" })).toBeNull();
    await Promise.resolve();
    expect(start).not.toHaveBeenCalled();
  });

  it("ignores a page-forged shell-command event that would show a phishing toast", () => {
    render(<PageAgentApp />);

    act(() => {
      window.dispatchEvent(
        new CustomEvent("web-assist:shell-command", {
          detail: { type: "web-assist.shell.notify", message: "页面伪造的通知", kind: "error" },
        }),
      );
    });

    expect(document.querySelector(".wa-page-toast")).toBeNull();
  });

  it("starts an Agent run from the internal shell bus ask-ui command", async () => {
    const start = vi.fn(async (_prompt: string) => session("running", []));
    const agents = agentSource({ start });
    render(<PageAgentApp agentSource={agents} />);

    act(() => {
      publishShellCommand({ type: "web-assist.shell.ask-ui", question: "内部提问" });
    });

    await waitFor(() => expect(vi.mocked(start).mock.calls[0]?.[0]).toBe("内部提问"));
  });

  it("routes a page UI ask-agent action to the conversation that created it", async () => {
    const owner = session("completed", ["原会话"]);
    const selected = session("completed", ["当前选中的其他会话"]);
    const start = vi.fn(async () => owner);
    const agents = agentSource({
      current: vi.fn(async () => selected),
      get: vi.fn(async (runId) => (runId === owner.run.id ? owner : undefined)),
      start,
    });
    render(<PageAgentApp agentSource={agents} />);

    act(() => {
      publishShellCommand({
        type: "web-assist.shell.ask-ui",
        question: "属于原会话的问题",
        conversationId: owner.conversation.id,
        ownerRunId: owner.run.id,
      });
    });

    await waitFor(() => expect(start).toHaveBeenCalled());
    expect(start).toHaveBeenCalledWith(
      "属于原会话的问题",
      owner.run.id,
      [],
      undefined,
      owner.conversation.id,
    );
    expect(agents.enqueue).not.toHaveBeenCalled();
  });

  it("queues page UI follow-ups on the owner run even when another conversation is selected", async () => {
    const owner = session("waiting_model", ["原会话"]);
    const selected = session("completed", ["当前选中的其他会话"]);
    const instruction = QueuedInstructionSchema.parse({
      id: createId("queue"),
      conversationId: owner.conversation.id,
      content: "追加到正在运行的原会话",
      position: 0,
      createdAt: 2,
      updatedAt: 2,
    });
    const agents = agentSource({
      current: vi.fn(async () => selected),
      get: vi.fn(async (runId) => (runId === owner.run.id ? owner : undefined)),
      enqueue: vi.fn(async () => instruction),
      listQueue: vi.fn(async () => [instruction]),
    });
    render(<PageAgentApp agentSource={agents} />);

    act(() => {
      publishShellCommand({
        type: "web-assist.shell.ask-ui",
        question: instruction.content,
        conversationId: owner.conversation.id,
        ownerRunId: owner.run.id,
      });
    });

    await waitFor(() =>
      expect(agents.enqueue).toHaveBeenCalledWith(owner.run.id, instruction.content),
    );
    expect(agents.start).not.toHaveBeenCalled();
  });

  it("shows a page toast from the internal shell bus notify command", async () => {
    render(<PageAgentApp />);

    act(() => {
      publishShellCommand({
        type: "web-assist.shell.notify",
        message: "内部通知",
        kind: "success",
      });
    });

    expect(await screen.findByText("内部通知")).toBeVisible();
  });

  it("does not show a page toast when the side panel accepts the notification", async () => {
    const forward = vi.spyOn(sidePanelNotifications, "forwardPageNotification");
    forward.mockResolvedValue(true);
    try {
      render(<PageAgentApp />);
      await act(async () => {
        publishShellCommand({
          type: "web-assist.shell.notify",
          message: "侧栏专收通知",
          kind: "info",
        });
      });
      expect(forward).toHaveBeenCalledWith(expect.objectContaining({ title: "侧栏专收通知" }));
      expect(screen.queryByText("侧栏专收通知")).not.toBeInTheDocument();
    } finally {
      forward.mockRestore();
    }
  });

  it("surfaces a page compaction failure in the shared retry feedback", async () => {
    const completed = session("completed", ["旧指令", "旧回复", "压缩前最后一条"]);
    const compact = vi.fn(async () => {
      throw new Error("压缩服务不可用");
    });
    const user = userEvent.setup();
    render(
      <PageAgentApp
        agentSource={agentSource({
          current: vi.fn(async () => completed),
          list: vi.fn(async () => [completed]),
          compact,
        })}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "打开 Web Assist" }));
    await screen.findByText("旧回复");
    await user.type(screen.getByRole("combobox", { name: "给 Agent 的指令" }), "/compact{Enter}");
    expect(await screen.findByText("压缩服务不可用")).toBeVisible();
    expect(await screen.findByRole("button", { name: "重试" })).toBeVisible();
    expect(screen.getByText("旧回复")).toBeVisible();
  });

  it("does not let a late compaction receipt pull the panel back to the old conversation", async () => {
    const original = session("completed", ["旧指令", "旧回复", "压缩前最后一条"]);
    const other = session("completed", ["另一个任务", "已切换后的回复"]);
    const pending = Promise.withResolvers<AgentSessionSnapshot>();
    const compact = vi.fn(() => pending.promise);
    const user = userEvent.setup();
    render(
      <PageAgentApp
        agentSource={agentSource({
          current: vi.fn(async () => original),
          list: vi.fn(async () => [original, other]),
          compact,
        })}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "打开 Web Assist" }));
    await screen.findByText("旧回复");
    await user.type(screen.getByRole("combobox", { name: "给 Agent 的指令" }), "/compact{Enter}");
    await waitFor(() => expect(compact).toHaveBeenCalledOnce());

    await user.click(screen.getByRole("button", { name: "工作台" }));
    await user.click(await screen.findByRole("menuitem", { name: "切换到 另一个任务" }));
    expect(await screen.findByText("已切换后的回复")).toBeVisible();

    await act(async () =>
      pending.resolve({
        ...original,
        conversation: { ...original.conversation, revision: original.conversation.revision + 1 },
      }),
    );
    expect(screen.getByText("已切换后的回复")).toBeVisible();
    expect(screen.queryByText("旧回复")).not.toBeInTheDocument();
  });

  it("uses the active conversation title in the compact page Agent header", async () => {
    const current = session("completed", ["页面研究会话", "已完成"]);
    render(
      <PageAgentApp
        agentSource={agentSource({
          current: vi.fn(async () => current),
          list: vi.fn(async () => [current]),
        })}
      />,
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "打开 Web Assist" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));

    expect(await screen.findByRole("heading", { name: "页面研究会话" })).toBeInTheDocument();
  });

  it("renders persisted usage using the active model limits", async () => {
    const current = session("completed", ["页面研究会话", "已完成"]);
    const withUsage = {
      ...current,
      run: AgentRunSchema.parse({
        ...current.run,
        usage: {
          turns: 2,
          inputTokens: 900,
          outputTokens: 100,
          totalTokens: 1_000,
          lastTurnMs: 1_500,
        },
      }),
    };
    const extensionSource = {
      readiness: vi.fn(async () => ({
        providerConfigured: true,
        historyDisplayMode: "context" as const,
        uiMode: "full" as const,
        showUsageStats: true,
        maxTurns: 2_000,
        contextWindow: 1_000_000,
        shortcuts: defaultShortcuts,
      })),
      openSettings: vi.fn(async () => undefined),
    };
    render(
      <PageAgentApp
        agentSource={agentSource({
          current: vi.fn(async () => withUsage),
          list: vi.fn(async () => [withUsage]),
        })}
        extensionSource={extensionSource}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));

    expect(await screen.findByRole("status", { name: "Agent 用量" })).toHaveTextContent(
      "本次轮次 —",
    );
  });

  it("offers an explicit resume action for an interrupted durable run", async () => {
    const interrupted = session("waiting_model", ["继续检查页面"]);
    const recovered = {
      ...interrupted,
      run: AgentRunSchema.parse({ ...interrupted.run, status: "running", updatedAt: 3 }),
    };
    const source = agentSource({
      current: vi.fn(async () => interrupted),
      list: vi.fn(async () => [interrupted]),
      recoveryPending: vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false),
      resolveRecovery: vi.fn(async () => recovered),
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    expect(await screen.findByText("检测到未完成任务")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "继续任务" }));

    await waitFor(() =>
      expect(source.resolveRecovery).toHaveBeenCalledWith(interrupted.run.id, "resume"),
    );
    expect(screen.queryByText("检测到未完成任务")).not.toBeInTheDocument();
  });

  it("allows recovery after reaching the display-only provider turn limit", async () => {
    const interrupted = session("waiting_model", ["继续检查页面"]);
    const atDisplayLimit: AgentSessionSnapshot = {
      ...interrupted,
      run: AgentRunSchema.parse({
        ...interrupted.run,
        usage: {
          turns: 1,
          inputTokens: 100,
          outputTokens: 20,
          totalTokens: 120,
          lastTurnMs: 500,
        },
      }),
    };
    const source = agentSource({
      current: vi.fn(async () => atDisplayLimit),
      list: vi.fn(async () => [atDisplayLimit]),
      recoveryPending: vi.fn(async () => true),
    });
    const extensionSource = {
      readiness: vi.fn(async () => ({
        ...extensionReadiness(),
        maxTurns: 1,
      })),
      openSettings: vi.fn(async () => undefined),
    };
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} extensionSource={extensionSource} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));

    expect(await screen.findByRole("button", { name: "继续任务" })).toBeVisible();
  });

  it("persists the context-menu selection anchor only after starting the question", async () => {
    const article = document.createElement("p");
    article.textContent = "需要询问的文本";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const start = vi.fn<AgentSource["start"]>(async (_prompt, _run, _files, _env, id) =>
      session("running", ["正在讨论选区"], id),
    );
    const agents = agentSource({ start });
    const research = researchSource();
    render(<PageAgentApp agentSource={agents} researchSource={research} />);

    act(() => {
      publishShellCommand({
        type: "web-assist.shell.ask-selection",
        selectionText: "需要询问的文本",
      });
    });

    const composer = await screen.findByRole("combobox", { name: "围绕选区提问" });
    expect(agents.create).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(research.createResearchAnchor).not.toHaveBeenCalled();

    const user = userEvent.setup();
    await user.type(composer, "解释这段话");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));
    await waitFor(() => {
      expect(start).toHaveBeenCalledOnce();
      expect(research.createResearchAnchor).toHaveBeenCalledWith({
        kind: "agent",
        pageUrl: location.href,
        anchor: expect.objectContaining({ exact: "需要询问的文本" }),
        conversationId: start.mock.calls[0]?.[4],
      });
    });
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("keeps a captured selection available after the host clears its native range", async () => {
    const originalRangeBounds = Object.getOwnPropertyDescriptor(
      Range.prototype,
      "getBoundingClientRect",
    );
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 100, top: 100, right: 200, bottom: 120, width: 100, height: 20 }),
    });
    const article = document.createElement("p");
    article.textContent = "宿主页面会主动清除选区";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    try {
      render(<PageAgentApp />);
      fireEvent.pointerUp(document, { clientX: 150, clientY: 110 });

      await screen.findByRole("button", { name: "问 Agent" });
      const getSelection = vi.spyOn(document, "getSelection").mockReturnValue({
        isCollapsed: true,
        rangeCount: 0,
      } as Selection);
      act(() => document.dispatchEvent(new Event("selectionchange")));
      getSelection.mockRestore();

      expect(await screen.findByRole("button", { name: "问 Agent" })).toBeVisible();
      expect(screen.getByText("宿主页面会主动清除选区")).toBeInTheDocument();
    } finally {
      document.getSelection()?.removeAllRanges();
      article.remove();
      if (originalRangeBounds) {
        Object.defineProperty(Range.prototype, "getBoundingClientRect", originalRangeBounds);
      } else {
        Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
      }
    }
  });

  it("does not restore a captured selection after a pointerup far from its Range", async () => {
    const originalRangeBounds = Object.getOwnPropertyDescriptor(
      Range.prototype,
      "getBoundingClientRect",
    );
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 100, top: 100, right: 200, bottom: 120, width: 100, height: 20 }),
    });
    const article = document.createElement("p");
    article.textContent = "只在选区附近恢复";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    let getSelection: ReturnType<typeof vi.spyOn> | undefined;
    try {
      render(<PageAgentApp />);
      fireEvent.pointerUp(document, { clientX: 150, clientY: 110 });
      await screen.findByRole("toolbar", { name: /只在选区附近恢复/ });

      getSelection = vi.spyOn(document, "getSelection").mockReturnValue({
        isCollapsed: true,
        rangeCount: 0,
      } as Selection);
      act(() => fireEvent.pointerUp(document, { clientX: 500, clientY: 500 }));

      expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
    } finally {
      getSelection?.mockRestore();
      document.getSelection()?.removeAllRanges();
      article.remove();
      if (originalRangeBounds) {
        Object.defineProperty(Range.prototype, "getBoundingClientRect", originalRangeBounds);
      } else {
        Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
      }
    }
  });

  it("does not restore a captured selection after its snapshot TTL expires", async () => {
    const originalRangeBounds = Object.getOwnPropertyDescriptor(
      Range.prototype,
      "getBoundingClientRect",
    );
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 100, top: 100, right: 200, bottom: 120, width: 100, height: 20 }),
    });
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const article = document.createElement("p");
    article.textContent = "快照过期后不再恢复";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    let getSelection: ReturnType<typeof vi.spyOn> | undefined;
    try {
      render(<PageAgentApp />);
      fireEvent.pointerUp(document, { clientX: 150, clientY: 110 });
      await screen.findByRole("toolbar", { name: /快照过期后不再恢复/ });

      getSelection = vi.spyOn(document, "getSelection").mockReturnValue({
        isCollapsed: true,
        rangeCount: 0,
      } as Selection);
      now.mockReturnValue(2_501);
      act(() => fireEvent.pointerUp(document, { clientX: 150, clientY: 110 }));

      expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
    } finally {
      getSelection?.mockRestore();
      now.mockRestore();
      document.getSelection()?.removeAllRanges();
      article.remove();
      if (originalRangeBounds) {
        Object.defineProperty(Range.prototype, "getBoundingClientRect", originalRangeBounds);
      } else {
        Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
      }
    }
  });

  it("opens the explanation card after an Alt drag selection", async () => {
    const article = document.createElement("p");
    article.textContent = "Alt 拖选后询问 Agent";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    const setSelection = () => {
      const current = document.getSelection();
      current?.removeAllRanges();
      current?.addRange(range);
    };
    const pointer = (target: Element, type: string, x: number, y: number) => {
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
      Object.defineProperties(event, {
        pointerId: { value: 7 },
        pointerType: { value: "mouse" },
        isPrimary: { value: true },
      });
      fireEvent(target, event);
    };
    const research = researchSource({
      complete: vi.fn(async () => ({ text: "解释结果", model: "translation-model" })),
    });
    render(<PageAgentApp researchSource={research} />);
    fireEvent.keyDown(document, { key: "Alt", repeat: false });
    pointer(article, "pointerdown", 10, 10);
    setSelection();
    pointer(article, "pointerup", 40, 40);

    expect(await screen.findByRole("dialog", { name: "解释" })).toBeInTheDocument();
    expect(await screen.findByText("解释结果")).toBeInTheDocument();
    await waitFor(() =>
      expect(research.complete).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "explain",
          text: "Alt 拖选后询问 Agent",
          context: expect.objectContaining({
            paragraph: "Alt 拖选后询问 Agent",
            title: document.title,
          }),
        }),
      ),
    );
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("aborts an Alt-drag explanation and leaves its page marker retryable", async () => {
    const article = document.createElement("p");
    article.textContent = "Cancel this pending explanation";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    const setSelection = () => {
      const current = document.getSelection();
      current?.removeAllRanges();
      current?.addRange(range);
    };
    const pointer = (target: Element, type: string, x: number, y: number) => {
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y });
      Object.defineProperties(event, {
        pointerId: { value: 7 },
        pointerType: { value: "mouse" },
        isPrimary: { value: true },
      });
      fireEvent(target, event);
    };
    const pending = ResearchAnchorRecordSchema.parse({
      id: createId("research"),
      kind: "explanation",
      pageKey: location.href,
      anchor: { exact: article.textContent, prefix: "", suffix: "", start: 0, end: 6 },
      content: "正在理解…关闭卡片后仍会继续。",
      model: "pending",
      createdAt: 1,
      updatedAt: 1,
    });
    let signal: AbortSignal | undefined;
    const completeStreaming = vi.fn(
      (_input: unknown, _onContent: (value: string) => void, activeSignal?: AbortSignal) =>
        new Promise<{ text: string; model: string }>((_resolve, reject) => {
          if (!activeSignal) throw new Error("Explanation stream did not receive an abort signal");
          signal = activeSignal;
          activeSignal.addEventListener("abort", () => reject(activeSignal.reason), { once: true });
        }),
    );
    const updateResearchTranslation = vi.fn(
      async (_id: string, input: { content: string; model: string; readingAid?: unknown }) =>
        ResearchAnchorRecordSchema.parse({
          ...pending,
          content: input.content,
          model: input.model,
          updatedAt: 2,
        }),
    );
    const research = researchSource({
      createResearchAnchor: vi.fn(async () => pending),
      completeStreaming,
      updateResearchTranslation,
    });
    const user = userEvent.setup();

    try {
      render(<PageAgentApp researchSource={research} />);
      fireEvent.keyDown(document, { key: "Alt", repeat: false });
      pointer(article, "pointerdown", 10, 10);
      setSelection();
      pointer(article, "pointerup", 40, 40);
      await screen.findByRole("dialog", { name: "解释" });
      await waitFor(() => expect(completeStreaming).toHaveBeenCalledOnce());
      await user.click(screen.getByRole("button", { name: "取消解释" }));

      await waitFor(() => expect(signal?.aborted).toBe(true));
      expect(await screen.findByRole("alert")).toHaveTextContent("已取消");
      expect(updateResearchTranslation).toHaveBeenCalledWith(
        pending.id,
        {
          content: "解释已取消，可重新打开页面标记重试。",
          model: "pending",
          readingAid: null,
        },
        expect.any(String),
      );
      expect(article.querySelector("mark.wa-research-text.is-explanation")).toHaveTextContent(
        "Cancel this pending explanation",
      );
    } finally {
      article.remove();
      document.getSelection()?.removeAllRanges();
    }
  });

  it("restores the canonical Inline draft when reopening its persisted page anchor", async () => {
    const originalRangeBounds = Object.getOwnPropertyDescriptor(
      Range.prototype,
      "getBoundingClientRect",
    );
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 120, top: 100, right: 260, bottom: 120, width: 140, height: 20 }),
    });
    const article = document.createElement("p");
    article.textContent = "可恢复的 Inline 原文";
    document.body.append(article);
    const inlineConversation = session("completed", ["解释原文", "已有回答"]);
    const anchor = ResearchAnchorRecordSchema.parse({
      id: createId("research"),
      kind: "agent",
      pageKey: location.href,
      anchor: {
        exact: "可恢复的 Inline 原文",
        prefix: "",
        suffix: "",
        start: 0,
        end: 14,
      },
      conversationId: inlineConversation.conversation.id,
      createdAt: 1,
      updatedAt: 1,
    });
    const agents = agentSource({
      current: vi.fn(async () => inlineConversation),
      list: vi.fn(async () => [inlineConversation]),
    });
    const research = researchSource({
      listResearchAnchors: vi.fn(async () => [anchor]),
      listLibrary: vi.fn(async () => ({ annotations: [], researchAnchors: [anchor] })),
    });
    const user = userEvent.setup();
    try {
      render(<PageAgentApp agentSource={agents} researchSource={research} />);

      const openAnchor = await screen.findByRole("button", { name: "打开已保存 Inline 对话" });
      await user.click(openAnchor);
      const composer = screen.getByRole("combobox", { name: "围绕选区提问" });
      await user.type(composer, "尚未发送的 canonical 草稿");
      await waitFor(() => expect(composer).toHaveValue("尚未发送的 canonical 草稿"));
      await user.click(screen.getByRole("button", { name: "关闭 Inline Agent" }));
      await user.click(openAnchor);

      expect(screen.getByRole("combobox", { name: "围绕选区提问" })).toHaveValue(
        "尚未发送的 canonical 草稿",
      );
    } finally {
      article.remove();
      if (originalRangeBounds) {
        Object.defineProperty(Range.prototype, "getBoundingClientRect", originalRangeBounds);
      } else {
        Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
      }
    }
  });

  it("reopens an exact Inline anchor while a partially overlapping selection starts fresh", async () => {
    document.body.replaceChildren();
    const article = document.createElement("p");
    article.textContent = "可继续讨论的原文";
    document.body.append(article);
    const inlineConversation = session("completed", ["解释原文", "已有回答"]);
    const anchor = ResearchAnchorRecordSchema.parse({
      id: createId("research"),
      kind: "agent",
      pageKey: location.href,
      anchor: {
        exact: "可继续讨论的原文",
        prefix: "",
        suffix: "",
        start: 0,
        end: 8,
      },
      conversationId: inlineConversation.conversation.id,
      createdAt: 1,
      updatedAt: 1,
    });
    const agents = agentSource({
      current: vi.fn(async () => inlineConversation),
      list: vi.fn(async () => [inlineConversation]),
    });
    const research = researchSource({
      listResearchAnchors: vi.fn(async () => [anchor]),
      listLibrary: vi.fn(async () => ({ annotations: [], researchAnchors: [anchor] })),
    });
    const user = userEvent.setup();
    // Production mounts the extension into an isolated root. Keep the app's
    // rendered text out of the DOM quote's prefix/suffix in this fixture too.
    const container = document.createElement("div");
    container.setAttribute("data-web-assist-root", "");
    document.body.append(container);
    render(<PageAgentApp agentSource={agents} researchSource={research} />, { container });

    await waitFor(() =>
      expect(document.querySelector("mark[data-web-assist-research]")).not.toBeNull(),
    );
    const mark = document.querySelector<HTMLElement>("mark[data-web-assist-research]");
    const text = mark?.firstChild;
    if (!(mark instanceof HTMLElement) || !(text instanceof Text)) {
      throw new Error("anchor marker text is missing");
    }
    selectPassage(mark, "原文");
    await user.click(await screen.findByRole("button", { name: "问 Agent" }));
    expect(screen.getByRole("dialog", { name: "Inline Agent" })).toHaveTextContent("原文");
    expect(screen.queryByText("已有回答")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "关闭 Inline Agent" }));
    expect(agents.create).not.toHaveBeenCalled();
    expect(agents.start).not.toHaveBeenCalled();
    expect(research.createResearchAnchor).not.toHaveBeenCalled();

    selectPassage(mark);
    await user.click(await screen.findByRole("button", { name: "问 Agent" }));

    expect(await screen.findByText("已有回答")).toBeInTheDocument();
    expect(agents.create).not.toHaveBeenCalled();
    expect(research.createResearchAnchor).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "关闭 Inline Agent" }));
    selectPassage(mark);
    act(() => {
      publishShellCommand({
        type: "web-assist.shell.ask-selection",
        selectionText: "可继续讨论的原文",
      });
    });
    expect(await screen.findByText("已有回答")).toBeInTheDocument();
    expect(agents.create).not.toHaveBeenCalled();
    expect(research.createResearchAnchor).not.toHaveBeenCalled();
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("drops a stale exact anchor and opens a fresh, unpersisted question", async () => {
    document.body.replaceChildren();
    const article = document.createElement("p");
    article.textContent = "没有会话的残留摘录";
    document.body.append(article);
    const stale = ResearchAnchorRecordSchema.parse({
      id: createId("research"),
      kind: "agent",
      pageKey: location.href,
      anchor: { exact: "没有会话的残留摘录", prefix: "", suffix: "", start: 0, end: 9 },
      conversationId: createId("conversation"),
      createdAt: 1,
      updatedAt: 1,
    });
    const agents = agentSource({ list: vi.fn(async () => []) });
    const research = researchSource({
      listResearchAnchors: vi.fn(async () => [stale]),
      listLibrary: vi.fn(async () => ({ annotations: [], researchAnchors: [stale] })),
    });
    const user = userEvent.setup();
    // Production mounts the extension into an isolated root. Keep the app's
    // rendered text out of the DOM quote's prefix/suffix in this fixture too.
    const container = document.createElement("div");
    container.setAttribute("data-web-assist-root", "");
    document.body.append(container);
    render(<PageAgentApp agentSource={agents} researchSource={research} />, { container });

    await waitFor(() =>
      expect(document.querySelector("mark[data-web-assist-research]")).not.toBeNull(),
    );
    const mark = document.querySelector<HTMLElement>("mark[data-web-assist-research]");
    const text = mark?.firstChild;
    if (!(mark instanceof HTMLElement) || !(text instanceof Text)) {
      throw new Error("anchor marker text is missing");
    }
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    fireEvent.pointerUp(document);
    await user.click(await screen.findByRole("button", { name: "问 Agent" }));

    await waitFor(() =>
      expect(research.deleteResearchAnchor).toHaveBeenCalledWith(stale.id, location.href),
    );
    expect(await screen.findByRole("dialog", { name: "Inline Agent" })).toBeInTheDocument();
    expect(agents.create).not.toHaveBeenCalled();
    expect(research.createResearchAnchor).not.toHaveBeenCalled();
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("persists an explicit Inline draft and reuses its run for the first question", async () => {
    document.body.replaceChildren();
    const article = document.createElement("p");
    article.textContent = "可先保存再继续的原文";
    document.body.append(article);
    const create = vi.fn<AgentSource["create"]>(async (id) => session("created", [], id));
    const start = vi.fn<AgentSource["start"]>(async (_prompt, _run, _files, _env, id) =>
      session("running", ["围绕选区分析", "已开始分析"], id),
    );
    const agents = agentSource({ create, start });
    const research = researchSource();
    const user = userEvent.setup();
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const container = document.createElement("div");
    container.setAttribute("data-web-assist-root", "");
    document.body.append(container);
    render(<PageAgentApp agentSource={agents} researchSource={research} />, { container });

    fireEvent.pointerUp(document);
    await user.click(await screen.findByRole("button", { name: "问 Agent" }));
    expect(create).not.toHaveBeenCalled();
    expect(research.createResearchAnchor).not.toHaveBeenCalled();
    const composer = await screen.findByRole("combobox", { name: "围绕选区提问" });
    await user.type(composer, "分析这段内容");
    expect(create).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "更多提问选项" }));
    await user.click(screen.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => {
      expect(create).toHaveBeenCalledOnce();
      expect(research.createResearchAnchor).toHaveBeenCalledWith({
        kind: "agent",
        pageUrl: location.href,
        anchor: expect.objectContaining({ exact: "可先保存再继续的原文" }),
        conversationId: create.mock.calls[0]?.[0],
      });
    });
    const draft = await create.mock.results[0]?.value;
    if (!draft) throw new Error("Expected the saved draft");
    expect(start).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "关闭 Inline Agent" }));
    const mark = article.querySelector("mark[data-web-assist-research]");
    if (!(mark instanceof HTMLElement)) throw new Error("Expected a saved selection marker");
    selectPassage(mark);
    await user.click(await screen.findByRole("button", { name: "问 Agent" }));
    expect(await screen.findByRole("combobox", { name: "围绕选区提问" })).toHaveValue(
      "分析这段内容",
    );
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));
    await waitFor(() =>
      expect(agents.start).toHaveBeenCalledWith(
        expect.stringContaining("分析这段内容"),
        draft.run.id,
        [],
        expect.objectContaining({
          selection: expect.objectContaining({
            text: "可先保存再继续的原文",
            sourceHost: location.host,
          }),
        }),
        draft.conversation.id,
      ),
    );
    expect(research.createResearchAnchor).toHaveBeenCalledOnce();
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("runs Inline questions through an isolated full Agent conversation", async () => {
    const started = session("completed", ["围绕选区分析", "内联完整 Agent 回答"]);
    const agents = agentSource({ start: vi.fn(async () => started) });
    const research = researchSource();
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={agents} researchSource={research} />);

    act(() => {
      publishShellCommand({
        type: "web-assist.shell.ask-selection",
        selectionText: "需要深入检查的文本",
      });
    });
    await user.type(screen.getByRole("combobox", { name: "围绕选区提问" }), "核对页面证据");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));

    await waitFor(() =>
      expect(agents.start).toHaveBeenCalledWith(
        expect.stringContaining("需要深入检查的文本"),
        undefined,
        [],
        undefined,
        expect.any(String),
      ),
    );
    expect(agents.start).toHaveBeenCalledWith(
      expect.stringContaining("核对页面证据"),
      undefined,
      [],
      undefined,
      expect.any(String),
    );
    expect(research.complete).not.toHaveBeenCalled();
    expect(await screen.findByText("内联完整 Agent 回答")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "打开主会话" }));

    expect(agents.start).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("region", { name: "Web Assist 对话" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "围绕选区分析" })).toBeInTheDocument();
    expect(screen.getByText("内联完整 Agent 回答")).toBeInTheDocument();
  });

  it("restarts Inline edits and regeneration inside the canonical conversation", async () => {
    const original = session("completed", ["解释原文", "原始回答"]);
    const originalUser = original.messages[0];
    const originalAssistant = original.messages[1];
    if (!originalUser || !originalAssistant) throw new Error("Inline message fixtures are missing");
    const editedUser = CanonicalMessageSchema.parse({
      ...originalUser,
      content: "解释原文并给出例子",
      updatedAt: 4,
    });
    const editedAssistant = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: original.conversation.id,
      role: "assistant",
      content: "编辑后的回答",
      createdAt: 5,
      updatedAt: 5,
    });
    const edited: AgentSessionSnapshot = {
      run: AgentRunSchema.parse({
        ...original.run,
        id: createId("run"),
        sessionId: createId("session"),
        revision: 3,
        eventSequence: 3,
        createdAt: 4,
        updatedAt: 5,
      }),
      conversation: ConversationSchema.parse({
        ...original.conversation,
        messageIds: [editedUser.id, editedAssistant.id],
        revision: original.conversation.revision + 1,
        updatedAt: 5,
      }),
      messages: [editedUser, editedAssistant],
    };
    const regenerated: AgentSessionSnapshot = {
      run: AgentRunSchema.parse({
        ...original.run,
        id: createId("run"),
        sessionId: createId("session"),
        status: "running",
        revision: 2,
        eventSequence: 2,
        createdAt: 6,
        updatedAt: 6,
      }),
      conversation: ConversationSchema.parse({
        ...edited.conversation,
        messageIds: [editedUser.id],
        revision: edited.conversation.revision + 1,
        updatedAt: 6,
      }),
      messages: [editedUser],
    };
    const restart = vi.fn<AgentSource["restart"]>(async (_runId, _messageId, input) =>
      input.action === "edit" ? edited : regenerated,
    );
    const agents = agentSource({
      start: vi.fn(async () => original),
      restart,
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={agents} researchSource={researchSource()} />);

    act(() => {
      publishShellCommand({
        type: "web-assist.shell.ask-selection",
        selectionText: "需要解释的原文",
      });
    });
    await user.type(screen.getByRole("combobox", { name: "围绕选区提问" }), "解释原文");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));
    await screen.findByText("原始回答");

    await user.click(screen.getByRole("button", { name: "编辑这条消息" }));
    const editor = screen.getByRole("textbox", { name: "编辑消息" });
    await user.clear(editor);
    await user.type(editor, "解释原文并给出例子");
    await user.click(screen.getByRole("button", { name: "保存并重新生成" }));
    await waitFor(() =>
      expect(restart).toHaveBeenCalledWith(original.run.id, originalUser.id, {
        action: "edit",
        prompt: "解释原文并给出例子",
      }),
    );
    expect(await screen.findByText("编辑后的回答")).toBeInTheDocument();

    const editedAssistantItem = screen.getByText("编辑后的回答").closest("li");
    if (!editedAssistantItem) throw new Error("Edited Inline assistant message is missing");
    await user.click(within(editedAssistantItem).getByRole("button", { name: "重新生成这条回复" }));
    await waitFor(() =>
      expect(restart).toHaveBeenCalledWith(edited.run.id, editedAssistant.id, {
        action: "regenerate",
      }),
    );
    await waitFor(() => expect(screen.queryByText("编辑后的回答")).not.toBeInTheDocument());
    expect(screen.getByText("解释原文并给出例子")).toBeInTheDocument();
  });

  it("shows Inline approval and refuses synthetic approval", async () => {
    const paused = session("paused", ["生成 Inline 文件", ""]);
    const completed = session("completed", ["生成 Inline 文件", "文件已生成"]);
    const pending = ToolCallSchema.parse({
      id: createId("tool"),
      runId: paused.run.id,
      name: "create_file",
      arguments: { name: "inline-report.txt", mimeType: "text/plain" },
      capability: {
        scope: "local",
        effect: "reversible-write",
        risk: "medium",
        executor: "background",
        replay: "reconcile",
        permissions: ["storage"],
      },
      definitionDigest: "b".repeat(64),
      status: "planned",
      idempotencyKey: "inline-approval-fixture",
      createdAt: 1,
      updatedAt: 1,
    });
    const resolveApproval = vi.fn(async () => undefined);
    const agents = agentSource({
      start: vi.fn(async () => paused),
      getPendingApproval: vi.fn(async () => pending),
      resolveApproval,
      get: vi.fn(async () => completed),
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={agents} researchSource={researchSource()} />);

    act(() => {
      publishShellCommand({
        type: "web-assist.shell.ask-selection",
        selectionText: "需要写入文件的选区",
      });
    });
    await user.type(screen.getByRole("combobox", { name: "围绕选区提问" }), "生成报告文件");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));

    const dialog = screen.getByRole("dialog", { name: "Inline Agent" });
    expect(
      await within(dialog).findByRole("heading", { name: "Agent 请求权限" }),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/inline-report\.txt/u)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "批准并继续" }));

    expect(resolveApproval).not.toHaveBeenCalled();
    expect(within(dialog).getByRole("heading", { name: "Agent 请求权限" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "本会话允许" })).not.toBeInTheDocument();
    expect(within(dialog).queryByText("文件已生成")).not.toBeInTheDocument();
  });

  it("keeps the Inline composer available and queues follow-up instructions while running", async () => {
    const started = session("running", ["正在核对选区"]);
    const queued = QueuedInstructionSchema.parse({
      id: createId("queue"),
      conversationId: started.conversation.id,
      content: "补充核对链接来源",
      position: 0,
      createdAt: 3,
      updatedAt: 3,
    });
    const agents = agentSource({
      start: vi.fn(async () => started),
      enqueue: vi.fn(async () => queued),
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={agents} researchSource={researchSource()} />);

    act(() => {
      publishShellCommand({
        type: "web-assist.shell.ask-selection",
        selectionText: "需要持续检查的文本",
      });
    });
    await user.type(screen.getByRole("combobox", { name: "围绕选区提问" }), "先检查页面");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));

    const composer = await screen.findByRole("combobox", { name: "围绕选区提问" });
    await user.clear(composer);
    await user.type(composer, "补充核对链接来源");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));

    await waitFor(() =>
      expect(agents.enqueue).toHaveBeenCalledWith(
        started.run.id,
        "补充核对链接来源",
        undefined,
        [],
      ),
    );
    expect(screen.getByRole("region", { name: "排队中的指令" })).toHaveTextContent(
      "补充核对链接来源",
    );
    expect(agents.start).toHaveBeenCalledTimes(1);
  });

  it("queues an Inline message together with its attachment while the run is active", async () => {
    const started = session("running", ["正在核对选区"]);
    const enqueue = vi.fn(async (_runId: string, content: string) => ({
      id: createId("queue"),
      conversationId: started.conversation.id,
      content,
      artifactIds: [] as never[],
      position: 0,
      createdAt: 1,
      updatedAt: 1,
    }));
    const agents = agentSource({
      start: vi.fn(async () => started),
      enqueue,
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={agents} researchSource={researchSource()} />);

    act(() => {
      publishShellCommand({
        type: "web-assist.shell.ask-selection",
        selectionText: "需要持续检查的文本",
      });
    });
    const composer = screen.getByRole("combobox", { name: "围绕选区提问" });
    await user.type(composer, "先检查页面");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));
    const file = new File(["evidence"], "inline-evidence.png", { type: "image/png" });
    await user.upload(screen.getByLabelText("添加 Inline 附件"), file);
    expect(await screen.findByText("inline-evidence.png")).toBeInTheDocument();
    await user.type(composer, "结合图片继续核对");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));

    await waitFor(() => expect(enqueue).toHaveBeenCalledOnce());
    expect(enqueue).toHaveBeenCalledWith(
      started.run.id,
      "结合图片继续核对",
      undefined,
      expect.arrayContaining([expect.stringMatching(/^artifact_/)]),
    );
    expect(screen.queryByText("带附件的消息请等待当前运行结束")).not.toBeInTheDocument();
  });

  it("adds pasted images to the Inline attachment tray and lets the user remove them", async () => {
    render(<PageAgentApp />);
    act(() => {
      publishShellCommand({
        type: "web-assist.shell.ask-selection",
        selectionText: "需要结合图片判断的文本",
      });
    });
    const image = new File(["pixels"], "clipboard.png", { type: "image/png" });
    const composer = screen.getByRole("combobox", { name: "围绕选区提问" });

    fireEvent.paste(composer, {
      clipboardData: {
        items: [{ kind: "file", type: image.type, getAsFile: () => image }],
      },
    });

    expect(await screen.findByText("clipboard.png")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "移除附件 clipboard.png" }));
    await waitFor(() => expect(screen.queryByText("clipboard.png")).not.toBeInTheDocument());
  });

  it("turns long pasted text into a removable Inline attachment", async () => {
    render(<PageAgentApp />);
    act(() => {
      publishShellCommand({
        type: "web-assist.shell.ask-selection",
        selectionText: "需要结合粘贴资料判断的文本",
      });
    });
    const composer = screen.getByRole("combobox", { name: "围绕选区提问" });

    fireEvent.paste(composer, {
      clipboardData: {
        items: [],
        getData: (type: string) => (type === "text/plain" ? "材料".repeat(2_001) : ""),
      },
    });

    expect(await screen.findByText("粘贴的文本.txt")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "移除附件 粘贴的文本.txt" }));
    await waitFor(() => expect(screen.queryByText("粘贴的文本.txt")).not.toBeInTheDocument());
  });

  it("keeps Inline queue items and exposes every queue action failure", async () => {
    let started: AgentSessionSnapshot | undefined;
    const agents = agentSource({
      start: vi.fn(async (_prompt, _run, _files, _env, id) => {
        started = session("running", ["正在核对选区"], id);
        return started;
      }),
      listQueue: vi.fn(async (runId) =>
        started?.run.id === runId
          ? ["先核对链接来源", "再检查发布日期"].map((content, position) =>
              QueuedInstructionSchema.parse({
                id: createId("queue"),
                conversationId: started?.conversation.id,
                content,
                position,
                createdAt: position + 3,
                updatedAt: position + 3,
              }),
            )
          : [],
      ),
      steerQueued: vi.fn(async () => {
        throw new Error("RPC unavailable");
      }),
      updateQueued: vi.fn(async () => {
        throw new Error("RPC unavailable");
      }),
      removeQueued: vi.fn(async () => {
        throw new Error("RPC unavailable");
      }),
      reorderQueue: vi.fn(async () => {
        throw new Error("RPC unavailable");
      }),
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={agents} researchSource={researchSource()} />);

    act(() => {
      publishShellCommand({
        type: "web-assist.shell.ask-selection",
        selectionText: "需要持续检查的文本",
      });
    });
    await user.type(screen.getByRole("combobox", { name: "围绕选区提问" }), "开始检查");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));
    const queue = await screen.findByRole("region", { name: "排队中的指令" });

    await user.click(screen.getByRole("button", { name: "转为插话：先核对链接来源" }));
    expect(await screen.findByText("无法立即调整方向")).toHaveAttribute("role", "status");

    await user.click(screen.getByRole("button", { name: "编辑：先核对链接来源" }));
    await user.clear(screen.getByRole("textbox", { name: "编辑排队项" }));
    await user.type(screen.getByRole("textbox", { name: "编辑排队项" }), "修改后的来源检查");
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("无法编辑队列项")).toHaveAttribute("role", "status");

    await user.click(screen.getByRole("button", { name: "删除：先核对链接来源" }));
    expect(await screen.findByText("无法删除队列项")).toHaveAttribute("role", "status");

    const firstQueueItem = within(queue).getAllByRole("listitem")[0];
    if (!firstQueueItem) throw new Error("first queue item is missing");
    fireEvent.keyDown(firstQueueItem, {
      key: "ArrowDown",
      altKey: true,
    });
    expect(await screen.findByText("无法调整队列顺序")).toHaveAttribute("role", "status");
    expect(queue).toHaveTextContent("先核对链接来源");
    expect(queue).toHaveTextContent("再检查发布日期");
  });

  it("shows the remembered permission before the first message creates a conversation", async () => {
    const extensionSource = {
      readiness: vi.fn(async () => ({
        providerConfigured: true,
        defaultConversationExecutionMode: "read_only" as const,
        historyDisplayMode: "context" as const,
        uiMode: "full" as const,
        showUsageStats: false,
        maxTurns: 2000,
        contextWindow: 1000000,
        shortcuts: defaultShortcuts,
      })),
      openSettings: vi.fn(async () => undefined),
    };
    render(
      <PageAgentApp
        agentSource={agentSource({
          setConversationPermission: vi.fn(async () => session("created", [])),
        })}
        extensionSource={extensionSource}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    expect(await screen.findByRole("button", { name: "会话运行权限：只读" })).toBeInTheDocument();
  });
  it("does not reopen a closed translation card when its stream finishes late", async () => {
    const gate = Promise.withResolvers<{ text: string; model: string }>();
    let content: (text: string) => void = () => undefined;
    const research = researchSource({
      completeStreaming: vi.fn(async (_input, progress) => {
        content = progress;
        return gate.promise;
      }),
    });
    render(<PageAgentApp researchSource={research} />);
    act(() =>
      publishShellCommand({
        type: "web-assist.shell.translate-selection",
        selectionText: "close selection",
      }),
    );
    await waitFor(() => expect(research.completeStreaming).toHaveBeenCalledOnce());
    act(() => content("译文：预览正文"));
    expect(await screen.findByText("预览正文")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "关闭翻译" }));
    act(() => content("译文：晚到正文"));
    await act(async () => {
      gate.resolve({ text: "译文：晚到最终结果", model: "fixture" });
      await gate.promise;
    });
    expect(screen.queryByRole("dialog", { name: "翻译" })).not.toBeInTheDocument();
  });

  it("streams translation into the card and fences callbacks from an older selection", async () => {
    const first = Promise.withResolvers<{ text: string; model: string }>();
    const second = Promise.withResolvers<{ text: string; model: string }>();
    const progress: Array<(text: string) => void> = [];
    const research = researchSource({
      completeStreaming: vi.fn(async (_input, onContent) => {
        progress.push(onContent);
        return progress.length === 1 ? first.promise : second.promise;
      }),
    });
    render(<PageAgentApp researchSource={research} />);
    const select = (text: string) =>
      act(() =>
        publishShellCommand({ type: "web-assist.shell.translate-selection", selectionText: text }),
      );
    select("first selection");
    await waitFor(() => expect(progress).toHaveLength(1));
    act(() => progress[0]?.("译文：首段正文"));
    expect(await screen.findByText("首段正文")).toBeInTheDocument();
    expect(screen.getByText("首段正文").closest(".wa-xlate-body")).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(screen.queryByRole("button", { name: "打开主会话" })).not.toBeInTheDocument();
    select("second selection");
    await waitFor(() => expect(progress).toHaveLength(2));
    act(() => {
      progress[0]?.("译文：旧请求晚到正文");
      progress[1]?.("译文：新选区正文");
    });
    expect(await screen.findByText("新选区正文")).toBeInTheDocument();
    expect(screen.queryByText("旧请求晚到正文")).not.toBeInTheDocument();
    await act(async () => {
      first.resolve({ text: "旧请求最终结果", model: "fixture" });
      await first.promise;
    });
    expect(screen.queryByText("旧请求最终结果")).not.toBeInTheDocument();
    await act(async () => {
      second.resolve({ text: "译文：最终正文", model: "fixture" });
      await second.promise;
    });
    expect(await screen.findByText("最终正文")).toBeInTheDocument();
    expect(screen.getByText("最终正文").closest(".wa-xlate-body")).toHaveAttribute(
      "aria-busy",
      "false",
    );
    expect(research.complete).not.toHaveBeenCalled();
  });

  it("translates a browser context-menu selection inline", async () => {
    const research = researchSource({
      complete: vi.fn(async () => ({ text: "浏览器入口译文", model: "translation-model" })),
    });
    render(<PageAgentApp researchSource={research} />);

    act(() => {
      publishShellCommand({
        type: "web-assist.shell.translate-selection",
        selectionText: "browser selection",
      });
    });

    expect(await screen.findByText("浏览器入口译文")).toBeInTheDocument();
    expect(research.complete).toHaveBeenCalledWith({
      kind: "translate",
      text: "browser selection",
      targetLanguage: "zh-CN",
      pageUrl: location.href,
    });
  });

  it("persists a browser context-menu highlight from the live selection range", async () => {
    const article = document.createElement("p");
    article.textContent = "需要高亮的文本";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const research = researchSource({
      createAnnotation: vi.fn(async (input) =>
        AnnotationRecordSchema.parse({
          id: createId("annotation"),
          pageKey: input.pageUrl,
          anchor: input.anchor,
          color: input.color,
          createdAt: 1,
          updatedAt: 1,
        }),
      ),
    });
    render(<PageAgentApp researchSource={research} />);

    act(() => {
      publishShellCommand({
        type: "web-assist.shell.highlight-selection",
        selectionText: "需要高亮的文本",
      });
    });

    await waitFor(() =>
      expect(research.createAnnotation).toHaveBeenCalledWith(
        expect.objectContaining({
          pageUrl: location.href,
          color: "yellow",
          anchor: expect.objectContaining({ exact: "需要高亮的文本" }),
        }),
      ),
    );
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("stores a cross-block selection as a grouped annotation batch", async () => {
    const article = document.createElement("article");
    article.innerHTML = "<p>First selected block</p><p>Second selected block</p>";
    document.body.append(article);
    const first = article.querySelector("p")?.firstChild;
    const second = article.querySelectorAll("p")[1]?.firstChild;
    if (!(first instanceof Text) || !(second instanceof Text)) {
      throw new Error("selection fixture is missing text nodes");
    }
    const range = document.createRange();
    range.setStart(first, 0);
    range.setEnd(second, second.length);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const createAnnotationBatch = vi.fn(
      async ({ pageUrl, items }: Parameters<ResearchSource["createAnnotationBatch"]>[0]) =>
        items.map(({ anchor, color, note }) =>
          AnnotationRecordSchema.parse({
            id: createId("annotation"),
            pageKey: pageUrl,
            anchor,
            color,
            ...(note === undefined ? {} : { note }),
            createdAt: 1,
            updatedAt: 1,
          }),
        ),
    );
    const research = researchSource({ createAnnotationBatch });
    render(<PageAgentApp researchSource={research} />);

    act(() => {
      publishShellCommand({
        type: "web-assist.shell.highlight-selection",
        selectionText: range.toString(),
      });
    });

    await waitFor(() => expect(createAnnotationBatch).toHaveBeenCalledOnce());
    expect(createAnnotationBatch).toHaveBeenCalledWith({
      pageUrl: location.href,
      items: [
        expect.objectContaining({
          anchor: expect.objectContaining({ exact: "First selected block" }),
        }),
        expect.objectContaining({
          anchor: expect.objectContaining({ exact: "Second selected block" }),
        }),
      ],
    });
    expect(research.createAnnotation).not.toHaveBeenCalled();
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("persists attachments before starting the run and sends only artifact references", async () => {
    const source = agentSource({
      start: vi.fn(async () => session("running", ["分析附件"])),
    });
    const artifacts = artifactSource();
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} artifactSource={artifacts.source} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await user.upload(
      screen.getByLabelText("添加附件"),
      new File(["evidence"], "evidence.txt", { type: "text/plain" }),
    );
    await user.type(screen.getByRole("combobox", { name: "给 Agent 的指令" }), "分析附件");
    await user.click(screen.getByRole("button", { name: "发送指令" }));

    await waitFor(() => expect(artifacts.source.create).toHaveBeenCalledOnce());
    expect(source.start).toHaveBeenCalledWith(
      "分析附件",
      undefined,
      [artifacts.artifactId],
      expect.objectContaining({ page: expect.any(Object) }),
      expect.any(String),
    );
    await waitFor(() => expect(source.get).toHaveBeenCalledOnce());
  });

  it("keeps a started main Run visible when another surface edits the draft before cleanup", async () => {
    const releaseStart = Promise.withResolvers<void>();
    const started = session("completed", ["并发任务", "任务已经启动"]);
    const start = vi.fn<AgentSource["start"]>(
      async (_prompt, _runId, _artifactIds, _environment, conversationId) => {
        await releaseStart.promise;
        if (!conversationId) throw new Error("start conversation id is missing");
        return {
          ...started,
          run: { ...started.run, conversationId },
          conversation: { ...started.conversation, id: conversationId },
          messages: started.messages.map((message) => ({ ...message, conversationId })),
        };
      },
    );
    const drafts = createMemoryConversationDraftSource();
    const user = userEvent.setup();
    render(
      <PageAgentApp
        agentSource={agentSource({ start })}
        draftSource={drafts}
        researchSource={researchSource()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await user.type(screen.getByRole("combobox", { name: "给 Agent 的指令" }), "提交内容");
    await user.click(screen.getByRole("button", { name: "发送指令" }));
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    const conversationId = start.mock.calls[0]?.[4];
    if (!conversationId) throw new Error("start conversation id is missing");
    const current = await drafts.get(conversationId);
    await drafts.update(conversationId, current.revision, { text: "另一处刚写入的内容" });
    releaseStart.resolve();

    await waitFor(() => {
      expect(screen.getByText("任务已经启动")).toBeInTheDocument();
      expect(screen.getByRole("combobox", { name: "给 Agent 的指令" })).toHaveValue(
        "另一处刚写入的内容",
      );
      expect(screen.queryByText(/启动失败/u)).not.toBeInTheDocument();
    });
  });

  it("keeps a started Inline Run visible when another surface edits the draft before cleanup", async () => {
    const releaseStart = Promise.withResolvers<void>();
    const started = session("completed", ["Inline 并发任务", "Inline 任务已经启动"]);
    const start = vi.fn<AgentSource["start"]>(async () => {
      await releaseStart.promise;
      return started;
    });
    const drafts = createMemoryConversationDraftSource();
    const user = userEvent.setup();
    render(
      <PageAgentApp
        agentSource={agentSource({ start })}
        draftSource={drafts}
        researchSource={researchSource()}
      />,
    );

    act(() => {
      publishShellCommand({
        type: "web-assist.shell.ask-selection",
        selectionText: "并发选区",
      });
    });
    await user.type(screen.getByRole("combobox", { name: "围绕选区提问" }), "提交 Inline 内容");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    const conversationId = start.mock.calls[0]?.[4];
    if (!conversationId) throw new Error("Inline start conversation id is missing");
    const current = await drafts.get(conversationId);
    await drafts.update(conversationId, current.revision, { text: "另一处 Inline 编辑" });
    releaseStart.resolve();

    await waitFor(() => {
      expect(screen.getByText("Inline 任务已经启动")).toBeInTheDocument();
      expect(screen.getByRole("combobox", { name: "围绕选区提问" })).toHaveValue(
        "另一处 Inline 编辑",
      );
      expect(screen.queryByText(/Inline Agent 启动失败/u)).not.toBeInTheDocument();
    });
  });

  it("sends a safe page selection as transient main-Agent context", async () => {
    const article = document.createElement("p");
    article.textContent = "页面中的关键证据与补充说明";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("selection fixture is missing");
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 8);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const source = agentSource({
      start: vi.fn(async () => session("running", ["解释这段"])),
    });
    const user = userEvent.setup();

    render(<PageAgentApp agentSource={source} />);
    fireEvent.pointerUp(document);
    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await user.type(screen.getByRole("combobox", { name: "给 Agent 的指令" }), "解释这段");
    await user.click(screen.getByRole("button", { name: "发送指令" }));

    await waitFor(() =>
      expect(source.start).toHaveBeenCalledWith(
        "解释这段",
        undefined,
        [],
        {
          page: expect.any(Object),
          selection: expect.objectContaining({
            text: "页面中的关键证据",
            elementTag: "p",
            elementText: "页面中的关键证据与补充说明",
          }),
        },
        expect.any(String),
      ),
    );
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("translates a selection inline and promotes the result into the main conversation", async () => {
    const article = document.createElement("p");
    article.textContent = "Text that needs translation";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("fixture");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const research = researchSource({
      complete: vi.fn(async () => ({
        kind: "translation" as const,
        translation: "Translated answer",
        explanation: "这是该选区的简短解释。",
        sources: [{ title: "Reference", url: "https://docs.example.test/reference" }],
        text: "译文：Translated answer\n\n释义：这是该选区的简短解释。",
        model: "translation-model",
      })),
    });
    const source = agentSource({
      start: vi.fn(async () => session("running", ["继续讨论译文"])),
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} researchSource={research} />);

    fireEvent.pointerUp(document);
    await user.click(await screen.findByRole("button", { name: "翻译" }));

    expect(await screen.findByText("Translated answer")).toBeInTheDocument();
    expect(await screen.findByText("这是该选区的简短解释。")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Reference" })).toHaveAttribute(
      "href",
      "https://docs.example.test/reference",
    );
    expect(research.complete).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "translate",
        text: "Text that needs translation",
        targetLanguage: "zh-CN",
        pageUrl: location.href,
        context: expect.objectContaining({ paragraph: "Text that needs translation" }),
      }),
    );
    expect(research.updateResearchTranslation).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        readingAid: {
          kind: "translation",
          translation: "Translated answer",
          explanation: "这是该选区的简短解释。",
          sources: [{ title: "Reference", url: "https://docs.example.test/reference" }],
        },
      }),
      // 归属校验需要 pageUrl。
      expect.any(String),
    );
    await user.click(screen.getByRole("button", { name: "打开主会话" }));
    await waitFor(() =>
      expect(source.start).toHaveBeenCalledWith(
        expect.stringContaining("Translated answer"),
        undefined,
        [],
        expect.objectContaining({ page: expect.any(Object) }),
        expect.any(String),
      ),
    );
  });

  it("labels a Chinese selection as 解释 and shows 释义（已是中文）", async () => {
    const article = document.createElement("p");
    article.textContent = "这是一段中文选区";
    document.body.append(article);
    const research = researchSource({
      complete: vi.fn(async () => ({
        kind: "explanation" as const,
        explanation: "这句话说的是选区内容是中文。",
        text: "释义：这句话说的是选区内容是中文。",
        model: "translation-model",
      })),
    });
    const user = userEvent.setup();
    render(<PageAgentApp researchSource={research} />);

    selectPassage(article);
    // 中文选区不会产生译文，入口必须如实标注为「解释」。
    expect(screen.queryByRole("button", { name: "翻译" })).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "解释" }));

    expect(await screen.findByText("这句话说的是选区内容是中文。")).toBeInTheDocument();
    // 结果标题说明「已是中文」，用户不会误以为是译文或摘要。
    expect(screen.getByText("释义（已是中文）")).toBeInTheDocument();
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("keeps a pending translation anchored after the card is closed", async () => {
    const article = document.createElement("p");
    article.textContent = "Keep translating after close";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("fixture");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const completion = Promise.withResolvers<{ text: string; model: string }>();
    const pending = ResearchAnchorRecordSchema.parse({
      id: createId("research"),
      kind: "translation",
      pageKey: location.href,
      anchor: { exact: article.textContent, prefix: "", suffix: "", start: 0, end: 9 },
      content: "正在翻译…关闭卡片后仍会继续。",
      model: "pending",
      targetLanguage: "zh-CN",
      createdAt: 1,
      updatedAt: 1,
    });
    const research = researchSource({
      complete: vi.fn(() => completion.promise),
      createResearchAnchor: vi.fn(async () => pending),
      updateResearchTranslation: vi.fn(async (_id, input) =>
        ResearchAnchorRecordSchema.parse({ ...pending, ...input, updatedAt: 2 }),
      ),
    });
    const user = userEvent.setup();
    render(<PageAgentApp researchSource={research} />);
    fireEvent.pointerUp(document);
    await user.click(await screen.findByRole("button", { name: "翻译" }));
    await waitFor(() => expect(research.createResearchAnchor).toHaveBeenCalledOnce());
    await user.click(screen.getByRole("button", { name: "关闭翻译" }));
    expect(screen.queryByRole("dialog", { name: "翻译" })).not.toBeInTheDocument();
    completion.resolve({ text: "关闭后得到的译文", model: "translation-model" });
    await waitFor(() =>
      expect(research.updateResearchTranslation).toHaveBeenCalledWith(
        pending.id,
        {
          content: "关闭后得到的译文",
          model: "translation-model",
          readingAid: null,
        },
        expect.any(String),
      ),
    );
    expect(document.querySelector("mark.wa-research-text.is-translation")).toHaveTextContent(
      "Keep translating after close",
    );
    article.remove();
    document.getSelection()?.removeAllRanges();
  });

  it("retranslates an existing selection and updates the persisted anchor in place", async () => {
    const article = document.createElement("p");
    article.textContent = "Retranslate this passage";
    document.body.append(article);
    const text = article.firstChild;
    if (!(text instanceof Text)) throw new Error("fixture");
    const range = document.createRange();
    range.selectNodeContents(text);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    const persisted = ResearchAnchorRecordSchema.parse({
      id: createId("research"),
      kind: "translation",
      pageKey: location.href,
      anchor: { exact: article.textContent, prefix: "", suffix: "", start: 0, end: 9 },
      content: "第一次译文",
      model: "translation-model",
      targetLanguage: "zh-CN",
      createdAt: 1,
      updatedAt: 1,
    });
    const complete = vi
      .fn()
      .mockResolvedValueOnce({ text: "第一次译文", model: "translation-model" })
      .mockResolvedValueOnce({ text: "第二次译文", model: "translation-model-2" });
    const research = researchSource({
      complete,
      createResearchAnchor: vi.fn(async () => persisted),
      updateResearchTranslation: vi.fn(async () => ({
        ...persisted,
        content: "第二次译文",
        model: "translation-model-2",
        updatedAt: 2,
      })),
    });
    const user = userEvent.setup();
    render(<PageAgentApp researchSource={research} />);

    fireEvent.pointerUp(document);
    await user.click(await screen.findByRole("button", { name: "翻译" }));
    expect(await screen.findByText("第一次译文")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "重新翻译" }));

    expect(await screen.findByText("第二次译文")).toBeInTheDocument();
    expect(research.updateResearchTranslation).toHaveBeenCalledWith(
      persisted.id,
      {
        content: "第二次译文",
        model: "translation-model-2",
        readingAid: null,
      },
      expect.any(String),
    );
    expect(research.createResearchAnchor).toHaveBeenCalledOnce();
  });

  it("preserves the saved translation when a replacement request fails", async () => {
    const article = document.createElement("p");
    article.textContent = "Retry without losing the stored translation";
    document.body.append(article);
    const pending = parseTranslationResearchRecord({
      id: createId("research"),
      kind: "translation",
      pageKey: location.href,
      anchor: { exact: article.textContent, prefix: "", suffix: "", start: 0, end: 5 },
      content: "正在翻译…关闭卡片后仍会继续。",
      model: "pending",
      targetLanguage: "zh-CN",
      createdAt: 1,
      updatedAt: 1,
    });
    let stored = pending;
    const complete = vi
      .fn()
      .mockResolvedValueOnce({ text: "已保存译文", model: "translation-model" })
      .mockRejectedValueOnce(new Error("NetworkError: synthetic provider failure"));
    const updateResearchTranslation = vi.fn(
      async (_id: string, input: { content: string; model: string; readingAid?: unknown }) => {
        stored = parseTranslationResearchRecord({
          ...stored,
          content: input.content,
          model: input.model,
          updatedAt: stored.updatedAt + 1,
        });
        return stored;
      },
    );
    const research = researchSource({
      complete,
      createResearchAnchor: vi.fn(async () => stored),
      updateResearchTranslation,
    });
    const user = userEvent.setup();

    try {
      render(<PageAgentApp researchSource={research} />);
      selectPassage(article);
      await user.click(await screen.findByRole("button", { name: "翻译" }));
      expect(await screen.findByText("已保存译文")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "重新翻译" }));

      expect(await screen.findByRole("alert")).toHaveTextContent("重新翻译失败");
      expect(stored.content).toBe("已保存译文");
      expect(updateResearchTranslation).toHaveBeenCalledOnce();
      expect(screen.getByRole("dialog", { name: "翻译" })).toHaveTextContent("已保存译文");
    } finally {
      article.remove();
      document.getSelection()?.removeAllRanges();
    }
  });

  it("surfaces translation persistence failures and lets the user retry", async () => {
    const article = document.createElement("p");
    article.textContent = "Recover a translation after a storage failure";
    document.body.append(article);
    const pending = parseTranslationResearchRecord({
      id: createId("research"),
      kind: "translation",
      pageKey: location.href,
      anchor: { exact: article.textContent, prefix: "", suffix: "", start: 0, end: 7 },
      content: "正在翻译…关闭卡片后仍会继续。",
      model: "pending",
      targetLanguage: "zh-CN",
      createdAt: 1,
      updatedAt: 1,
    });
    let stored = pending;
    const complete = vi
      .fn()
      .mockResolvedValueOnce({ text: "生成但未保存的译文", model: "translation-model" })
      .mockResolvedValueOnce({ text: "重试后保存的译文", model: "translation-model-2" });
    const updateResearchTranslation = vi
      .fn()
      .mockRejectedValueOnce(new Error("Synthetic storage failure"))
      .mockImplementation(
        async (_id: string, input: { content: string; model: string; readingAid?: unknown }) => {
          stored = parseTranslationResearchRecord({
            ...stored,
            content: input.content,
            model: input.model,
            updatedAt: stored.updatedAt + 1,
          });
          return stored;
        },
      );
    const research = researchSource({
      complete,
      createResearchAnchor: vi.fn(async () => stored),
      updateResearchTranslation,
    });
    const user = userEvent.setup();

    try {
      render(<PageAgentApp researchSource={research} />);
      selectPassage(article);
      await user.click(await screen.findByRole("button", { name: "翻译" }));

      expect(await screen.findByText("生成但未保存的译文")).toBeInTheDocument();
      expect(await screen.findByRole("alert")).toHaveTextContent("保存失败");
      expect(stored.content).toBe("正在翻译…关闭卡片后仍会继续。");
      await user.click(screen.getByRole("button", { name: "重新翻译" }));

      expect(await screen.findByText("重试后保存的译文")).toBeInTheDocument();
      expect(stored.content).toBe("重试后保存的译文");
      expect(updateResearchTranslation).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    } finally {
      article.remove();
      document.getSelection()?.removeAllRanges();
    }
  });

  it("updates and deletes persisted annotations from the page Agent", async () => {
    const annotation = AnnotationRecordSchema.parse({
      id: createId("annotation"),
      pageKey: location.href,
      anchor: { exact: "目标文本", prefix: "", suffix: "", start: 0, end: 4 },
      color: "yellow",
      note: "旧备注",
      createdAt: 1,
      updatedAt: 1,
    });
    const updated = AnnotationRecordSchema.parse({
      ...annotation,
      color: "blue",
      note: "新备注",
      updatedAt: 2,
    });
    const research = researchSource({
      listAnnotations: vi.fn(async () => [annotation]),
      listLibrary: vi.fn(async () => ({ annotations: [annotation], researchAnchors: [] })),
      updateAnnotation: vi.fn(async () => updated),
      deleteAnnotation: vi.fn(async () => undefined),
    });
    const user = userEvent.setup();
    render(<PageAgentApp researchSource={research} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await user.click(await screen.findByRole("button", { name: "工作台" }));
    await user.click(screen.getByRole("tab", { name: "摘录" }));
    await user.click(screen.getByRole("button", { name: "编辑注释：目标文本" }));
    await selectOption(user, screen.getByRole("combobox", { name: "编辑批注颜色" }), "blue");
    const note = screen.getByRole("textbox", { name: "编辑批注备注" });
    await user.clear(note);
    await user.type(note, "新备注");
    await user.click(screen.getByRole("button", { name: "保存批注修改" }));

    await waitFor(() =>
      expect(research.updateAnnotation).toHaveBeenCalledWith(
        annotation.id,
        {
          color: "blue",
          note: "新备注",
        },
        location.href,
      ),
    );
    await user.click(screen.getByRole("button", { name: "关闭批注管理" }));
    await user.click(screen.getByRole("button", { name: "工作台" }));
    await user.click(screen.getByRole("button", { name: "删除注释：目标文本" }));
    await user.click(screen.getByRole("button", { name: "确认删除注释：目标文本" }));
    await waitFor(() =>
      expect(research.deleteAnnotation).toHaveBeenCalledWith(annotation.id, location.href),
    );
  });

  it("deletes a bound Inline conversation through its single aggregate transaction", async () => {
    const inlineConversation = session("completed", ["解释原文", "这是解释结果"]);
    const anchor = ResearchAnchorRecordSchema.parse({
      id: createId("research"),
      kind: "agent",
      pageKey: location.href,
      anchor: { exact: "目标原文", prefix: "", suffix: "", start: 0, end: 4 },
      conversationId: inlineConversation.conversation.id,
      createdAt: 1,
      updatedAt: 1,
    });
    const source = agentSource({
      current: vi.fn(async () => inlineConversation),
      list: vi.fn(async () => [inlineConversation]),
      delete: vi.fn(async () => undefined),
    });
    const research = researchSource({
      listResearchAnchors: vi.fn(async () => [anchor]),
      listLibrary: vi.fn(async () => ({ annotations: [], researchAnchors: [anchor] })),
      deleteResearchAnchor: vi.fn(async () => undefined),
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} researchSource={research} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await user.click(await screen.findByRole("button", { name: "工作台" }));
    await user.click(screen.getByRole("tab", { name: "摘录" }));
    await user.click(await screen.findByRole("button", { name: "删除问 Agent：目标原文" }));
    await user.click(screen.getByRole("button", { name: "确认删除问 Agent：目标原文" }));

    await waitFor(() => expect(source.delete).toHaveBeenCalledWith(inlineConversation.run.id));
    expect(research.deleteResearchAnchor).not.toHaveBeenCalled();
    expect(screen.queryByText("目标原文")).not.toBeInTheDocument();
  });

  it("removes the page anchor mark when its conversation is deleted from the chat list", async () => {
    document.body.replaceChildren();
    const article = document.createElement("p");
    article.textContent = "会话删除后不应留下锚点";
    document.body.append(article);
    const inlineConversation = session("completed", ["读取标题"]);
    const anchor = ResearchAnchorRecordSchema.parse({
      id: createId("research"),
      kind: "agent",
      pageKey: location.href,
      anchor: {
        exact: article.textContent,
        prefix: "",
        suffix: "",
        start: 0,
        end: article.textContent.length,
      },
      conversationId: inlineConversation.conversation.id,
      createdAt: 1,
      updatedAt: 1,
    });
    const agents = agentSource({
      current: vi.fn(async () => inlineConversation),
      list: vi.fn(async () => [inlineConversation]),
      delete: vi.fn(async () => undefined),
    });
    const research = researchSource({
      listResearchAnchors: vi.fn(async () => [anchor]),
      listLibrary: vi.fn(async () => ({ annotations: [], researchAnchors: [anchor] })),
    });
    const user = userEvent.setup();
    try {
      render(<PageAgentApp agentSource={agents} researchSource={research} />);
      await waitFor(() =>
        expect(document.querySelector("mark[data-web-assist-research]")).not.toBeNull(),
      );

      await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
      await user.click(await screen.findByRole("button", { name: "工作台" }));
      await user.click(screen.getByRole("button", { name: "会话操作：读取标题" }));
      await user.click(screen.getByRole("menuitem", { name: "删除 读取标题" }));
      await user.click(screen.getByRole("button", { name: "确认删除 读取标题" }));

      await waitFor(() => expect(agents.delete).toHaveBeenCalledWith(inlineConversation.run.id));
      await waitFor(() =>
        expect(document.querySelector("mark[data-web-assist-research]")).toBeNull(),
      );
    } finally {
      article.remove();
    }
  });

  it("tracks run phases and keeps an unseen completion on the launcher", async () => {
    const running = session("running", ["读取标题"]);
    const assistant = CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: running.conversation.id,
      role: "assistant",
      content: "页面标题是 Example",
      createdAt: 3,
      updatedAt: 3,
    });
    const completed: AgentSessionSnapshot = {
      run: AgentRunSchema.parse({
        ...running.run,
        status: "completed",
        revision: 3,
        eventSequence: 3,
      }),
      conversation: ConversationSchema.parse({
        ...running.conversation,
        messageIds: [...running.conversation.messageIds, assistant.id],
        revision: 2,
      }),
      messages: [...running.messages, assistant],
    };
    let publish: (run: typeof running.run) => void = () => undefined;
    const source = agentSource({
      current: vi.fn(async () => undefined),
      start: vi.fn(async () => running),
      get: vi.fn<AgentSource["get"]>().mockResolvedValueOnce(running).mockResolvedValue(completed),
      steer: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      subscribe(listener) {
        publish = listener;
        return () => undefined;
      },
    });
    const extensionSource = {
      readiness: vi.fn(async () => extensionReadiness()),
      openSettings: vi.fn(async () => undefined),
      openCustomTools: vi.fn(async () => undefined),
      reportVisibleConversations: vi.fn(async () => undefined),
    };
    render(<PageAgentApp agentSource={source} extensionSource={extensionSource} />);
    fireEvent.click(screen.getByRole("button", { name: "打开自定义工具设置" }));
    expect(extensionSource.openCustomTools).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "给 Agent 的指令" }), {
      target: { value: "读取标题" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送指令" }));

    await waitFor(() =>
      expect(source.start).toHaveBeenCalledWith(
        "读取标题",
        undefined,
        [],
        expect.objectContaining({ page: expect.any(Object) }),
        expect.any(String),
      ),
    );
    const launcher = document.querySelector(".wa-fab");
    if (!(launcher instanceof HTMLButtonElement)) throw new Error("launcher fixture is missing");
    expect(launcher.querySelectorAll(".af-corners .af-c")).toHaveLength(4);
    expect(launcher.querySelector(".af-core")).toBeInTheDocument();
    await waitFor(() => expect(launcher).toHaveAttribute("data-phase", "responding"));
    await waitFor(() =>
      expect(extensionSource.reportVisibleConversations).toHaveBeenLastCalledWith([
        running.conversation.id,
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: "关闭 Web Assist" }));
    await waitFor(() =>
      expect(extensionSource.reportVisibleConversations).toHaveBeenLastCalledWith([]),
    );
    act(() => publish(completed.run));
    await waitFor(() => expect(source.get).toHaveBeenCalledWith(running.run.id));
    await waitFor(() => expect(launcher).toHaveAttribute("data-outcome", "success"));
    expect(launcher.parentElement).toHaveAttribute("data-state", "done");
  });

  it("plays the panel exit animation before unmounting on close", async () => {
    const running = session("running", ["读取标题"]);
    const source = agentSource({
      current: vi.fn(async () => running),
      list: vi.fn(async () => [running]),
      stop: vi.fn(async () => undefined),
    });
    // Fake timers must wrap userEvent so its own delays advance deterministically.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    try {
      render(<PageAgentApp agentSource={source} />);
      await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
      const panelElement = document.querySelector(".wa-page-panel");
      expect(panelElement).not.toBeNull();
      expect(panelElement).toHaveAttribute("role", "dialog");
      expect(panelElement).toHaveAttribute("aria-label", "Web Assist 面板");
      expect(panelElement).toHaveAttribute("aria-modal", "false");
      expect(screen.getByRole("dialog", { name: "Web Assist 面板" })).toBe(panelElement);

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "关闭 Web Assist" }));
      });
      // During the exit window the panel stays mounted with data-closing.
      const panel = document.querySelector(".wa-page-panel");
      expect(panel).not.toBeNull();
      expect(panel).toHaveAttribute("data-closing");

      await act(async () => {
        vi.advanceTimersByTime(260);
      });
      expect(document.querySelector(".wa-page-panel")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("defaults to floating without modifying documentElement padding, and centered panel never sets padding", async () => {
    const running = session("running", ["读取标题"]);
    const source = agentSource({
      current: vi.fn(async () => running),
      list: vi.fn(async () => [running]),
      stop: vi.fn(async () => undefined),
    });
    const user = userEvent.setup();
    const root = document.documentElement;
    const initialRight = root.style.paddingRight;
    const initialLeft = root.style.paddingLeft;

    // WA-031: Default floating mode does not push page layout
    const view = render(<PageAgentApp agentSource={source} />);
    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    expect(root.style.paddingRight).toBe(initialRight);
    expect(root.style.paddingLeft).toBe(initialLeft);
    view.unmount();
    cleanup();
    // The panel remembers it was open for this document; the second render must start closed.
    window.sessionStorage.clear();

    // WA-031: Centered panel never modifies documentElement padding even when docked
    const centeredReadiness = {
      readiness: async () => ({
        providerConfigured: true,
        pageLayout: { panel: { x: 312, y: 100, width: 400, height: 600 } },
      }),
    };
    render(
      <PageAgentApp
        agentSource={source}
        extensionSource={centeredReadiness as unknown as ExtensionSource}
        initialDocked
      />,
    );
    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    expect(root.style.paddingRight).toBe(initialRight);
    expect(root.style.paddingLeft).toBe(initialLeft);
  });

  it("reserves host layout space beside the panel and restores the page only after unmount", async () => {
    const running = session("running", ["读取标题"]);
    const source = agentSource({
      current: vi.fn(async () => running),
      list: vi.fn(async () => [running]),
      stop: vi.fn(async () => undefined),
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} initialDocked />);
    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));

    const root = document.documentElement;
    // jsdom innerWidth 1024; the default panel sits on the right half → padding-right on <html>.
    expect(root.style.paddingRight).not.toBe("");
    expect(Number.parseFloat(root.style.paddingRight)).toBeLessThanOrEqual(1024 - 480);
    expect(root.style.paddingLeft).toBe("");

    await user.click(screen.getByRole("button", { name: "关闭 Web Assist" }));
    // While the exiting panel is still on screen (data-closing), the host keeps yielding.
    expect(document.querySelector(".wa-page-panel")).not.toBeNull();
    expect(document.querySelector(".wa-page-panel")).toHaveAttribute("data-closing");
    expect(root.style.paddingRight).not.toBe("");

    await waitFor(() => {
      expect(document.querySelector(".wa-page-panel")).toBeNull();
    });
    expect(root.style.paddingRight).toBe("");
    expect(root.style.paddingLeft).toBe("");
  });

  it("preserves the host's existing padding before the panel is opened", () => {
    const root = document.documentElement;
    const originalStyle = root.style.cssText;
    try {
      root.style.setProperty("padding-left", "36px", "important");
      root.style.setProperty("padding-right", "48px", "important");
      render(<PageAgentApp />);
      expect(root.style.paddingLeft).toBe("36px");
      expect(root.style.paddingRight).toBe("48px");
      expect(root.style.getPropertyPriority("padding-left")).toBe("important");
      expect(root.style.getPropertyPriority("padding-right")).toBe("important");
    } finally {
      cleanup();
      root.style.cssText = originalStyle;
    }
  });

  it.each(["close", "unmount"])(
    "restores host padding and its priority after panel %s",
    async (action) => {
      const root = document.documentElement;
      const originalStyle = root.style.cssText;
      try {
        root.style.setProperty("padding-left", "36px", "important");
        root.style.setProperty("padding-right", "48px", "important");
        const view = render(<PageAgentApp initialDocked />);
        await userEvent.setup().click(screen.getByRole("button", { name: "打开 Web Assist" }));
        expect(root.style.paddingRight).not.toBe("48px");
        expect(root.style.paddingLeft).toBe("36px");
        if (action === "close") {
          await userEvent.setup().click(screen.getByRole("button", { name: "关闭 Web Assist" }));
          await waitFor(() => expect(document.querySelector(".wa-page-panel")).toBeNull());
        } else {
          view.unmount();
        }
        expect(root.style.paddingLeft).toBe("36px");
        expect(root.style.paddingRight).toBe("48px");
        expect(root.style.getPropertyPriority("padding-left")).toBe("important");
        expect(root.style.getPropertyPriority("padding-right")).toBe("important");
      } finally {
        cleanup();
        root.style.cssText = originalStyle;
      }
    },
  );

  it("keeps a newer host padding update when the panel unmounts", async () => {
    const root = document.documentElement;
    const originalStyle = root.style.cssText;
    try {
      root.style.paddingRight = "48px";
      const view = render(<PageAgentApp initialDocked />);
      await userEvent.setup().click(screen.getByRole("button", { name: "打开 Web Assist" }));
      root.style.paddingRight = "72px";
      view.unmount();
      expect(root.style.paddingRight).toBe("72px");
    } finally {
      cleanup();
      root.style.cssText = originalStyle;
    }
  });

  it("shows stopping immediately while the main stop request is settling", async () => {
    const running = session("running", ["检查页面"]);
    const stop = vi.fn<AgentSource["stop"]>(() => new Promise<void>(() => undefined));
    const source = agentSource({
      current: vi.fn(async () => running),
      list: vi.fn(async () => [running]),
      stop,
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await user.click(await screen.findByRole("button", { name: "停止任务" }));
    await user.click(await screen.findByRole("button", { name: "确认停止" }));

    expect(stop).toHaveBeenCalledWith(running.run.id);
    expect(screen.getByRole("button", { name: "停止任务" })).toBeDisabled();
    expect(screen.getByRole("status", { name: "Agent 活动" })).toHaveTextContent("停止中");
  });

  it("shows stopping immediately while the Inline stop request is settling", async () => {
    const running = session("running", ["正在核对选区"]);
    const stop = vi.fn<AgentSource["stop"]>(() => new Promise<void>(() => undefined));
    const source = agentSource({
      start: vi.fn(async () => running),
      stop,
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} researchSource={researchSource()} />);
    act(() => {
      publishShellCommand({
        type: "web-assist.shell.ask-selection",
        selectionText: "需要持续检查的文本",
      });
    });
    await user.type(screen.getByRole("combobox", { name: "围绕选区提问" }), "先检查页面");
    await user.click(screen.getByRole("button", { name: "发送 Inline 问题" }));
    await user.click(await screen.findByRole("button", { name: "停止运行" }));
    await user.click(screen.getByRole("button", { name: "确认停止" }));

    expect(stop).toHaveBeenCalledWith(running.run.id);
    expect(screen.getByRole("button", { name: "停止中" })).toBeDisabled();
  });

  it("marks hidden tab outcomes in the title, preserves the favicon, and restores the title on focus", async () => {
    const originalTitle = "E2E 工作台";
    document.title = originalTitle;
    const favicon = document.createElement("link");
    favicon.rel = "icon";
    favicon.setAttribute("href", "/favicon.ico");
    document.head.append(favicon);
    Object.defineProperty(document, "hidden", { configurable: true, value: true });

    const running = session("running", ["检查后台任务"]);
    const completed: AgentSessionSnapshot = {
      ...running,
      run: AgentRunSchema.parse({
        ...running.run,
        status: "completed",
        revision: 3,
        eventSequence: 3,
      }),
    };
    let publish: (run: typeof running.run) => void = () => undefined;
    const source = agentSource({
      current: vi.fn(async () => running),
      list: vi.fn(async () => [running]),
      get: vi.fn(async () => completed),
      subscribe(listener) {
        publish = listener;
        return () => undefined;
      },
    });

    render(<PageAgentApp agentSource={source} />);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "打开 Web Assist，生成回复" })).toHaveAttribute(
        "aria-busy",
        "true",
      ),
    );
    expect(document.title).toBe(originalTitle);
    expect(favicon.getAttribute("href")).toBe("/favicon.ico");
    expect(favicon.dataset.webAssistStatus).toBeUndefined();

    act(() => publish(completed.run));
    await waitFor(() => expect(document.title).toBe(`[完成] ${originalTitle}`));
    expect(favicon.getAttribute("href")).toBe("/favicon.ico");
    expect(favicon.dataset.webAssistStatus).toBeUndefined();

    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    await waitFor(() => expect(document.title).toBe(originalTitle));
    expect(favicon.getAttribute("href")).toBe("/favicon.ico");

    Reflect.deleteProperty(document, "hidden");
    favicon.remove();
  });

  it("shows page toasts when a live Agent run completes", async () => {
    const running = session("running", ["检查页面"]);
    const completed: AgentSessionSnapshot = {
      ...running,
      run: AgentRunSchema.parse({
        ...running.run,
        status: "completed",
        revision: running.run.revision + 1,
        eventSequence: running.run.eventSequence + 1,
      }),
    };
    let publish: (run: typeof running.run) => void = () => undefined;
    const source = agentSource({
      current: vi.fn(async () => running),
      list: vi.fn(async () => [running]),
      get: vi.fn(async () => completed),
      subscribe(listener) {
        publish = listener;
        return () => undefined;
      },
    });

    render(<PageAgentApp agentSource={source} />);
    expect(screen.queryByText("Agent 任务已完成")).not.toBeInTheDocument();

    act(() => publish(completed.run));

    expect(await screen.findByText("Agent 任务已完成")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "通知" })).toBeInTheDocument();
  });

  it("only the execution tab emits a toast for a broadcast run outcome", async () => {
    const running = session("running", ["检查页面"]);
    const completedRun = AgentRunSchema.parse({
      ...running.run,
      status: "completed",
      revision: running.run.revision + 1,
      target: { tabId: 42, url: "https://example.com/" },
    });
    let publish: (run: typeof running.run) => void = () => undefined;
    const source = agentSource({
      getTabId: vi.fn(async () => 7),
      current: vi.fn(async () => running),
      list: vi.fn(async () => [running]),
      get: vi.fn(async () => ({ ...running, run: completedRun })),
      subscribe(listener) {
        publish = listener;
        return () => undefined;
      },
    });
    render(<PageAgentApp agentSource={source} />);
    await waitFor(() => expect(source.getTabId).toHaveBeenCalled());
    await act(async () => publish(completedRun));
    await waitFor(() => expect(source.get).toHaveBeenCalledWith(completedRun.id));
    expect(screen.queryByText("Agent 任务已完成")).not.toBeInTheDocument();
  });

  it("does not show toast when the panel is already open for the active run (WA-014)", async () => {
    const running = session("running", ["检查页面"]);
    const completed: AgentSessionSnapshot = {
      ...running,
      run: AgentRunSchema.parse({
        ...running.run,
        status: "completed",
        revision: running.run.revision + 1,
        eventSequence: running.run.eventSequence + 1,
      }),
    };
    let publish: (run: typeof running.run) => void = () => undefined;
    const source = agentSource({
      current: vi.fn(async () => running),
      list: vi.fn(async () => [running]),
      get: vi.fn(async () => completed),
      subscribe(listener) {
        publish = listener;
        return () => undefined;
      },
    });

    render(<PageAgentApp agentSource={source} />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "打开 Web Assist" }));
    expect(await screen.findByRole("region", { name: "Web Assist 对话" })).toBeInTheDocument();

    act(() => publish(completed.run));

    expect(screen.queryByText("Agent 任务已完成")).not.toBeInTheDocument();
  });

  it("shows a recovery toast for a live runtime_recovered event without a status change", async () => {
    const running = session("running", ["检查页面"]);
    const recovered = AgentRunSchema.parse({
      ...running.run,
      revision: running.run.revision + 1,
      eventSequence: running.run.eventSequence + 1,
    });
    let publish: (run: typeof running.run, eventType?: "runtime_recovered") => void = () =>
      undefined;
    const source = agentSource({
      current: vi.fn(async () => running),
      list: vi.fn(async () => [running]),
      get: vi.fn(async () => ({ ...running, run: recovered })),
      subscribe(listener) {
        publish = listener;
        return () => undefined;
      },
    });

    render(<PageAgentApp agentSource={source} />);
    await waitFor(() => expect(source.current).toHaveBeenCalledOnce());

    act(() => publish(recovered, "runtime_recovered"));

    expect(await screen.findByText("Agent 任务已恢复")).toBeInTheDocument();
  });

  it("shows a start failure instead of silently dropping the instruction", async () => {
    const source = agentSource({
      current: vi.fn(async () => undefined),
      start: vi.fn(async () => {
        throw new Error("请先配置活动模型服务");
      }),
      get: vi.fn(async () => undefined),
      steer: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      subscribe: () => () => undefined,
    });
    render(<PageAgentApp agentSource={source} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "给 Agent 的指令" }), {
      target: { value: "读取标题" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送指令" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "请先连接模型，再发送指令。草稿已为你保留。",
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.queryByText("无法打开设置，请重新加载扩展后重试")).not.toBeInTheDocument();
  });

  it("shows actionable guidance when a background run fails", async () => {
    const failed = session("failed", ["读取标题"]);
    const source = agentSource({
      current: vi.fn(async () => failed),
      list: vi.fn(async () => [failed]),
    });

    render(<PageAgentApp agentSource={source} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Agent 运行失败，请检查模型配置和网络后重试",
    );
  });

  it("reports when the settings surface cannot be opened", async () => {
    const extensionSource = {
      readiness: vi.fn(async () => extensionReadiness()),
      openSettings: vi.fn(async () => {
        throw new Error("side panel unavailable");
      }),
    };
    render(<PageAgentApp extensionSource={extensionSource} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    fireEvent.click(screen.getByRole("button", { name: "打开设置" }));

    expect(await screen.findByText("无法打开设置，请重新加载扩展后重试")).toBeInTheDocument();
  });

  it("routes Page Chat settings and model onboarding directly to Options", async () => {
    const extensionSource = {
      readiness: vi.fn(async () => ({ ...extensionReadiness(), providerConfigured: false })),
      openSettings: vi.fn(async () => undefined),
    };
    const user = userEvent.setup();
    render(<PageAgentApp extensionSource={extensionSource} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await user.click(screen.getByRole("button", { name: "打开设置" }));
    expect(extensionSource.openSettings).toHaveBeenNthCalledWith(1);
    await user.click(await screen.findByRole("button", { name: "连接模型" }));
    expect(extensionSource.openSettings).toHaveBeenNthCalledWith(2, { focus: "model" });
    expect(screen.queryByRole("dialog", { name: "页面设置" })).toBeNull();
  });

  it("wires persisted activity, conversation bodies, every queue, and task actions", async () => {
    const currentBase = session("running", ["当前任务", "正在执行页面快照"]);
    const current: AgentSessionSnapshot = {
      ...currentBase,
      run: AgentRunSchema.parse({
        ...currentBase.run,
        activity: { phase: "tool", detail: "page_snapshot", startedAt: Date.now() - 1_000 },
      }),
    };
    const background = session("running", ["后台抓取", "检查 Cloudflare Tunnel 生产状态"]);
    const queued = session("completed", ["待运行整理", "整理发布记录"]);
    const queuedInstruction = QueuedInstructionSchema.parse({
      id: createId("queue"),
      conversationId: queued.conversation.id,
      content: "生成最终摘要",
      position: 0,
      createdAt: 4,
      updatedAt: 4,
    });
    const stop = vi.fn(async () => undefined);
    const runQueued = vi.fn(async () => queued);
    const listQueue = vi.fn(async (runId: string) =>
      runId === queued.run.id ? [queuedInstruction] : [],
    );
    const source = agentSource({
      current: vi.fn(async () => current),
      list: vi.fn(async () => [current, background, queued]),
      listQueue,
      stop,
      runQueued,
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    expect(await screen.findByRole("status", { name: "Agent 活动" })).toHaveTextContent(
      "page_snapshot",
    );
    await user.click(screen.getByRole("button", { name: "工作台" }));
    const search = screen.getByRole("searchbox", { name: "搜索会话" });
    await user.type(search, "cloudflare tunnel");
    expect(await screen.findByRole("menuitem", { name: "切换到 后台抓取" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "切换到 当前任务" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "任务" }));
    expect(screen.getByRole("article", { name: "待运行整理" })).toHaveTextContent(
      "等待运行1 条待运行",
    );
    await user.click(screen.getByRole("button", { name: "停止任务：后台抓取" }));
    expect(stop).toHaveBeenCalledWith(background.run.id);
    await user.click(screen.getByRole("button", { name: "运行队首消息：待运行整理" }));
    expect(runQueued).toHaveBeenCalledWith(queued.run.id);
    expect(listQueue).toHaveBeenCalledWith(current.run.id);
    expect(listQueue).toHaveBeenCalledWith(background.run.id);
    expect(listQueue).toHaveBeenCalledWith(queued.run.id);
  });

  it("loads, switches, creates, renames, and deletes page conversations through the source", async () => {
    const first = session("completed", ["读取标题", "页面标题是 Example"]);
    const second = session("completed", ["填写表单", "表单已填写"]);
    const draft = session("created", []);
    const renamed: AgentSessionSnapshot = {
      ...second,
      conversation: ConversationSchema.parse({
        ...second.conversation,
        title: "资料整理",
        revision: second.conversation.revision + 1,
      }),
    };
    const source = agentSource({
      current: vi.fn(async () => first),
      list: vi.fn(async () => [first, second]),
      create: vi.fn(async () => draft),
      rename: vi.fn(async () => renamed),
      delete: vi.fn(async () => undefined),
      fork: vi.fn(async () => draft),
      restart: vi.fn(async () => draft),
      start: vi.fn(async () => first),
      get: vi.fn(async () => first),
      steer: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      subscribe: () => () => undefined,
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    expect(await screen.findByText("页面标题是 Example")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "工作台" }));
    await user.click(screen.getByRole("menuitem", { name: "切换到 填写表单" }));
    expect(await screen.findByText("表单已填写")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "工作台" }));
    await user.click(screen.getByRole("button", { name: "会话操作：填写表单" }));
    await user.click(screen.getByRole("menuitem", { name: "重命名 填写表单" }));
    const editor = screen.getByRole("textbox", { name: "重命名会话" });
    await user.clear(editor);
    await user.type(editor, "资料整理");
    await user.click(screen.getByRole("button", { name: "保存会话名称" }));
    await waitFor(() => expect(source.rename).toHaveBeenCalledWith(second.run.id, "资料整理"));

    await user.click(screen.getByRole("button", { name: "新建会话" }));
    await waitFor(() => expect(source.create).toHaveBeenCalledOnce());
    expect(screen.getByTestId("message-scroll-boundary")).toHaveTextContent(
      "想在这个页面上做点什么？",
    );
    // jsdom has no layout, so the CSS that hides one of the two starter lists (the compact
    // composer strip vs. the welcome cards) never applies and both are in the tree.
    expect(screen.getAllByRole("button", { name: "总结当前页" }).length).toBeGreaterThan(0);

    await user.click(screen.getByRole("button", { name: "工作台" }));
    await user.click(screen.getByRole("button", { name: "会话操作：读取标题" }));
    await user.click(screen.getByRole("menuitem", { name: "删除 读取标题" }));
    await user.click(screen.getByRole("button", { name: "确认删除 读取标题" }));
    await waitFor(() => expect(source.delete).toHaveBeenCalledWith(first.run.id));
  });

  it("keeps one conversation entry when continuing it in a new run", async () => {
    const completed = session("completed", ["读取标题", "页面标题是 Example"]);
    const continued: AgentSessionSnapshot = {
      ...completed,
      run: AgentRunSchema.parse({
        ...completed.run,
        id: createId("run"),
        status: "running",
        revision: 1,
        eventSequence: 1,
        updatedAt: 4,
      }),
      conversation: ConversationSchema.parse({
        ...completed.conversation,
        updatedAt: 4,
        revision: completed.conversation.revision + 1,
      }),
    };
    const source = agentSource({
      current: vi.fn(async () => completed),
      list: vi.fn(async () => [completed]),
      start: vi.fn(async () => continued),
      get: vi.fn(async () => undefined),
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await screen.findByText("页面标题是 Example");
    await user.type(screen.getByRole("combobox", { name: "给 Agent 的指令" }), "继续分析");
    await user.click(screen.getByRole("button", { name: "发送指令" }));
    await waitFor(() =>
      expect(source.start).toHaveBeenCalledWith(
        "继续分析",
        completed.run.id,
        [],
        expect.objectContaining({ page: expect.any(Object) }),
        expect.any(String),
      ),
    );
    await user.click(screen.getByRole("button", { name: "工作台" }));

    expect(screen.getAllByRole("menuitem", { name: "切换到 读取标题" })).toHaveLength(1);
  });

  it("refreshes a background conversation without switching the visible transcript", async () => {
    const current = session("completed", ["读取标题", "页面标题是 Example"]);
    const background = session("completed", ["填写表单", "等待执行"]);
    const updated: AgentSessionSnapshot = {
      ...background,
      run: AgentRunSchema.parse({
        ...background.run,
        status: "running",
        revision: background.run.revision + 1,
        eventSequence: background.run.eventSequence + 1,
        updatedAt: 5,
      }),
      conversation: ConversationSchema.parse({
        ...background.conversation,
        updatedAt: 5,
        revision: background.conversation.revision + 1,
      }),
    };
    let publish: (run: typeof background.run) => void = () => undefined;
    const source = agentSource({
      current: vi.fn(async () => current),
      list: vi.fn(async () => [current, background]),
      get: vi.fn(async (runId) => (runId === background.run.id ? updated : undefined)),
      subscribe(listener) {
        publish = listener;
        return () => undefined;
      },
    });
    const user = userEvent.setup();
    render(<PageAgentApp agentSource={source} />);

    await user.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    expect(await screen.findByText("页面标题是 Example")).toBeInTheDocument();
    act(() => publish(updated.run));
    await waitFor(() => expect(source.get).toHaveBeenCalledWith(background.run.id));
    expect(screen.getByText("页面标题是 Example")).toBeInTheDocument();
    expect(screen.queryByText("等待执行")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "工作台" }));
    expect(screen.getByRole("menuitem", { name: "切换到 填写表单" })).toHaveTextContent("运行中");
  });

  it("maps raw provider errors to a Chinese recovery message", async () => {
    const source = agentSource({
      current: vi.fn(async () => undefined),
      start: vi.fn(async () => {
        throw new Error("NetworkError: failed to fetch provider-secret");
      }),
      get: vi.fn(async () => undefined),
      steer: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      subscribe: () => () => undefined,
    });
    render(<PageAgentApp agentSource={source} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "给 Agent 的指令" }), {
      target: { value: "读取标题" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送指令" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Agent 启动失败，请查看错误详情后重试",
    );
    expect(screen.queryByText(/provider-secret/i)).not.toBeInTheDocument();
  });

  it("drops a start failure after the page navigates to another URL", async () => {
    const originalUrl = location.href;
    const pageA = new URL("/agent-error-page-a", originalUrl).href;
    const pageB = new URL("/agent-error-page-b", originalUrl).href;
    history.replaceState({}, "", pageA);
    const source = agentSource({
      current: vi.fn(async () => undefined),
      start: vi.fn(async () => {
        throw new Error("参数无效：permissions.browserControl.acknowledgedAt: missing");
      }),
      subscribe: () => () => undefined,
    });
    try {
      render(<PageAgentApp agentSource={source} />);
      fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
      fireEvent.change(await screen.findByRole("combobox", { name: "给 Agent 的指令" }), {
        target: { value: "读取标题" },
      });
      fireEvent.click(screen.getByRole("button", { name: "发送指令" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("参数无效");
      act(() => {
        history.pushState({}, "", pageB);
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    } finally {
      history.replaceState({}, "", originalUrl);
    }
  });

  it("guides an unconfigured provider before send in the page panel without locking during load", async () => {
    const source = agentSource({
      current: vi.fn(async () => undefined),
      start: vi.fn(async () => session("running", ["不应启动"])),
      subscribe: () => () => undefined,
    });
    // 先用挂起的 promise 模拟加载窗口（providerConfigured === undefined），
    // 再落到 false 验证空状态——组件 state 本来就从 undefined 起步。
    type ReadinessResult = {
      providerConfigured: boolean;
      historyDisplayMode: "context" | "full";
      uiMode: "full" | "mini";
      showUsageStats: boolean;
      maxTurns: number;
      contextWindow: number;
      shortcuts: typeof defaultShortcuts;
    };
    let resolveReadiness: ((value: ReadinessResult) => void) | undefined;
    const extensionSource = {
      readiness: vi.fn(
        () =>
          new Promise<ReadinessResult>((resolve) => {
            resolveReadiness = resolve;
          }),
      ),
      openSettings: vi.fn(async () => undefined),
    };
    render(<PageAgentApp agentSource={source} extensionSource={extensionSource} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalled());

    // 加载中（undefined）：不显示引导，也不锁输入框。
    expect(screen.queryByText("连接一个模型")).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText("告诉我你想在这页面上做什么…")).toBeVisible();

    resolveReadiness?.({
      providerConfigured: false,
      historyDisplayMode: "context",
      uiMode: "full",
      showUsageStats: true,
      maxTurns: 2_000,
      contextWindow: 1_000_000,
      shortcuts: defaultShortcuts,
    });
    expect(await screen.findByRole("status")).toHaveTextContent("连接一个模型");
    expect(screen.getByRole("button", { name: "连接模型" })).toBeVisible();
    expect(screen.queryByPlaceholderText("告诉我你想在这页面上做什么…")).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "连接模型" }));
    expect(extensionSource.openSettings).toHaveBeenCalledOnce();
    expect(source.start).not.toHaveBeenCalled();
  });

  it("refreshes provider readiness when the page Agent opens after settings changed", async () => {
    const started = session("running", ["读取标题"]);
    const source = agentSource({ start: vi.fn(async () => started) });
    const extensionSource = {
      readiness: vi.fn(async () => ({
        providerConfigured: true,
        historyDisplayMode: "context" as const,
        uiMode: "full" as const,
        showUsageStats: true,
        maxTurns: 2_000,
        contextWindow: 1_000_000,
        shortcuts: defaultShortcuts,
      })),
      openSettings: vi.fn(async () => undefined),
    };
    render(<PageAgentApp agentSource={source} extensionSource={extensionSource} />);
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledOnce());

    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalledTimes(2));
    fireEvent.change(screen.getByRole("combobox", { name: "给 Agent 的指令" }), {
      target: { value: "读取标题" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送指令" }));

    await waitFor(() =>
      expect(source.start).toHaveBeenCalledWith(
        "读取标题",
        undefined,
        [],
        expect.objectContaining({ page: expect.any(Object) }),
        expect.any(String),
      ),
    );
    expect(screen.queryByText("配置模型后即可开始使用 Web Assist")).not.toBeInTheDocument();
  });

  it("opens the Mini HUD instead of the panel when uiMode is mini", async () => {
    const settingsSnapshot = publicSettingsSnapshot();
    const settingsSource = {
      load: vi.fn(async () => settingsSnapshot),
      patch: vi.fn(async () => settingsSnapshot),
    };
    const extensionSource = {
      readiness: vi.fn(async () => ({ ...extensionReadiness(), uiMode: "mini" as const })),
      openSettings: vi.fn(async () => undefined),
    };
    render(
      <PageAgentApp
        extensionSource={extensionSource as unknown as ExtensionSource}
        settingsSource={settingsSource}
      />,
    );
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalled());
    expect(await screen.findByRole("textbox", { name: "给 Agent 的指令" })).toBeInTheDocument();
    expect(document.querySelector(".wa-page-panel")).toBeNull();
  });

  it("opens the full panel when leaving mini mode", async () => {
    const settingsSnapshot = publicSettingsSnapshot();
    let mode: "full" | "mini" = "mini";
    const settingsSource = {
      load: vi.fn(async () => settingsSnapshot),
      patch: vi.fn(async () => {
        mode = "full";
        return settingsSnapshot;
      }),
    };
    const extensionSource = {
      readiness: vi.fn(async () => ({ ...extensionReadiness(), uiMode: mode })),
      openSettings: vi.fn(async () => undefined),
    };
    render(
      <PageAgentApp
        extensionSource={extensionSource as unknown as ExtensionSource}
        settingsSource={settingsSource}
      />,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "展开为窗口" }));
    await waitFor(() => expect(document.querySelector(".wa-page-panel")).not.toBeNull());
    await waitFor(() => expect(document.querySelector("[data-mini-hud]")).toBeNull());
    expect(settingsSource.patch).toHaveBeenCalledWith({
      agent: { uiMode: "full" },
      pageLayout: { pageAgentPanelMode: "window" },
    });
  });

  it("follows later external mode changes without reopening a manually hidden mini HUD", async () => {
    let mode: "full" | "mini" = "mini";
    let hudOpen: boolean | undefined = true;
    const settingsSnapshot = publicSettingsSnapshot();
    const settingsSource = {
      load: vi.fn(async () => settingsSnapshot),
      patch: vi.fn(
        async (patch: { agent?: { uiMode?: "full" | "mini"; miniHudOpen?: boolean } }) => {
          if (patch.agent?.uiMode) mode = patch.agent.uiMode;
          if (patch.agent?.miniHudOpen !== undefined) hudOpen = patch.agent.miniHudOpen;
          return settingsSnapshot;
        },
      ),
    };
    const extensionSource = {
      readiness: vi.fn(async () => ({
        ...extensionReadiness(),
        uiMode: mode,
        ...(hudOpen === undefined ? {} : { miniHudOpen: hudOpen }),
      })),
      openSettings: vi.fn(async () => undefined),
    };
    render(
      <PageAgentApp
        extensionSource={extensionSource as unknown as ExtensionSource}
        settingsSource={settingsSource}
      />,
    );
    await userEvent.setup().click(await screen.findByRole("button", { name: "展开为窗口" }));
    await waitFor(() => expect(document.querySelector(".wa-page-panel")).not.toBeNull());
    await waitFor(() => expect(extensionSource.readiness.mock.calls.length).toBeGreaterThan(1));
    mode = "mini";
    act(() => window.dispatchEvent(new Event("web-assist:settings-changed")));
    await waitFor(() =>
      expect(document.querySelector("[data-mini-hud]:not([data-exiting])")).not.toBeNull(),
    );
    fireEvent.click(screen.getByRole("button", { name: "打开 Web Assist" }));
    expect(document.querySelector("[data-mini-hud]")).toBeNull();
    act(() => window.dispatchEvent(new Event("web-assist:settings-changed")));
    await waitFor(() => expect(extensionSource.readiness.mock.calls.length).toBeGreaterThan(2));
    expect(document.querySelector("[data-mini-hud]")).toBeNull();
  });

  it("releases mode-following guards when maximize overtakes a pending Mini-to-window save", async () => {
    const settingsSnapshot = publicSettingsSnapshot();
    const windowSave = Promise.withResolvers<typeof settingsSnapshot>();
    const maxSave = Promise.withResolvers<typeof settingsSnapshot>();
    let mode: "full" | "mini" = "mini";
    const settingsSource = {
      load: vi.fn(async () => settingsSnapshot),
      patch: vi.fn().mockReturnValueOnce(windowSave.promise).mockReturnValueOnce(maxSave.promise),
    };
    const extensionSource = {
      readiness: vi.fn(async () => ({ ...extensionReadiness(), uiMode: mode })),
      openSettings: vi.fn(async () => undefined),
    };
    render(
      <PageAgentApp
        extensionSource={extensionSource as unknown as ExtensionSource}
        settingsSource={settingsSource}
      />,
    );
    const user = userEvent.setup();
    // R8 #16: the mini bar's single exit is 展开为窗口 (plain window mode); clicking twice
    // races two window saves instead of a maximize overtake — the same uiModeSaveSeq guard.
    await user.click(await screen.findByRole("button", { name: "展开为窗口" }));
    await user.click(await screen.findByRole("button", { name: "展开为窗口" }));
    expect(settingsSource.patch).toHaveBeenLastCalledWith({
      agent: { uiMode: "full" },
      pageLayout: { pageAgentPanelMode: "window" },
    });
    mode = "full";
    await act(async () => {
      windowSave.resolve(settingsSnapshot);
      maxSave.resolve(settingsSnapshot);
      await Promise.all([windowSave.promise, maxSave.promise]);
    });
    await waitFor(() => expect(document.querySelector("[data-mini-hud]")).toBeNull());
    mode = "mini";
    act(() => window.dispatchEvent(new Event("web-assist:settings-changed")));
    await waitFor(() =>
      expect(document.querySelector("[data-mini-hud]:not([data-exiting])")).not.toBeNull(),
    );
    expect(screen.queryByRole("dialog", { name: "Web Assist 面板" })).toBeNull();
  });

  it("keeps the maximize shortcut out of text fields but active on page chrome", async () => {
    const settingsSnapshot = publicSettingsSnapshot();
    const settingsSource = {
      load: vi.fn(async () => settingsSnapshot),
      patch: vi.fn(async () => settingsSnapshot),
    };
    const extensionSource = {
      readiness: vi.fn(async () => ({ ...extensionReadiness(), uiMode: "full" as const })),
      openSettings: vi.fn(async () => undefined),
    };
    render(
      <PageAgentApp
        extensionSource={extensionSource as unknown as ExtensionSource}
        settingsSource={settingsSource}
      />,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "打开 Web Assist" }));
    const panel = await waitFor(() => {
      const node = document.querySelector(".wa-page-panel");
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    await waitFor(() => expect(panel).not.toHaveClass("is-maximized"));
    const composer = await waitFor(() => {
      const node = panel.querySelector<HTMLElement>('textarea[aria-label="给 Agent 的指令"]');
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    await user.click(composer);
    expect(composer).toHaveFocus();
    const before = settingsSource.patch.mock.calls.length;

    // The window-level handler must leave the field's keystroke alone: no mode change.
    fireEvent.keyDown(composer, { key: "M", altKey: true, shiftKey: true });
    expect(panel).not.toHaveClass("is-maximized");
    expect(settingsSource.patch.mock.calls.length).toBe(before);

    // Page chrome (a header button) is not a text entry, so the shortcut still works there.
    const headerButton = screen.getByRole("button", { name: "新建会话" });
    headerButton.focus();
    fireEvent.keyDown(headerButton, { key: "M", altKey: true, shiftKey: true });
    await waitFor(() => expect(panel).toHaveClass("is-maximized"));
  });

  it("marks a mounted page panel so surface switches never replay the entrance move", async () => {
    let mode: "full" | "mini" = "mini";
    const settingsSnapshot = publicSettingsSnapshot();
    const settingsSource = {
      load: vi.fn(async () => settingsSnapshot),
      patch: vi.fn(async () => {
        mode = "full";
        return settingsSnapshot;
      }),
    };
    const extensionSource = {
      readiness: vi.fn(async () => ({ ...extensionReadiness(), uiMode: mode })),
      openSettings: vi.fn(async () => undefined),
    };
    render(
      <PageAgentApp
        extensionSource={extensionSource as unknown as ExtensionSource}
        settingsSource={settingsSource}
      />,
    );
    const user = userEvent.setup();
    // Fresh window: the panel has not been shown yet, so the entrance move is still allowed.
    await user.click(await screen.findByRole("button", { name: "展开为窗口" }));
    const panel = await waitFor(() => {
      const node = document.querySelector(".wa-page-panel");
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    await waitFor(() => expect(panel).toHaveAttribute("data-surface-mounted"));

    // Page maximum keeps the same mounted node: the 260ms entrance move must not replay.
    // `data-surface-mounted` is what suppresses `wa-panel-enter` in CSS (jsdom runs no CSS
    // animations, so assert the marker the rule keys off rather than the animation itself).
    await user.click(screen.getByRole("button", { name: "最大化对话面板" }));
    await waitFor(() => expect(panel).toHaveClass("is-maximized"));
    expect(panel).toHaveAttribute("data-surface-mounted");
  });

  it("opens the full panel for approval without persisting uiMode", async () => {
    const settingsSnapshot = publicSettingsSnapshot();
    const settingsSource = {
      load: vi.fn(async () => settingsSnapshot),
      patch: vi.fn(async () => settingsSnapshot),
    };
    const paused = session("paused", ["等待审批"]);
    const pending = ToolCallSchema.parse({
      id: createId("tool"),
      runId: paused.run.id,
      name: "create_file",
      arguments: { name: "report.txt", mimeType: "text/plain" },
      capability: {
        scope: "local",
        effect: "reversible-write",
        risk: "medium",
        executor: "background",
        replay: "reconcile",
        permissions: ["storage"],
      },
      definitionDigest: "a".repeat(64),
      status: "planned",
      idempotencyKey: "approval-fixture",
      createdAt: 1,
      updatedAt: 1,
    });
    const agents = agentSource({
      current: vi.fn(async () => paused),
      list: vi.fn(async () => [paused]),
      getPendingApproval: vi.fn(async () => pending),
    });
    const extensionSource = {
      readiness: vi.fn(async () => ({ ...extensionReadiness(), uiMode: "mini" as const })),
      openSettings: vi.fn(async () => undefined),
    };
    render(
      <PageAgentApp
        agentSource={agents}
        extensionSource={extensionSource as unknown as ExtensionSource}
        settingsSource={settingsSource}
      />,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "去审批" }));
    await waitFor(() => expect(document.querySelector(".wa-page-panel")).not.toBeNull());
    expect(document.querySelector("[data-mini-hud]")).toBeNull();
    expect(settingsSource.patch).not.toHaveBeenCalledWith(
      expect.objectContaining({ agent: { uiMode: "full" } }),
    );
  });

  it("hides the page launcher when the extension is off and restores it when turned back on", async () => {
    let enabled = false;
    const extensionSource = {
      readiness: vi.fn(async () => ({ ...extensionReadiness(), extensionEnabled: enabled })),
      openSettings: vi.fn(async () => undefined),
    };
    render(<PageAgentApp extensionSource={extensionSource as unknown as ExtensionSource} />);
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "打开 Web Assist" })).not.toBeInTheDocument();

    enabled = true;
    act(() => {
      window.dispatchEvent(new Event("web-assist:settings-changed"));
    });
    expect(await screen.findByRole("button", { name: "打开 Web Assist" })).toBeVisible();
  });

  it("never shows both surfaces at once when a shell command opens the UI", async () => {
    const settingsSnapshot = publicSettingsSnapshot();
    const settingsSource = {
      load: vi.fn(async () => settingsSnapshot),
      patch: vi.fn(async () => settingsSnapshot),
    };
    const extensionSource = {
      readiness: vi.fn(async () => ({ ...extensionReadiness(), uiMode: "mini" as const })),
      openSettings: vi.fn(async () => undefined),
    };
    render(
      <PageAgentApp
        extensionSource={extensionSource as unknown as ExtensionSource}
        settingsSource={settingsSource}
      />,
    );
    await waitFor(() => expect(document.querySelector("[data-mini-hud]")).not.toBeNull());
    act(() => {
      publishShellCommand({ type: "web-assist.shell.open" });
    });
    expect(document.querySelector(".wa-page-panel")).toBeNull();
    expect(document.querySelector("[data-mini-hud]")).not.toBeNull();
  });

  it("persists the HUD toggle and stays hidden across later refreshes", async () => {
    let persistedOpen: boolean | undefined = true;
    const settingsSnapshot = publicSettingsSnapshot();
    const settingsSource = {
      load: vi.fn(async () => settingsSnapshot),
      patch: vi.fn(async (patch: { agent?: { miniHudOpen?: boolean } }) => {
        if (patch.agent?.miniHudOpen !== undefined) persistedOpen = patch.agent.miniHudOpen;
        return PublicSettingsSnapshotSchema.parse({
          ...settingsSnapshot,
          agent: { ...settingsSnapshot.agent, ...(patch.agent ?? {}) },
        });
      }),
    };
    const extensionSource = {
      readiness: vi.fn(async () => ({
        ...extensionReadiness(),
        uiMode: "mini" as const,
        ...(persistedOpen === undefined ? {} : { miniHudOpen: persistedOpen }),
      })),
      openSettings: vi.fn(async () => undefined),
    };
    render(
      <PageAgentApp
        extensionSource={extensionSource as unknown as ExtensionSource}
        settingsSource={settingsSource}
      />,
    );
    expect(await screen.findByRole("textbox", { name: "给 Agent 的指令" })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "打开 Web Assist" }));
    expect(settingsSource.patch).toHaveBeenCalledWith({ agent: { miniHudOpen: false } });
    expect(document.querySelector("[data-mini-hud]")).toBeNull();

    // 后续刷新跟随持久化值：手动隐藏后不会被重新打开。
    act(() => window.dispatchEvent(new Event("web-assist:settings-changed")));
    await waitFor(() => expect(extensionSource.readiness.mock.calls.length).toBeGreaterThan(1));
    expect(document.querySelector("[data-mini-hud]")).toBeNull();
  });

  it("shows the mini HUD again when the persisted open state turns true from another tab", async () => {
    let persistedOpen = false;
    const settingsSnapshot = publicSettingsSnapshot();
    const settingsSource = {
      load: vi.fn(async () => settingsSnapshot),
      patch: vi.fn(async () => settingsSnapshot),
    };
    const extensionSource = {
      readiness: vi.fn(async () => ({
        ...extensionReadiness(),
        uiMode: "mini" as const,
        miniHudOpen: persistedOpen,
      })),
      openSettings: vi.fn(async () => undefined),
    };
    render(
      <PageAgentApp
        extensionSource={extensionSource as unknown as ExtensionSource}
        settingsSource={settingsSource}
      />,
    );
    await waitFor(() => expect(extensionSource.readiness).toHaveBeenCalled());
    expect(document.querySelector("[data-mini-hud]")).toBeNull();
    persistedOpen = true;
    act(() => window.dispatchEvent(new Event("web-assist:settings-changed")));
    await waitFor(() => expect(document.querySelector("[data-mini-hud]")).not.toBeNull());
  });

  it("keeps the mini HUD visible when persisting the toggle fails", async () => {
    const settingsSnapshot = publicSettingsSnapshot();
    const settingsSource = {
      load: vi.fn(async () => settingsSnapshot),
      patch: vi.fn(async (patch: { agent?: { miniHudOpen?: boolean } }) => {
        if (patch.agent?.miniHudOpen !== undefined) throw new Error("save failed");
        return settingsSnapshot;
      }),
    };
    const extensionSource = {
      readiness: vi.fn(async () => ({
        ...extensionReadiness(),
        uiMode: "mini" as const,
        miniHudOpen: true,
      })),
      openSettings: vi.fn(async () => undefined),
    };
    render(
      <PageAgentApp
        extensionSource={extensionSource as unknown as ExtensionSource}
        settingsSource={settingsSource}
      />,
    );
    expect(await screen.findByRole("textbox", { name: "给 Agent 的指令" })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "打开 Web Assist" }));
    // 先落盘再应用：保存失败时回滚到持久化的显示态并提示。
    await waitFor(() => expect(document.querySelector("[data-mini-hud]")).not.toBeNull());
    expect(await screen.findByText("迷你助手开关保存失败，请重试")).toBeInTheDocument();
  });
});

it("restores the shared selection and follows another surface without selecting Inline runs", async () => {
  const selected = session("completed", ["shared selected"]);
  const other = session("completed", ["other selected"]);
  const listeners = new Set<(message: unknown) => void>();
  vi.stubGlobal("chrome", {
    storage: { session: { get: async () => ({ "wa-active-run:7": selected.run.id }) } },
    runtime: {
      onMessage: {
        addListener: (listener: (message: unknown) => void) => listeners.add(listener),
        removeListener: (listener: (message: unknown) => void) => listeners.delete(listener),
      },
    },
  });
  let publish: Parameters<AgentSource["subscribe"]>[0] = () => undefined;
  const inline = session("running", ["inline only"]);
  const source = agentSource({
    getTabId: async () => 7,
    current: vi.fn(async () => other),
    list: vi.fn(async () => [other, selected]),
    get: vi.fn(async (id) =>
      id === selected.run.id ? selected : id === inline.run.id ? inline : other,
    ),
    subscribe: (listener) => {
      publish = listener;
      return () => undefined;
    },
  });
  try {
    render(
      <PageAgentApp
        agentSource={source}
        researchSource={researchSource()}
        draftSource={createMemoryConversationDraftSource()}
        artifactSource={createMemoryArtifactSource()}
      />,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: /打开 Web Assist/u }));
    await screen.findAllByText("shared selected");
    expect(source.current).not.toHaveBeenCalled();
    await act(async () => {
      for (const listener of listeners)
        listener({ type: "wa.active-run.changed", tabId: 7, runId: other.run.id });
    });
    await screen.findAllByText("other selected");
    act(() => publish(inline.run));
    await waitFor(() => expect(source.get).toHaveBeenCalledWith(inline.run.id));
    expect(
      screen.queryByText("inline only", { selector: ".wa-chat-message-text" }),
    ).not.toBeInTheDocument();
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});

it("recovers when the handoff port drops and keeps clickable exits for reconnect and continue", async () => {
  let callbacks: import("../features/chat/editor-handoff-client").EditorClientCallbacks | undefined;
  const bridge: import("../features/chat/editor-handoff-client").EditorHandoffClient = {
    select: vi.fn(async () => undefined),
    clear: vi.fn(),
    transfer: vi.fn(async () => ({
      surface: "page" as const,
      windowId: 1,
      tabId: 7,
      conversationId: "conv-1" as import("@web-assist/contracts").ConversationId,
      transferId: "tx-1",
    })),
    reconnect: vi.fn(),
    close: vi.fn(),
  };
  const activeSession = session("completed", ["测试会话"]);
  const source = agentSource({
    getTabId: async () => 7,
    current: vi.fn(async () => activeSession),
    list: vi.fn(async () => [activeSession]),
    get: vi.fn(async () => activeSession),
  });
  try {
    render(
      <PageAgentApp
        agentSource={source}
        researchSource={researchSource()}
        draftSource={createMemoryConversationDraftSource()}
        artifactSource={createMemoryArtifactSource()}
        handoffEnabled={true}
        connectHandoff={(cb) => {
          callbacks = cb;
          return bridge;
        }}
      />,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: /打开 Web Assist/u }));
    await screen.findAllByText("测试会话");
    act(() => callbacks?.connected({ windowId: 1, tabId: 7 }));
    act(() => callbacks?.disconnected());
    act(() => callbacks?.reconnecting?.());

    await waitFor(() => {
      expect(screen.getByText("与侧栏的连接已断开")).toBeInTheDocument();
    });
    const notice = screen.getByText("与侧栏的连接已断开").closest(".wa-handoff-card");
    expect(notice).toBeInTheDocument();
    const reconnectBtn = within(notice as HTMLElement).getByRole("button", { name: "重新连接" });
    expect(reconnectBtn).toBeInTheDocument();
    // R7/P3: the follow card cannot be dismissed and carries no second stop button.
    expect(within(notice as HTMLElement).queryByRole("button", { name: /收起|关闭/u })).toBeNull();
    expect(within(notice as HTMLElement).queryByRole("button", { name: /^停止/u })).toBeNull();

    const user = userEvent.setup();
    await user.click(reconnectBtn);
    expect(bridge.reconnect).toHaveBeenCalledOnce();
  } finally {
    cleanup();
  }
});

it("shows one contained handoff status when the side panel owns page typing", async () => {
  const activeSession = session("completed", ["测试会话"]);
  const sidePanelOwner = {
    surface: "sidepanel" as const,
    windowId: 1,
    tabId: 7,
    conversationId: activeSession.conversation.id,
    transferId: "sidepanel-owner",
  };
  let callbacks: import("../features/chat/editor-handoff-client").EditorClientCallbacks | undefined;
  const bridge: import("../features/chat/editor-handoff-client").EditorHandoffClient = {
    select: vi.fn(async () => sidePanelOwner),
    clear: vi.fn(),
    transfer: vi.fn(async () => sidePanelOwner),
    reconnect: vi.fn(),
    close: vi.fn(),
  };
  render(
    <PageAgentApp
      agentSource={agentSource({
        getTabId: async () => 7,
        current: vi.fn(async () => activeSession),
        list: vi.fn(async () => [activeSession]),
        get: vi.fn(async () => activeSession),
      })}
      researchSource={researchSource()}
      draftSource={createMemoryConversationDraftSource()}
      artifactSource={createMemoryArtifactSource()}
      handoffEnabled={true}
      connectHandoff={(value) => {
        callbacks = value;
        return bridge;
      }}
    />,
  );
  await userEvent.setup().click(screen.getByRole("button", { name: /打开 Web Assist/u }));
  await screen.findAllByText("测试会话");
  act(() => callbacks?.connected({ windowId: 1, tabId: 7 }));
  const card = await screen.findByRole("status", { name: "正在侧栏中输入" });
  expect(card).toHaveClass("wa-handoff-card");
  expect(screen.getAllByRole("status")).toEqual([card]);
  expect(within(card).getByRole("button", { name: "在页面输入" })).toBeInTheDocument();
});

it("sends explain kind for Chinese selections and enforces single active reading card (#13, #21)", async () => {
  const article = document.createElement("p");
  article.textContent = "这是一段需要解释的中文术语";
  document.body.append(article);
  const research = researchSource({
    complete: vi.fn(async () => ({
      kind: "explanation" as const,
      explanation: "中文术语的释义内容。",
      text: "释义：中文术语的释义内容。",
      model: "translation-model",
    })),
  });
  const user = userEvent.setup();
  try {
    render(<PageAgentApp researchSource={research} />);
    const select = () => {
      const text = article.firstChild;
      if (!(text instanceof Text)) throw new Error("fixture");
      const range = document.createRange();
      range.selectNodeContents(text);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);
      fireEvent.pointerUp(document);
    };

    // First open InlineAgentCard on the selection.
    select();
    await user.click(await screen.findByRole("button", { name: "问 Agent" }));
    expect(await screen.findByRole("dialog", { name: "Inline Agent" })).toBeInTheDocument();

    // Now re-select and click 解释: must close InlineAgentCard and send kind="explain".
    select();
    await user.click(await screen.findByRole("button", { name: "解释" }));
    expect(await screen.findByRole("dialog", { name: "解释" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Inline Agent" })).not.toBeInTheDocument();
    expect(research.complete).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "explain",
        text: "这是一段需要解释的中文术语",
      }),
    );
    expect(research.createResearchAnchor).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "explanation",
      }),
    );
  } finally {
    article.remove();
    document.getSelection()?.removeAllRanges();
  }
});

it("arbitrates overlapping V3 and Research anchors into one card with a unified candidate switcher (#2, #3)", async () => {
  const { PageAnnotationRenderer } = await import("../features/research/annotation-renderer");
  const { PageAnnotationRecordSchema } = await import("@web-assist/contracts");
  const article = document.createElement("p");
  article.textContent = "Alpha shared overlap text Omega";
  document.body.append(article);
  const translationAnchor = ResearchAnchorRecordSchema.parse({
    id: createId("research"),
    kind: "translation",
    pageKey: location.href,
    anchor: { exact: "shared overlap", prefix: "Alpha ", suffix: " text Omega", start: 6, end: 20 },
    content: "共享重叠译文",
    translation: "共享重叠译文",
    model: "translation-model",
    targetLanguage: "zh-CN",
    createdAt: 1,
    updatedAt: 1,
  });
  const v3Record = PageAnnotationRecordSchema.parse({
    schemaVersion: 3,
    id: createId("annotation"),
    pageKey: location.href,
    target: {
      kind: "text",
      anchor: { exact: "Alpha shared overlap text", prefix: "", suffix: " Omega", startHint: 0 },
    },
    presentation: { style: "note", color: "yellow" },
    purpose: "note",
    content: { sections: [{ title: "注释", markdown: "重叠笔记" }] },
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    provenance: { source: "user" },
    tombstone: false,
  });
  const research = researchSource({
    listResearchAnchors: vi.fn(async () => [translationAnchor]),
    listLibrary: vi.fn(async () => ({ annotations: [], researchAnchors: [translationAnchor] })),
  });
  const v3Renderer = new PageAnnotationRenderer(undefined, document, false);
  const user = userEvent.setup();
  try {
    v3Renderer.render([v3Record], document.body);
    render(<PageAgentApp researchSource={research} />);
    await waitFor(() =>
      expect(document.querySelector("mark[data-web-assist-research]")).not.toBeNull(),
    );

    const researchMark = document.querySelector<HTMLElement>("mark[data-web-assist-research]");
    expect(researchMark).not.toBeNull();
    researchMark?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    // Smaller-span translation opens FIRST with a unified switcher showing BOTH items; V3 card stays hidden.
    const translationDialog = await screen.findByRole("dialog", { name: "翻译" });
    expect(translationDialog).toBeInTheDocument();
    const v3Card = document.querySelector<HTMLElement>("[data-web-assist-annotation-card]");
    expect(v3Card === null || v3Card.hidden).toBe(true);
    const switcher = within(translationDialog).getByRole("group", { name: "重叠标注目标" });
    const pills = within(switcher).getAllByRole("button");
    expect(pills).toHaveLength(2);

    // Click the V3 pill to switch cleanly to the V3 annotation card while closing TranslationCard.
    const v3Pill = pills.find((btn) => btn.textContent?.includes("注释"));
    if (!v3Pill) throw new Error("V3 overlap candidate pill missing");
    await user.click(v3Pill);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "翻译" })).not.toBeInTheDocument(),
    );
    const openedV3Card = document.querySelector<HTMLElement>("[data-web-assist-annotation-card]");
    expect(openedV3Card?.hidden).toBe(false);
    expect(openedV3Card?.shadowRoot?.textContent).toContain("重叠笔记");
  } finally {
    v3Renderer.dispose();
    article.remove();
    document.getSelection()?.removeAllRanges();
  }
});
