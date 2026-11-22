import { X } from "lucide-react";
import {
  type MouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useI18n } from "../../platform/i18n/I18nContext";

const NOTICE_DURATION_MS = 8_000;

export function useInlineNotice<Reason extends string = never>(
  scope: string,
  conditions?: Partial<Record<Reason, boolean>>,
) {
  const session = useMemo(() => ({ scope }), [scope]);
  const [notice, setNotice] = useState<{
    session: typeof session;
    message: string;
    reason?: Reason;
  }>();
  const currentSession = useRef<typeof session | undefined>(undefined);
  useLayoutEffect(() => {
    currentSession.current = session;
    return () => {
      currentSession.current = undefined;
    };
  }, [session]);
  const show = useCallback(
    (message?: string, reason?: Reason) => {
      if (currentSession.current !== session) return;
      setNotice(message ? { session, message, ...(reason && { reason }) } : undefined);
    },
    [session],
  );
  const visible =
    notice?.session === session &&
    (notice.reason === undefined || conditions?.[notice.reason] !== false)
      ? notice
      : undefined;
  useEffect(() => {
    if (!notice || visible) return;
    setNotice((current) => (current === notice ? undefined : current));
  }, [notice, visible]);
  const dismiss = useCallback(() => {
    setNotice((current) => (current === visible ? undefined : current));
  }, [visible]);
  return { notice: visible, show, dismiss };
}

export function InlineNotice({
  notice,
  onDismiss,
  onClose,
  role = "status",
}: {
  notice: { message: string };
  onDismiss(): void;
  onClose?(): void;
  role?: "status" | "alert";
}) {
  const { t } = useI18n();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (hovered || focused) return;
    const timer = setTimeout(onDismiss, NOTICE_DURATION_MS);
    return () => clearTimeout(timer);
  }, [onDismiss, hovered, focused]);
  const close = (event: MouseEvent<HTMLButtonElement>) => {
    if (event.currentTarget.matches(":focus")) onClose?.();
    onDismiss();
  };
  return (
    <div
      className="wa-inline-notice"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <span role={role}>{notice.message}</span>
      <button
        type="button"
        aria-label={t("common.closeNotice")}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onClick={close}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
