import {
  type AgentSessionSnapshot,
  type CanonicalMessage,
  CanonicalMessageSchema,
  createId,
} from "@web-assist/contracts";
import { Sparkles } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type AgentSource, chromeAgentSource } from "../features/agent/source";
import { browserSpeech, TtsService } from "../features/audio/tts";
import { ChatShell } from "../features/chat/ChatShell";
import {
  clampPanel,
  createDefaultPanel,
  movePanel,
  type PanelGeometry,
  resizePanel,
} from "../features/chat/panel-geometry";
import { CompanionClient } from "../features/companion/client";
import { AnnotationEditor } from "../features/research/annotation-editor";
import { createBrowserAnnotationRenderer } from "../features/research/annotation-renderer";
import { SelectionToolbar } from "../features/research/selection-toolbar";
import { chromeResearchSource, type ResearchSource } from "../features/research/source";
import { createTextQuote } from "../features/research/text-quote";
import { chromeExtensionSource, type ExtensionSource } from "../features/shell/source";
import styles from "../styles/tokens.css?inline";

const tts = new TtsService(new CompanionClient(), browserSpeech);
const CONFIGURATION_ERROR = "请先配置活动模型服务";
const START_ERROR = "Agent 启动失败，请检查模型连接后重试";
const resumableStatuses = new Set<AgentSessionSnapshot["run"]["status"]>([
  "created",
  "completed",
  "failed",
  "aborted",
]);

function visibleError(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const message = error.message.trim();
  return /[\u3400-\u9fff]/u.test(message) && !/(api.?key|token|secret|authorization)/i.test(message)
    ? message
    : fallback;
}

interface SelectionState {
  range: Range;
  text: string;
  position: { x: number; y: number };
}

interface PanelInteraction {
  kind: "move" | "resize";
  pointerX: number;
  pointerY: number;
  panel: PanelGeometry;
}

function viewportSize() {
  return { width: window.innerWidth, height: window.innerHeight };
}

