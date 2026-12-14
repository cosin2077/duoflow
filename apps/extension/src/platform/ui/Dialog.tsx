import { X } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n/I18nContext";
import { Button, IconButton } from "./Button";
import { useUiRoot } from "./ui-root";
import { useManagedDialog } from "./use-managed-dialog";

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  role?: "dialog" | "alertdialog";
  wide?: boolean;
  dismissOnBackdrop?: boolean;
  lockScroll?: boolean;
  initialFocus?: string;
  closeLabel?: string;
  showCloseButton?: boolean;
  className?: string;
}

export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  role = "dialog",
  wide = false,
  dismissOnBackdrop = role === "dialog",
  lockScroll = true,
  initialFocus = "[data-dialog-initial-focus]",
  closeLabel,
  showCloseButton = role === "dialog",
  className,
}: DialogProps) {
  const { t } = useI18n();
  const uiRoot = useUiRoot();
  const titleId = useId();
  const dialogRef = useManagedDialog<HTMLElement>(onClose, initialFocus, {
    enabled: open,
    modal: true,
    trapFocus: true,
    lockScroll,
  });

  if (!open) return null;

  const dialogBody = (
    <>
      <header className="wa-ui-dialog-header">
        <h2 id={titleId} className="wa-ui-dialog-title">
          {title}
        </h2>
        {showCloseButton ? (
          <IconButton size="sm" aria-label={closeLabel ?? t("ui.toast.close")} onClick={onClose}>
            <X size={16} strokeWidth={1.75} aria-hidden="true" />
          </IconButton>
        ) : null}
      </header>
      <div className="wa-ui-dialog-body">{children}</div>
      {footer ? <footer className="wa-ui-dialog-footer">{footer}</footer> : null}
    </>
  );
  const dialogClassName = ["wa-ui-dialog", wide ? "is-wide" : "", className ?? ""]
    .filter(Boolean)
    .join(" ");

  const content = (
    // biome-ignore lint/a11y/noStaticElementInteractions: useManagedDialog owns Escape dismissal; backdrop only handles pointer click-to-dismiss.
    <div
      className="wa-ui-dialog-backdrop"
      data-wa-overlay-child="dialog"
      onMouseDown={(event) => {
        if (dismissOnBackdrop && event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      {role === "alertdialog" ? (
        <section
          ref={dialogRef}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className={dialogClassName}
        >
          {dialogBody}
        </section>
      ) : (
        <section
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className={dialogClassName}
        >
          {dialogBody}
        </section>
      )}
    </div>
  );

  return createPortal(content, uiRoot.getOverlayContainer());
}

export interface AlertDialogProps {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  title?: ReactNode | undefined;
  description: ReactNode;
  confirmLabel?: string | undefined;
  cancelLabel?: string | undefined;
  tone?: "primary" | "danger" | undefined;
}

export function AlertDialog({
  open,
  onConfirm,
  onCancel,
  title,
  description,
  confirmLabel,
  cancelLabel,
  tone = "danger",
}: AlertDialogProps) {
  const { t } = useI18n();
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      role="alertdialog"
      title={title ?? t("ui.confirm.title")}
      dismissOnBackdrop={false}
      showCloseButton={false}
      initialFocus="[data-dialog-cancel]"
      footer={
        <>
          <Button data-dialog-cancel="" variant="secondary" onClick={onCancel}>
            {cancelLabel ?? t("ui.confirm.cancel")}
          </Button>
          <Button variant={tone === "danger" ? "danger-solid" : "primary"} onClick={onConfirm}>
            {confirmLabel ?? t("ui.confirm.confirm")}
          </Button>
        </>
      }
    >
      {typeof description === "string" ? <p>{description}</p> : description}
    </Dialog>
  );
}

export interface ConfirmOptions {
  title?: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "primary" | "danger";
}

type ConfirmFn = (options: ConfirmOptions | string) => Promise<boolean>;

interface PendingConfirm {
  id: number;
  options: ConfirmOptions;
  resolve: (value: boolean) => void;
}

const ConfirmDialogContext = createContext<ConfirmFn | null>(null);

export function ConfirmDialogProvider({ children }: { children: ReactNode }) {
  const [queue, setQueue] = useState<PendingConfirm[]>([]);
  const queueRef = useRef<PendingConfirm[]>([]);
  const nextIdRef = useRef(0);

  useEffect(
    () => () => {
      for (const item of queueRef.current) {
        item.resolve(false);
      }
      queueRef.current = [];
    },
    [],
  );

  const confirm = useCallback<ConfirmFn>((input) => {
    const options: ConfirmOptions = typeof input === "string" ? { description: input } : input;
    // Prevent rapid double-clicks from queuing duplicate identical confirmations.
    if (queueRef.current.some((item) => item.options.description === options.description)) {
      return Promise.resolve(false);
    }
    return new Promise<boolean>((resolve) => {
      const entry: PendingConfirm = { id: ++nextIdRef.current, options, resolve };
      const next = [...queueRef.current, entry];
      queueRef.current = next;
      setQueue(next);
    });
  }, []);

  const settle = useCallback((id: number, accepted: boolean) => {
    const target = queueRef.current.find((item) => item.id === id);
    if (!target) return;
    const next = queueRef.current.filter((item) => item.id !== id);
    queueRef.current = next;
    setQueue(next);
    target.resolve(accepted);
  }, []);

  const current = queue[0];

  return (
    <ConfirmDialogContext.Provider value={confirm}>
      {children}
      {current ? (
        <AlertDialog
          key={current.id}
          open
          title={current.options.title}
          description={current.options.description}
          confirmLabel={current.options.confirmLabel}
          cancelLabel={current.options.cancelLabel}
          tone={current.options.tone ?? "danger"}
          onConfirm={() => settle(current.id, true)}
          onCancel={() => settle(current.id, false)}
        />
      ) : null}
    </ConfirmDialogContext.Provider>
  );
}

/**
 * Promise-based accessible confirm dialog backed by `<ConfirmDialogProvider>`.
 * Falls back to `window.confirm` only in isolated unit tests without a provider.
 */
export function useConfirmDialog(): ConfirmFn {
  const ctx = useContext(ConfirmDialogContext);
  return useCallback<ConfirmFn>(
    async (input) => {
      if (ctx) return ctx(input);
      const message = typeof input === "string" ? input : input.description;
      if (typeof window !== "undefined" && typeof window.confirm === "function") {
        return window.confirm(message);
      }
      return false;
    },
    [ctx],
  );
}
