import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { createChromeRpcClient } from "../../platform/messaging/client";
import { ended, type Receipt } from "./client";
import { TaskResult } from "./Delegation";
import type { Directory } from "./hosted";

const call = <T,>(input: unknown) =>
  createChromeRpcClient(null).call<T>("runtime.a2a.hosted", input);
export function HostedTasks() {
  const zh = useI18n().locale.startsWith("zh");
  const L = (a: string, b: string) => (zh ? a : b);
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Directory>();
  const [clientId, setClientId] = useState("");
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [time, setTime] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [actionError, setActionError] = useState(false);
  const [result, setResult] = useState<Receipt>();
  const key = useRef<{ input: string; id: string } | undefined>(undefined);
  const version = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++version.current;
    try {
      const next = await call<Directory>({ action: "list" });
      if (request !== version.current) return;
      if (data?.connection && data.connection !== next.connection) {
        setResult(undefined);
        setClientId("");
        key.current = undefined;
      }
      setResult((current) => {
        const item = next.tasks.find((task) => task.id === current?.id);
        return current && item && !ended(current.state) && current.state !== item.state
          ? undefined
          : current;
      });
      setData(next);
      setError(false);
    } catch {
      if (request === version.current) {
        setError(true);
        setData(undefined);
        setResult(undefined);
      }
    }
  }, [data?.connection]);
  useEffect(() => {
    if (!open || busy) return;
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 15000);
    return () => {
      ++version.current;
      clearInterval(timer);
    };
  }, [open, busy, refresh]);
  const statusLabel = (state: string) =>
    zh
      ? ((
          {
            SUBMITTED: "已提交",
            WORKING: "执行中",
            INPUT_REQUIRED: "请到执行节点处理",
            AUTH_REQUIRED: "请在执行节点登录",
            FAILED: "失败",
            CANCELED: "已取消",
            REJECTED: "已拒绝",
            COMPLETED: "已完成",
          } as Record<string, string>
        )[state] ?? state)
      : state;
  const when = time ? new Date(time).getTime() : undefined;
  const validTime = when === undefined || (when > Date.now() && when <= Date.now() + 6 * 86400000);
  const invoke = async (action: "send" | "get" | "cancel", taskId?: string) => {
    if (!data || busy) return;
    setBusy(true);
    setActionError(false);
    const payload = {
      clientId,
      url: url.trim(),
      text: text.trim(),
      ...(when ? { notBefore: when } : {}),
    };
    const input = JSON.stringify(payload);
    if (key.current?.input !== input) key.current = { input, id: crypto.randomUUID() };
    try {
      const next = await call<Receipt>({
        action,
        connection: data.connection,
        ...(action === "send" ? { ...payload, messageId: key.current.id } : { taskId }),
      });
      setResult(next);
      if (action === "send") {
        key.current = undefined;
        setText("");
        setTime("");
      }
    } catch {
      setActionError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="wa-delegation" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{L("托管到另一台浏览器", "Run on another browser")}</summary>
      <div className="wa-delegation-body">
        <small>
          {L(
            "只发送网址、指令和预约时间。任务使用目标浏览器的登录态，需在该设备审批。提交后本机可以离线。",
            "Only the URL, instructions and schedule are sent. The other browser owns login and approval. You can go offline after submission.",
          )}
        </small>
        {data ? (
          <>
            <select
              disabled={busy}
              value={clientId}
              onChange={(event) => setClientId(event.target.value)}
              aria-label={L("执行节点", "Browser node")}
            >
              <option value="">
                {data.nodes.length
                  ? L("选择执行节点", "Choose a browser")
                  : L("暂无其他在线节点", "No other browser online")}
              </option>
              {data.nodes.map((node) => (
                <option key={node.clientId} value={node.clientId}>
                  {node.clientName || "Chrome"} · {node.clientId.slice(-8)}
                </option>
              ))}
            </select>
            <input
              type="url"
              disabled={busy}
              value={url}
              placeholder="https://example.org/"
              aria-label={L("托管网址", "Task URL")}
              onChange={(event) => setUrl(event.target.value)}
            />
            <textarea
              rows={3}
              disabled={busy}
              maxLength={32000}
              value={text}
              placeholder={L("在目标浏览器上执行的指令", "Instructions for the other browser")}
              aria-label={L("托管指令", "Hosted instructions")}
              onChange={(event) => setText(event.target.value)}
            />
            <label>
              {L("预约时间（本地时间，留空立即执行）", "Schedule (local time, blank for now)")}
              <input
                type="datetime-local"
                step="1"
                value={time}
                disabled={busy}
                onChange={(event) => setTime(event.target.value)}
              />
            </label>
            {!validTime ? (
              <small role="alert">
                {L("请选择未来 6 天内的时间", "Choose a time within six days")}
              </small>
            ) : null}
            <button
              type="button"
              className="wa-run-primary"
              disabled={
                busy ||
                !data.nodes.some((n) => n.clientId === clientId) ||
                !text.trim() ||
                !/^https?:\/\//i.test(url.trim()) ||
                !validTime
              }
              onClick={() => void invoke("send")}
            >
              {L("确认托管", "Submit to browser")}
            </button>
            {result ? <TaskResult receipt={result} /> : null}
            {data.tasks.map((item) => (
              <div key={item.id} className="wa-delegation-result">
                <strong>
                  {item.host} · {item.clientId.slice(-8)}
                </strong>
                <small>
                  {new Date(item.notBefore ?? item.createdAt).toLocaleString(zh ? "zh-CN" : "en")} ·{" "}
                  {item.state === "SUBMITTED" && item.notBefore && item.notBefore > Date.now()
                    ? L("已预约", "Scheduled")
                    : statusLabel(item.state)}
                </small>
                <div className="wa-run-actions">
                  <button type="button" disabled={busy} onClick={() => void invoke("get", item.id)}>
                    {L("查看回执", "View receipt")}
                  </button>
                  {!ended(item.state) ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void invoke("cancel", item.id)}
                    >
                      {L("请求取消", "Request cancellation")}
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
          </>
        ) : null}
        {error || actionError ? (
          <small role="alert">
            {L(
              "请求未确认。请核对远控授权、Server 令牌和 A2A 配置，刷新任务后再重试。",
              "Request unconfirmed. Verify remote access, token and A2A settings. Refresh before retrying.",
            )}
          </small>
        ) : null}
        <button type="button" disabled={busy} onClick={() => void refresh()}>
          {L("刷新节点和任务", "Refresh nodes and tasks")}
        </button>
      </div>
    </details>
  );
}
