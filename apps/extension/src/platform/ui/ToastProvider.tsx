import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";
import {
  dismissToast,
  type PageToast,
  type ToastInput,
  type ToastPlacement,
  ToastViewport,
  upsertToast,
} from "../../features/notifications/page-toasts";

export interface ToastController {
  push: (input: ToastInput) => void;
  dismiss: (idOrKey: string) => void;
  toasts: PageToast[];
}

const ToastContext = createContext<ToastController | null>(null);

export function ToastProvider({
  children,
  placement = "settings",
  renderViewport = true,
}: {
  children: ReactNode;
  placement?: ToastPlacement;
  renderViewport?: boolean;
}) {
  const [toasts, setToasts] = useState<PageToast[]>([]);
  const push = useCallback((input: ToastInput) => {
    setToasts((current) => upsertToast(current, input));
  }, []);
  const dismiss = useCallback((idOrKey: string) => {
    setToasts((current) => dismissToast(current, idOrKey));
  }, []);
  const value = useMemo(() => ({ push, dismiss, toasts }), [dismiss, push, toasts]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      {renderViewport ? (
        <ToastViewport toasts={toasts} placement={placement} onDismiss={dismiss} />
      ) : null}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastController | null {
  return useContext(ToastContext);
}
