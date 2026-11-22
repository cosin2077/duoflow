import { ChevronRight } from "lucide-react";
import { useI18n } from "../../platform/i18n/I18nContext";
import {
  COMPOSER_SLASH_COMMANDS,
  type ComposerSlashCommand,
  localizeSlashCommand,
} from "../chat/slash-commands";

const featured = new Set(["/summarize", "/research", "/explain", "/model"]);

function CommandRow({ command }: { command: ComposerSlashCommand }) {
  const { t } = useI18n();
  const localized = localizeSlashCommand(command, t);
  return (
    <details>
      <summary>
        <ChevronRight size={14} aria-hidden="true" />
        <code>{command.name}</code>
        <span>{localized.description}</span>
      </summary>
      <p>
        {t("settings.commands.usage")}
        <code>
          {command.name}
          {localized.usage ? ` ${localized.usage}` : ""}
        </code>
        {command.runningOnly && t("settings.commands.runningOnly")}
      </p>
    </details>
  );
}

export function ReferenceCommandsView() {
  const { t } = useI18n();
  return (
    <section
      className="wa-ref-commands"
      data-settings-section="slash-commands"
      aria-label={t("settings.commands.aria")}
    >
      <header>
        <h2>{t("settings.commands.title")}</h2>
        <p>
          {t("settings.commands.introPrefix")}
          <code>/</code>
          {t("settings.commands.introSuffix")}
        </p>
      </header>
      <div className="wa-ref-command-list">
        {COMPOSER_SLASH_COMMANDS.filter(({ name }) => featured.has(name)).map((command) => (
          <CommandRow key={command.name} command={command} />
        ))}
      </div>
      <details className="wa-ref-more-commands">
        <summary>{t("settings.commands.viewAll")}</summary>
        <div className="wa-ref-command-list">
          {COMPOSER_SLASH_COMMANDS.filter(({ name }) => !featured.has(name)).map((command) => (
            <CommandRow key={command.name} command={command} />
          ))}
        </div>
      </details>
    </section>
  );
}
