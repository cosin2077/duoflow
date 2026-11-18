import { ChevronRight } from "lucide-react";
import { COMPOSER_SLASH_COMMANDS, type ComposerSlashCommand } from "../chat/slash-commands";

const featured = new Set(["/summarize", "/research", "/explain", "/model"]);

function CommandRow({ command }: { command: ComposerSlashCommand }) {
  return (
    <details>
      <summary>
        <ChevronRight size={14} aria-hidden="true" />
        <code>{command.name}</code>
        <span>{command.description}</span>
      </summary>
      <p>
        用法：
        <code>
          {command.name}
          {command.usage ? ` ${command.usage}` : ""}
        </code>
        {command.runningOnly && "（任务运行中）"}
      </p>
    </details>
  );
}

export function ReferenceCommandsView() {
  return (
    <section
      className="wa-ref-commands"
      data-settings-section="slash-commands"
      aria-label="内置斜杠指令"
    >
      <header>
        <h2>斜杠自动化技能</h2>
        <p>
          在输入框键入 <code>/</code> 即可查看和使用指令。
        </p>
      </header>
      <div className="wa-ref-command-list">
        {COMPOSER_SLASH_COMMANDS.filter(({ name }) => featured.has(name)).map((command) => (
          <CommandRow key={command.name} command={command} />
        ))}
      </div>
      <details className="wa-ref-more-commands">
        <summary>查看全部内置指令</summary>
        <div className="wa-ref-command-list">
          {COMPOSER_SLASH_COMMANDS.filter(({ name }) => !featured.has(name)).map((command) => (
            <CommandRow key={command.name} command={command} />
          ))}
        </div>
      </details>
    </section>
  );
}
