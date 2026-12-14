import type { StarterTemplate } from "@duoflow/contracts";
import { Pencil } from "lucide-react";
import { useMemo, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import {
  providerOnboardingAction,
  providerOnboardingHint,
  providerOnboardingPermissions,
  providerOnboardingTitle,
} from "./provider-onboarding";
import { StarterTemplatesDialog } from "./StarterTemplatesDialog";
import { starterTemplateVisual } from "./starter-template-visual";

export function ConversationEmptyState({
  providerNotConfigured,
  editStarterTemplatesInSettings,
  pageUnavailable,
  starterTemplates,
  onConnectModel,
  onManageStarterTemplates,
  onSaveStarterTemplates,
  onEmptyPrompt,
}: {
  providerNotConfigured: boolean | undefined;
  editStarterTemplatesInSettings: boolean;
  pageUnavailable: boolean | undefined;
  starterTemplates: readonly StarterTemplate[];
  onConnectModel?: (() => void) | undefined;
  onManageStarterTemplates?: (() => void) | undefined;
  onSaveStarterTemplates?: ((templates: StarterTemplate[]) => Promise<void>) | undefined;
  onEmptyPrompt?: ((prompt: string) => void) | undefined;
}) {
  const { t, locale } = useI18n();
  const [templatesOpen, setTemplatesOpen] = useState(false);

  const keyedStarterTemplates = useMemo(() => {
    const counts = new Map<string, number>();
    return starterTemplates.map((template) => {
      const base = `${template.label}\u0000${template.prompt}`;
      const seen = counts.get(base) ?? 0;
      counts.set(base, seen + 1);
      return { ...template, key: `${base}\u0000${seen}` };
    });
  }, [starterTemplates]);

  return (
    <div className="wa-conversation-empty-state">
      {providerNotConfigured ? (
        (() => {
          const onboardingLang = locale.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
          return (
            <div className="wa-provider-connect" role="status">
              <strong>{providerOnboardingTitle(onboardingLang)}</strong>
              <span>{providerOnboardingHint(onboardingLang)}</span>
              {onConnectModel ? (
                <button type="button" onClick={onConnectModel}>
                  {providerOnboardingAction(onboardingLang)}
                </button>
              ) : null}
              <details className="wa-onboarding-permissions">
                <summary>{t("chat.empty.permissionsSummary")}</summary>
                <p>{providerOnboardingPermissions(onboardingLang)}</p>
              </details>
            </div>
          );
        })()
      ) : (
        <>
          <strong className="wa-welcome-title">
            {editStarterTemplatesInSettings ? t("chat.empty.title") : t("chat.empty.titlePage")}
          </strong>
          <strong className="wa-welcome-title-compact">{t("chat.empty.titleCompact")}</strong>
          <span className="wa-r9-empty-hint">
            {pageUnavailable
              ? t("chat.empty.subtitlePureChat")
              : editStarterTemplatesInSettings
                ? t("chat.empty.subtitle")
                : t("chat.empty.subtitlePage")}
          </span>
          <span className="wa-welcome-hint-compact">
            {pageUnavailable
              ? t("chat.empty.subtitlePureChatCompact")
              : t("chat.empty.subtitleCompact")}
          </span>
          <div className="wa-r9-template-heading">
            <span>{t("chat.empty.quickStart")}</span>
            {onManageStarterTemplates || onSaveStarterTemplates ? (
              <button
                type="button"
                aria-label={t("chat.empty.manageTemplatesAria")}
                aria-haspopup={onManageStarterTemplates ? undefined : "dialog"}
                onClick={onManageStarterTemplates ?? (() => setTemplatesOpen(true))}
              >
                {!editStarterTemplatesInSettings ? <Pencil aria-hidden="true" size={13} /> : null}
                {t("chat.empty.edit")}
              </button>
            ) : null}
          </div>
          <div className="wa-r9-template-list">
            {keyedStarterTemplates.map(({ key, label, prompt }, index) => {
              const visual = starterTemplateVisual(label, prompt, index, t);
              const TemplateIcon = visual.icon;
              return (
                <button
                  key={key}
                  type="button"
                  aria-label={visual.accessibleName}
                  onClick={() => onEmptyPrompt?.(visual.displayPrompt)}
                >
                  <TemplateIcon aria-hidden="true" size={16} strokeWidth={1.6} />
                  <span>
                    <span className="wa-starter-title-row">
                      <b>{visual.displayLabel}</b>
                      {visual.badge ? <em className="wa-starter-badge">{visual.badge}</em> : null}
                    </span>
                    <i>{visual.desc ?? visual.displayPrompt}</i>
                  </span>
                </button>
              );
            })}
            {templatesOpen && onSaveStarterTemplates ? (
              <StarterTemplatesDialog
                templates={starterTemplates}
                onSave={onSaveStarterTemplates}
                onClose={() => setTemplatesOpen(false)}
              />
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
