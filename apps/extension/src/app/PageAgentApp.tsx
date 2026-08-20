import {
  type AgentSessionSnapshot,
  type CanonicalMessage,
  CanonicalMessageSchema,
  createId,
} from "@web-assist/contracts";
import { Bot, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { type AgentSource, chromeAgentSource } from "../features/agent/source";
import { browserSpeech, TtsService } from "../features/audio/tts";
import { ChatShell } from "../features/chat/ChatShell";
import { CompanionClient } from "../features/companion/client";
import { AnnotationEditor } from "../features/research/annotation-editor";
import { createBrowserAnnotationRenderer } from "../features/research/annotation-renderer";
import { SelectionToolbar } from "../features/research/selection-toolbar";
import { chromeResearchSource, type ResearchSource } from "../features/research/source";
import { createTextQuote } from "../features/research/text-quote";
import {
  chromeExtensionSource,
  type ExtensionSource,
} from "../features/shell/source";
import styles from "../styles/tokens.css?inline";

const tts = new TtsService(new CompanionClient(), browserSpeech);
const CONFIGURATION_ERROR = "请先配置活动模型服务";

interface SelectionState {
  range: Range;
  text: string;
  position: { x: number; y: number };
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
  const [agentError, setAgentError] = useState<string>();
  const [providerConfigured, setProviderConfigured] = useState<boolean>();
  const [selection, setSelection] = useState<SelectionState>();
  const [editingAnnotation, setEditingAnnotation] = useState(false);
  const [annotations, setAnnotations] = useState<
    Awaited<ReturnType<ResearchSource["listAnnotations"]>>
  >([]);
  const renderer = useMemo(createBrowserAnnotationRenderer, []);
  useEffect(() => {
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
  }, [browserExtensionSource]);
  useEffect(() => {
    if (!browserAgentSource) return;
    let active = true;
    void browserAgentSource
      .current()
      .then((current) => {
        if (!active || !current) return;
        setSession(current);
        setMessages(current.messages);
      })
      .catch(() => undefined);
    const unsubscribe = browserAgentSource.subscribe((run) => {
      setSession((current) => {
        if (!current || current.run.id !== run.id || current.run.revision >= run.revision) {
          return current;
        }
        void browserAgentSource
          .get(run.id)
          .then((updated) => {
            if (!active || !updated) return;
            setSession(updated);
            setMessages(updated.messages);
          })
          .catch(() => undefined);
        return current;
      });
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [browserAgentSource]);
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
      .start(content)
      .then((started) => {
        setSession(started);
        setMessages(started.messages);
        void browserAgentSource
          .get(started.run.id)
          .then((latest) => {
            if (!latest) return;
            setSession(latest);
            setMessages(latest.messages);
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
        setAgentError(message || "无法启动 Agent");
      });
    return true;
  };

  return (
    <div className="wa-root wa-page-root">
      <style>{styles}</style>
      {open ? (
        <div className="wa-page-panel">
          <button
            type="button"
            className="wa-panel-close"
            aria-label="关闭 Web Assist"
            onClick={() => setOpen(false)}
          >
            <X aria-hidden="true" size={17} />
          </button>
          <ChatShell
            messages={messages}
            status={session?.run.status ?? "paused"}
            title={document.title || "当前页面"}
            configurationRequired={providerConfigured === false}
            onConfigure={openSettings}
            {...(agentError === undefined ? {} : { error: agentError })}
            onSend={sendMessage}
            onSteer={
              session && browserAgentSource
                ? (message) =>
                    void browserAgentSource
                      .steer(session.run.id, message)
                      .catch((error: unknown) =>
                        setAgentError(error instanceof Error ? error.message : "无法补充指令"),
                      )
                : undefined
            }
            onStop={
              session && browserAgentSource
                ? () =>
                    void browserAgentSource
                      .stop(session.run.id)
                      .catch((error: unknown) =>
                        setAgentError(error instanceof Error ? error.message : "无法停止运行"),
                      )
                : undefined
            }
            onSpeak={(message) => {
              setAgentError(undefined);
              void tts
                .speak(message.content)
                .catch((error: unknown) =>
                  setAgentError(error instanceof Error ? error.message : "无法朗读这条消息"),
                );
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
        <Bot aria-hidden="true" size={22} />
        <span aria-hidden="true">WA</span>
      </button>
    </div>
  );
}
