import { type KeyboardEvent, type MouseEvent, useEffect, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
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
  const { t } = useI18n();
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
      if (!accepted) setError(t("hookApproval.expiredError"));
      else
        setRequests((current) =>
          current.filter(({ requestId }) => requestId !== request.requestId),
        );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("hookApproval.submitError"));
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
            {isSiteToolRegistration ? t("hookApproval.registerTitle") : t("hookApproval.callTitle")}
          </h2>
          <p className="wa-hook-approval-warning">
            {isSiteToolRegistration
              ? t("hookApproval.registerWarning")
              : t("hookApproval.callWarning")}
          </p>
          <dl>
            <dt>{t("hookApproval.scriptLabel")}</dt>
            <dd>{request.hookName}</dd>
            <dt>{t("hookApproval.pageLabel")}</dt>
            <dd>{request.origin}</dd>
            <dt>{t("hookApproval.toolLabel")}</dt>
            <dd>
              <code>{request.toolName}</code> · {request.toolDescription}
            </dd>
          </dl>
          <h3>
            {isSiteToolRegistration
              ? t("hookApproval.manifestHeading")
              : t("hookApproval.argsHeading")}
          </h3>
          {"binaryContent" in request.arguments ? (
            <p className="wa-hook-approval-warning">{t("hookApproval.binaryWarning")}</p>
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
              {t("hookApproval.deny")}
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
              {isSiteToolRegistration
                ? t("hookApproval.approveRegister")
                : t("hookApproval.allowOnce")}
            </button>
          </div>
        </section>
      </div>
    </>
  );
}
