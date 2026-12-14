import { Component, type ErrorInfo, type ReactNode } from "react";
import { useI18n } from "../i18n/I18nContext";
import { Button } from "./Button";

interface ErrorBoundaryState {
  error: Error | null;
}

function ErrorFallback({ error, onRetry }: { error: Error; onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <div className="wa-ui-error-boundary" role="alert">
      <div className="wa-ui-error-boundary-card">
        <h2>{t("ui.errorBoundary.title")}</h2>
        <p>{t("ui.errorBoundary.description")}</p>
        {error.message ? <p>{error.message}</p> : null}
        <div className="wa-ui-error-boundary-actions">
          <Button variant="primary" onClick={onRetry}>
            {t("ui.errorBoundary.reload")}
          </Button>
        </div>
      </div>
    </div>
  );
}

export class ExtensionErrorBoundary extends Component<
  { children?: ReactNode; onReset?: () => void },
  ErrorBoundaryState
> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error is rendered in the boundary fallback without crashing the host surface.
  }

  private handleReset = () => {
    this.setState({ error: null });
    if (this.props.onReset) {
      this.props.onReset();
    } else if (typeof window !== "undefined" && typeof window.location?.reload === "function") {
      try {
        window.location.reload();
      } catch {
        // Reload may be unavailable in test environments.
      }
    }
  };

  override render(): ReactNode {
    if (this.state.error) {
      return <ErrorFallback error={this.state.error} onRetry={this.handleReset} />;
    }
    return this.props.children;
  }
}
