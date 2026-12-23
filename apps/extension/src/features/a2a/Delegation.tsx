import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { createChromeRpcClient } from "../../platform/messaging/client";
import { type Command, ended, type Peer, polling, type Receipt } from "./client";

const rpc = createChromeRpcClient(null);
type Request = Exclude<Command, { action: "discover" }>;
export function TaskExchange({
  endpoint,
  execute,
  allowReply = true,
  ready = true,
  placeholder,
  afterSend,
  streaming,
  resumeId,
}: {
  endpoint: string;
  execute: (command: Request) => Promise<Receipt>;
  allowReply?: boolean;
  ready?: boolean;
  placeholder?: string;
  afterSend?: () => void;
  streaming?: boolean | undefined;
  resumeId?: string | undefined;
}) {
  const zh = useI18n().locale.startsWith("zh");
  const [text, setText] = useState("");
  const [receipt, setReceipt] = useState<Receipt>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const generation = useRef(0);
  const draftId = useRef<string | undefined>(undefined);
  const dispatch = async (command: Request) => {
    const version = ++generation.current;
    setBusy(true);
    setError(false);
    try {
      const next = await execute(command);
      if (version !== generation.current) return;
      setReceipt(next);
      if (command.action === "send") {
        setText("");
        draftId.current = undefined;
        afterSend?.();
      }
    } catch {
      if (generation.current === version) setError(true);
    } finally {
      if (generation.current === version) setBusy(false);
    }
  };
  const latest = useRef(dispatch);
  latest.current = dispatch;
  useEffect(() => {
    if (resumeId) void latest.current({ action: "get", endpoint, taskId: resumeId });
    return () => {
      generation.current++;
    };
  }, [endpoint, resumeId]);
  useEffect(() => {
    if (!receipt?.id || !polling(receipt.state) || busy || error) return;
    const taskId = receipt.id;
    let active = true;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    const version = generation.current;
    const refresh = () => {
      if (active && version === generation.current)
        void latest.current({ action: "get", endpoint, taskId });
    };
    const timer = setTimeout(refresh, streaming ? 11000 : 4000);
    if (streaming) {
      const started = Date.now();
      void rpc
        .call<boolean>("runtime.a2a.watch", { endpoint, taskId, state: receipt.state })
        .catch(() => false)
        .then((changed) => {
          if (!active) return;
          if (changed || Date.now() - started >= 4000) refresh();
          else fallback = setTimeout(refresh, 4000);
        });
    }
    return () => {
      active = false;
      clearTimeout(timer);
      clearTimeout(fallback);
    };
  }, [endpoint, receipt, busy, error, streaming]);
  const reply = receipt?.state === "INPUT_REQUIRED" && allowReply;
  const canSend = !receipt || ended(receipt.state) || reply;
  const send = () => {
    draftId.current ??= crypto.randomUUID();
    void dispatch({
      action: "send",
      endpoint,
      messageId: draftId.current,
      text: text.trim(),
      ...(reply && receipt?.id ? { taskId: receipt.id } : {}),
      ...(allowReply && receipt?.contextId ? { contextId: receipt.contextId } : {}),
    });
  };
  return (
    <>
      {receipt ? <TaskResult receipt={receipt} /> : null}
      {canSend ? (
        <textarea
          aria-label={zh ? "委派指令" : "Delegation instructions"}
          rows={3}
          maxLength={32000}
          disabled={busy}
          value={text}
          placeholder={placeholder ?? (zh ? "只发送这里填写的内容" : "Only this text will be sent")}
          onChange={(event) => {
            draftId.current = undefined;
            setText(event.target.value);
          }}
        />
      ) : null}
      <div className="wa-run-actions">
        {canSend ? (
          <button
            className="wa-run-primary"
            type="button"
            disabled={busy || !ready || !text.trim()}
            onClick={send}
          >
            {reply ? (zh ? "提交补充" : "Reply") : zh ? "发送任务" : "Send task"}
          </button>
        ) : null}
        {receipt?.id && !ended(receipt.state)
          ? (["get", "cancel"] as const).map((action) => (
              <button
                type="button"
                key={action}
                disabled={busy}
                onClick={() =>
                  receipt.id && void dispatch({ action, endpoint, taskId: receipt.id })
                }
              >
                {action === "get" ? (zh ? "刷新" : "Refresh") : zh ? "请求取消" : "Cancel task"}
              </button>
            ))
          : null}
        {receipt && ended(receipt.state) && receipt.contextId && allowReply ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setReceipt(undefined);
              draftId.current = undefined;
            }}
          >
            {zh ? "新上下文" : "New context"}
          </button>
        ) : null}
      </div>
      {error ? (
        <small role="alert">
          {zh
            ? "请求未确认，请检查连接和远端任务状态。"
            : "Request unconfirmed. Check the connection and remote task."}
        </small>
      ) : null}
    </>
  );
}

