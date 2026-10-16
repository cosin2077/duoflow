import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState } from "react";
import styles from "../../styles/lifecycle-hook-approval.css?inline";
import type { LifecycleHookToolApprovalRequestMessage } from "./lifecycle-hook-tool-approval";
import type { LifecycleHookToolApprovalSource } from "./lifecycle-hook-tool-approval-client";

export function LifecycleHookToolApprovalOverlay({
  source,
  onVisibilityChange,
  enabled = true,
}: {
  source?: LifecycleHookToolApprovalSource;
  onVisibilityChange?: (visible: boolean) => void;
  enabled?: boolean;
}) {
  const [requests, setRequests] = useState<LifecycleHookToolApprovalRequestMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dialogRef = useRef<HTMLElement>(null);
  const denyRef = useRef<HTMLButtonElement>(null);
  const allowRef = useRef<HTMLButtonElement>(null);

  useEffect(() => source?.subscribe(setRequests), [source]);

  const request = requests[0];
  const isSiteToolRegistration = request?.toolName === "register_site_tools";
  useEffect(() => {
    onVisibilityChange?.(enabled && request !== undefined);
    if (!request || !enabled) return;
    const frame = requestAnimationFrame(() => denyRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [enabled, onVisibilityChange, request]);

  const decide = async (isTrusted: boolean, approved: boolean) => {
    if (!enabled || !isTrusted || !request || !source || busy) return;
    setBusy(true);
    setError("");
    try {
      const accepted = await source.decide(request.requestId, approved);
      if (!accepted) setError("审批已过期或页面已切换；工具没有执行。");
      else
        setRequests((current) =>
          current.filter(({ requestId }) => requestId !== request.requestId),
        );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法提交审批决定。工具没有执行。");
    } finally {
      setBusy(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!event.nativeEvent.isTrusted || event.key !== "Tab") return;
    const active =
      event.currentTarget.getRootNode() instanceof ShadowRoot
        ? (event.currentTarget.getRootNode() as ShadowRoot).activeElement
        : document.activeElement;
    if (event.shiftKey && active === denyRef.current) {
      event.preventDefault();
      allowRef.current?.focus();
    } else if (!event.shiftKey && active === allowRef.current) {
      event.preventDefault();
      denyRef.current?.focus();
    } else if (active !== denyRef.current && active !== allowRef.current) {
      event.preventDefault();
      denyRef.current?.focus();
    }
  };

  if (!enabled || !request) return <style>{styles}</style>;

  return (
    <>
      <style>{styles}</style>
      <div className="wa-hook-approval-backdrop">
        <section
          ref={dialogRef}
          aria-labelledby="wa-hook-approval-title"
          aria-modal="true"
          className="wa-hook-approval-dialog"
          role="alertdialog"
          onKeyDown={handleKeyDown}
        >
          <h2 id="wa-hook-approval-title">
            {isSiteToolRegistration ? "网页脚本请求注册工具" : "页面脚本请求调用工具"}
          </h2>
          <p className="wa-hook-approval-warning">
            {isSiteToolRegistration
              ? "批准后，工具代码和权限摘要会绑定到此 Origin。函数闭包仅在当前文档有效；检查下面的代码与运行域。"
              : "只允许你信任的脚本和参数。此次决定仅适用于这一回调用。"}
          </p>
          <dl>
            <dt>脚本</dt>
            <dd>{request.hookName}</dd>
            <dt>页面</dt>
            <dd>{request.origin}</dd>
            <dt>工具</dt>
            <dd>
              <code>{request.toolName}</code> · {request.toolDescription}
            </dd>
          </dl>
          <h3>{isSiteToolRegistration ? "工具清单与实现代码" : "调用参数"}</h3>
          {"binaryContent" in request.arguments ? (
            <p className="wa-hook-approval-warning">
              大文件正文不会展开显示；摘要包含字节数和 Base64 内容的 SHA-256，请核对保存路径与摘要。
            </p>
          ) : null}
          <pre>{JSON.stringify(request.arguments, null, 2)}</pre>
          {error ? <p role="alert">{error}</p> : null}
          <div className="wa-hook-approval-actions">
            <button
              ref={denyRef}
              disabled={busy}
              type="button"
              onClick={(event: MouseEvent<HTMLButtonElement>) =>
                void decide(event.nativeEvent.isTrusted, false)
              }
            >
              拒绝
            </button>
            <button
              ref={allowRef}
              className="is-primary"
              disabled={busy}
              type="button"
              onClick={(event: MouseEvent<HTMLButtonElement>) =>
                void decide(event.nativeEvent.isTrusted, true)
              }
            >
              {isSiteToolRegistration ? "批准工具注册" : "允许这一次"}
            </button>
          </div>
        </section>
      </div>
    </>
  );
}
