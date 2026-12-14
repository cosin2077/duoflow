import { type ReactNode, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ChromeI18nProvider } from "../platform/i18n/I18nContext";
import { ConfirmDialogProvider } from "../platform/ui/Dialog";
import { ExtensionErrorBoundary } from "../platform/ui/ErrorBoundary";
import { $ui, ensureOpenUiShadowRoot, UiRootProvider } from "../platform/ui/ui-root";

export interface MountExtensionSurfaceOptions {
  hostSelector?: string;
  surfaceName: string;
  initialTitle?: string;
  shadowStyles?: readonly string[];
  useShadow?: boolean;
  children: ReactNode;
}

/**
 * Unified bootstrap for all extension HTML entrypoints (Side Panel, Options,
 * Attachment Preview, Welcome). Guarantees `<StrictMode>`, `<ExtensionErrorBoundary>`,
 * `<ChromeI18nProvider syncDocumentLang>`, `<UiRootProvider>`, and `<ConfirmDialogProvider>`.
 */
export function mountExtensionSurface({
  hostSelector = "#root",
  surfaceName,
  initialTitle,
  shadowStyles = [],
  useShadow = true,
  children,
}: MountExtensionSurfaceOptions): void {
  if (initialTitle) {
    document.title = initialTitle;
  }
  const host = $ui<HTMLElement>(hostSelector);
  if (!host) throw new Error(`${surfaceName} root is missing`);
  const root = useShadow ? ensureOpenUiShadowRoot(host, shadowStyles) : host;
  // Mount React into a layout-transparent child so initial createRoot commit never
  // detaches sibling `.wa-overlay-root` portals attached to `root` during first render.
  const appMount = document.createElement("div");
  appMount.style.display = "contents";
  root.append(appMount);

  createRoot(appMount).render(
    <StrictMode>
      <ChromeI18nProvider syncDocumentLang>
        <UiRootProvider container={root}>
          <ExtensionErrorBoundary>
            <ConfirmDialogProvider>{children}</ConfirmDialogProvider>
          </ExtensionErrorBoundary>
        </UiRootProvider>
      </ChromeI18nProvider>
    </StrictMode>,
  );
}