export function TaskResult({ receipt }: { receipt: Receipt }) {
  const zh = useI18n().locale.startsWith("zh");
  const labels: Record<string, string> = {
    SUBMITTED: "已提交",
    WORKING: "执行中",
    INPUT_REQUIRED: "待处理",
    AUTH_REQUIRED: "需要授权",
    COMPLETED: "已完成",
    FAILED: "失败",
    CANCELED: "已取消",
    REJECTED: "已拒绝",
  };
  return (
    <div className="wa-delegation-result">
      <strong role="status">{zh ? (labels[receipt.state] ?? receipt.state) : receipt.state}</strong>
      {receipt.id ? <small>{receipt.id}</small> : null}
      {receipt.text ? <p>{receipt.text}</p> : null}
    </div>
  );
}

export function Delegation() {
  const zh = useI18n().locale.startsWith("zh");
  const [origin, setOrigin] = useState("");
  const [peer, setPeer] = useState<(Peer & { lastTaskId?: string }) | null>(null);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    void rpc
      .call<Peer | null>("runtime.a2a.peer", {})
      .then((value) => {
        if (active) setPeer(value);
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setPending(false);
      });
    return () => {
      active = false;
    };
  }, []);
  const connect = async () => {
    setPending(true);
    setError(false);
    try {
      setPeer(
        await rpc.call<Peer | null>("runtime.a2a.connect", { origin: peer ? null : origin.trim() }),
      );
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  };
  return (
    <details className="wa-delegation">
      <summary>{zh ? "委派给外部 Agent" : "Delegate to an external agent"} · A2A</summary>
      <div className="wa-delegation-body">
        <small>
          {zh
            ? "仅连接可信的公开文本服务。本次浏览器会话中，Agent 可在确认后调用它。不会附带登录信息。"
            : "Connect only to trusted public text agents. Calls require approval. No credentials are shared."}
        </small>
        {peer ? (
          <>
            <strong>{peer.name}</strong>
            <small>{peer.endpoint}</small>
            <small>{peer.skills.join(" · ")}</small>
          </>
        ) : (
          <input
            aria-label={zh ? "Agent 来源" : "Agent origin"}
            type="url"
            disabled={pending}
            placeholder="https://agent.example.org"
            value={origin}
            onChange={(event) => setOrigin(event.target.value)}
          />
        )}
        <button
          type="button"
          className="wa-run-secondary"
          disabled={pending || (!peer && !origin.trim())}
          onClick={() => void connect()}
        >
          {peer ? (zh ? "断开" : "Disconnect") : zh ? "读取能力并连接" : "Discover and connect"}
        </button>
        {error ? (
          <small role="alert">
            {zh ? "无法连接，请检查地址和 A2A 1.0 支持。" : "Check the origin and A2A 1.0 support."}
          </small>
        ) : null}
        {peer ? (
          <TaskExchange
            key={peer.endpoint}
            streaming={peer.streaming}
            resumeId={peer.lastTaskId}
            endpoint={peer.endpoint}
            execute={(command) => rpc.call("runtime.a2a.request", command)}
          />
        ) : null}
      </div>
    </details>
  );
}
