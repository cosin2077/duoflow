import type { AgentBehaviorSettings } from "@web-assist/contracts";
import { Download } from "lucide-react";

export function ConversationExportView({
  agent,
  onAgentChange,
}: {
  agent: AgentBehaviorSettings;
  onAgentChange(next: AgentBehaviorSettings): void;
}) {
  return (
    <section
      className="wa-settings-section"
      aria-labelledby="conversation-export-title"
      data-settings-section="conversation-export"
      data-settings-category="interaction"
    >
      <header className="wa-section-heading">
        <Download aria-hidden="true" />
        <h2 id="conversation-export-title">对话导出</h2>
      </header>
      <label className="wa-field" data-settings-level="advanced">
        <span className="wa-field-label">导出格式</span>
        <select
          aria-label="对话导出格式"
          value={agent.conversationExportFormat}
          onChange={(event) =>
            onAgentChange({
              ...agent,
              conversationExportFormat: event.currentTarget
                .value as AgentBehaviorSettings["conversationExportFormat"],
            })
          }
        >
          <option value="json">JSON</option>
          <option value="markdown">Markdown</option>
          <option value="html">HTML</option>
        </select>
      </label>
      <label className="wa-check-line" data-settings-level="advanced">
        <input
          type="checkbox"
          checked={agent.conversationExportIncludeExecution}
          onChange={(event) =>
            onAgentChange({
              ...agent,
              conversationExportIncludeExecution: event.currentTarget.checked,
            })
          }
        />
        <span>
          包含工具执行过程
          <small>包含工具参数、结果和状态；推理内容不会导出。</small>
        </span>
      </label>
      <label className="wa-check-line" data-settings-level="advanced">
        <input
          type="checkbox"
          checked={agent.conversationExportIncludeAttachments}
          onChange={(event) =>
            onAgentChange({
              ...agent,
              conversationExportIncludeAttachments: event.currentTarget.checked,
            })
          }
        />
        <span>
          包含附件原文件
          <small>关闭时仅导出元数据；启用后单次最多读取 64 MiB。</small>
        </span>
      </label>
    </section>
  );
}