export function PageAgentApp({
  researchSource,
  agentSource,
  extensionSource,
}: {
  researchSource?: ResearchSource;
  agentSource?: AgentSource;
  extensionSource?: ExtensionSource;
}) {
  const source = researchSource ?? chromeResearchSource;
  const browserAgentSource =
    agentSource ?? (typeof chrome === "undefined" ? undefined : chromeAgentSource);
  const browserExtensionSource =
    extensionSource ?? (typeof chrome === "undefined" ? undefined : chromeExtensionSource);
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<CanonicalMessage[]>([]);
  const [session, setSession] = useState<AgentSessionSnapshot>();
  const [conversations, setConversations] = useState<AgentSessionSnapshot[]>([]);
  const [agentError, setAgentError] = useState<string>();
  const [providerConfigured, setProviderConfigured] = useState<boolean>();
  const [panel, setPanel] = useState<PanelGeometry>();
  const [panelInteraction, setPanelInteraction] = useState<PanelInteraction>();
  const [selection, setSelection] = useState<SelectionState>();
  const [editingAnnotation, setEditingAnnotation] = useState(false);
  const [annotations, setAnnotations] = useState<
    Awaited<ReturnType<ResearchSource["listAnnotations"]>>
  >([]);
  const selectedRunId = useRef<string>();
  const renderer = useMemo(createBrowserAnnotationRenderer, []);
  const selectSnapshot = useCallback((snapshot: AgentSessionSnapshot | undefined) => {
    selectedRunId.current = snapshot?.run.id;
    setSession(snapshot);
    setMessages(snapshot?.messages ?? []);
  }, []);
  const upsertSnapshot = useCallback((snapshot: AgentSessionSnapshot) => {
    setConversations((current) =>
      [
        snapshot,
        ...current.filter(({ conversation }) => conversation.id !== snapshot.conversation.id),
      ].sort((left, right) => right.conversation.updatedAt - left.conversation.updatedAt),
    );
  }, []);
  useEffect(() => {
    if (open && !panel) setPanel(createDefaultPanel(viewportSize()));
  }, [open, panel]);
  useEffect(() => {
    const handleResize = () =>
      setPanel((current) => current && clampPanel(current, viewportSize()));
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);
  useEffect(() => {
    if (!panelInteraction) return;
    const handleMove = (event: PointerEvent) => {
      const deltaX = event.clientX - panelInteraction.pointerX;
      const deltaY = event.clientY - panelInteraction.pointerY;
      setPanel(
        panelInteraction.kind === "move"
          ? movePanel(panelInteraction.panel, deltaX, deltaY, viewportSize())
          : resizePanel(panelInteraction.panel, deltaX, deltaY, viewportSize()),
      );
    };
    const handleEnd = () => setPanelInteraction(undefined);
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleEnd, { once: true });
    window.addEventListener("pointercancel", handleEnd, { once: true });
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleEnd);
      window.removeEventListener("pointercancel", handleEnd);
    };
  }, [panelInteraction]);
  useEffect(() => {
    if (!open) return;
    let active = true;
    void browserExtensionSource
      ?.readiness()
      .then((readiness) => {
        if (active) setProviderConfigured(readiness.providerConfigured);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [browserExtensionSource, open]);
  useEffect(() => {
    if (!browserAgentSource) return;
    let active = true;
    void Promise.all([browserAgentSource.current(), browserAgentSource.list()])
      .then(([current, listed]) => {
        if (!active) return;
        setConversations(
          [...listed].sort(
            (left, right) => right.conversation.updatedAt - left.conversation.updatedAt,
          ),
        );
        if (!selectedRunId.current) selectSnapshot(current ?? listed[0]);
      })
      .catch(() => undefined);
    const unsubscribe = browserAgentSource.subscribe((run) => {
      void browserAgentSource
        .get(run.id)
        .then((updated) => {
          if (!active || !updated) return;
          upsertSnapshot(updated);
          if (selectedRunId.current === run.id) selectSnapshot(updated);
        })
        .catch(() => undefined);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [browserAgentSource, selectSnapshot, upsertSnapshot]);
  useEffect(() => {
    let active = true;
    void source
      .listAnnotations(location.href)
      .then((loaded) => {
        if (active) setAnnotations(loaded);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [source]);
  useEffect(() => {
    renderer?.render(annotations, document.body);
  }, [annotations, renderer]);
  useEffect(() => {
    const captureSelection = (event: Event) => {
      if (event.target instanceof Element && event.target.closest(".wa-root")) return;
      const current = document.getSelection();
      if (!current || current.isCollapsed || current.rangeCount === 0) {
        setSelection(undefined);
        return;
      }
      const range = current.getRangeAt(0).cloneRange();
      try {
        const anchor = createTextQuote(range);
        const bounds =
          typeof range.getBoundingClientRect === "function"
            ? range.getBoundingClientRect()
            : { left: 0, top: 0, width: 0 };
        setSelection({
          range,
          text: anchor.exact,
          position: { x: bounds.left + bounds.width / 2, y: Math.max(8, bounds.top - 8) },
        });
      } catch {
        setSelection(undefined);
      }
    };
    document.addEventListener("pointerup", captureSelection);
    document.addEventListener("keyup", captureSelection);
    return () => {
      document.removeEventListener("pointerup", captureSelection);
      document.removeEventListener("keyup", captureSelection);
    };
  }, []);
  const addLocalUserMessage = (content: string) => {
    const now = Date.now();
    setMessages((current) => [
      ...current,
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId: current[0]?.conversationId ?? createId("conversation"),
        role: "user",
        content,
        createdAt: now,
        updatedAt: now,
      }),
    ]);
  };
  const openSettings = () => {
    void browserExtensionSource?.openSettings().catch(() => undefined);
  };
  const sendMessage = (content: string): boolean => {
    setAgentError(undefined);
    if (providerConfigured === false) {
      setAgentError(CONFIGURATION_ERROR);
      openSettings();
      return false;
    }
    if (!browserAgentSource) {
      addLocalUserMessage(content);
      return true;
    }
    void browserAgentSource
      .start(
        content,
        session && resumableStatuses.has(session.run.status) ? session.run.id : undefined,
      )
      .then((started) => {
        selectSnapshot(started);
        upsertSnapshot(started);
        void browserAgentSource
          .get(started.run.id)
          .then((latest) => {
            if (!latest) return;
            selectSnapshot(latest);
            upsertSnapshot(latest);
          })
          .catch(() => undefined);
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "";
        if (/no active provider|配置.*模型/i.test(message)) {
          setProviderConfigured(false);
          setAgentError(CONFIGURATION_ERROR);
          openSettings();
          return;
        }
        setAgentError(visibleError(error, START_ERROR));
      });
    return true;
  };

  return (
    <div className="wa-root wa-page-root">
      <style>{styles}</style>
      {open ? (
        <div
          className="wa-page-panel"
          style={
            panel && window.innerWidth > 480
              ? {
                  left: panel.x,
                  top: panel.y,
                  width: panel.width,
                  height: panel.height,
                }
              : undefined
          }
        >
          <ChatShell
            messages={messages}
            status={session?.run.status ?? "paused"}
            title={document.title || "当前页面"}
            conversations={conversations.map(({ run, conversation }) => ({
              runId: run.id,
              title: conversation.title,
              status: run.status,
              updatedAt: conversation.updatedAt,
            }))}
            activeRunId={session?.run.id}
            configurationRequired={providerConfigured === false}
            onConfigure={openSettings}
            onSelectConversation={(runId) => {
              const selected = conversations.find(({ run }) => run.id === runId);
              if (selected) selectSnapshot(selected);
            }}
            onNewConversation={() => {
              setAgentError(undefined);
              void browserAgentSource
                ?.create()
                .then((created) => {
                  selectSnapshot(created);
                  upsertSnapshot(created);
                })
                .catch((error: unknown) => setAgentError(visibleError(error, "无法新建会话")));
            }}
            onRenameConversation={(runId, title) => {
              void browserAgentSource
                ?.rename(runId, title)
                .then((renamed) => {
                  upsertSnapshot(renamed);
                  if (session?.run.id === runId) selectSnapshot(renamed);
                })
                .catch((error: unknown) => setAgentError(visibleError(error, "无法重命名会话")));
            }}
            onDeleteConversation={(runId) => {
              void browserAgentSource
                ?.delete(runId)
                .then(() => {
                  setConversations((current) => {
                    const remaining = current.filter(({ run }) => run.id !== runId);
                    if (session?.run.id === runId) selectSnapshot(remaining[0]);
                    return remaining;
                  });
                })
                .catch((error: unknown) => setAgentError(visibleError(error, "无法删除会话")));
            }}
            onOpenSettings={openSettings}
            onClose={() => setOpen(false)}
            onHeaderPointerDown={(event) => {
              if (!panel || window.innerWidth <= 480) return;
              if (
                event.target instanceof Element &&
                event.target.closest("button, input, textarea, a")
              ) {
                return;
              }
              event.preventDefault();
              setPanelInteraction({
                kind: "move",
                pointerX: event.clientX,
                pointerY: event.clientY,
                panel,
              });
            }}
            {...(agentError === undefined ? {} : { error: agentError })}
            onSend={sendMessage}
            onSteer={
              session && browserAgentSource
                ? (message) =>
                    void browserAgentSource
                      .steer(session.run.id, message)
                      .catch((error: unknown) => setAgentError(visibleError(error, "无法补充指令")))
                : undefined
            }
            onStop={
              session && browserAgentSource
                ? () =>
                    void browserAgentSource
                      .stop(session.run.id)
                      .catch((error: unknown) => setAgentError(visibleError(error, "无法停止运行")))
                : undefined
            }
            onEdit={(message, content) => {
              if (!session || !browserAgentSource) return;
              void browserAgentSource
                .restart(session.run.id, message.id, { action: "edit", prompt: content })
                .then((restarted) => {
                  selectSnapshot(restarted);
                  upsertSnapshot(restarted);
                })
                .catch((error: unknown) =>
                  setAgentError(visibleError(error, "无法编辑并重新生成")),
                );
            }}
            onRegenerate={(message) => {
              if (!session || !browserAgentSource) return;
              void browserAgentSource
                .restart(session.run.id, message.id, { action: "regenerate" })
                .then((restarted) => {
                  selectSnapshot(restarted);
                  upsertSnapshot(restarted);
                })
                .catch((error: unknown) => setAgentError(visibleError(error, "无法重新生成回复")));
            }}
            onFork={(message) => {
              if (!session || !browserAgentSource) return;
              void browserAgentSource
                .fork(session.run.id, message.id)
                .then((forked) => {
                  selectSnapshot(forked);
                  upsertSnapshot(forked);
                })
                .catch((error: unknown) => setAgentError(visibleError(error, "无法创建会话分支")));
            }}
            onSpeak={(message) => {
              setAgentError(undefined);
              void tts
                .speak(message.content)
                .catch((error: unknown) => setAgentError(visibleError(error, "无法朗读这条消息")));
            }}
          />
          <button
            type="button"
            className="wa-panel-resize"
            aria-label="调整面板大小"
            title="拖动调整面板大小"
            onPointerDown={(event) => {
              if (!panel || window.innerWidth <= 480) return;
              event.preventDefault();
              event.stopPropagation();
              setPanelInteraction({
                kind: "resize",
                pointerX: event.clientX,
                pointerY: event.clientY,
                panel,
              });
            }}
          />
        </div>
      ) : null}
      {selection && !editingAnnotation ? (
        <SelectionToolbar
          text={selection.text}
          position={selection.position}
          onAnnotate={() => setEditingAnnotation(true)}
          onTranslate={() => {
            setOpen(true);
            sendMessage(`请翻译并解释这段选中文本：\n\n${selection.text}`);
            setSelection(undefined);
          }}
          onAsk={() => {
            setOpen(true);
            sendMessage(`围绕这段选中文本回答我的后续问题：\n\n${selection.text}`);
            setSelection(undefined);
          }}
        />
      ) : null}
      {selection && editingAnnotation ? (
        <AnnotationEditor
          text={selection.text}
          position={selection.position}
          onCancel={() => setEditingAnnotation(false)}
          onSave={({ color, note }) => {
            const anchor = createTextQuote(selection.range);
            void source
              .createAnnotation({
                pageUrl: location.href,
                anchor,
                color,
                ...(note === undefined ? {} : { note }),
              })
              .then((annotation) => {
                setAnnotations((current) => [...current, annotation]);
                setEditingAnnotation(false);
                setSelection(undefined);
              })
              .catch(() => undefined);
          }}
        />
      ) : null}
      <button
        className="wa-fab"
        type="button"
        aria-label={open ? "隐藏 Web Assist" : "打开 Web Assist"}
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <Sparkles aria-hidden="true" size={24} />
      </button>
    </div>
  );
}
