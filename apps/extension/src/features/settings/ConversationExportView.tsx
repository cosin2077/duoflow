import type { AgentBehaviorSettings } from "@web-assist/contracts";
import { Download } from "lucide-react";
import { Select } from "../../platform/ui/Select";
import { SettingsField, SettingsSection } from "./SettingsDesign";

export function ConversationExportView({
  agent,
  onAgentChange,
}: {
  agent: AgentBehaviorSettings;
  onAgentChange(next: AgentBehaviorSettings): void;
}) {
  return (
    <SettingsSection
      className="wa-settings-section"
      aria-labelledby="conversation-export-title"
      data-settings-section="conversation-export"
      data-settings-category="interaction"
      title="对话交互与导出"
      heading={
        <header className="wa-section-heading">
          <Download aria-hidden="true" />
          <h2 id="conversation-export-title">对话交互与导出</h2>
        </header>
      }
    >
      <SettingsField
        label="运行中发送方式"
        id="wa-running-send-mode"
        optionsTag="label"
        optionsClassName="wa-field"
        help={<>新消息默认排队或插话；按 Ctrl+Enter / ⌘+Enter 总是立即插话。</>}
      >
        <Select
          id="wa-running-send-mode"
          aria-label="运行中发送方式"
          value={agent.runningSendMode}
          onChange={(value) =>
            onAgentChange({
              ...agent,
              runningSendMode: value as AgentBehaviorSettings["runningSendMode"],
            })
          }
        >
          <option value="queue">默认排队</option>
          <option value="steer">默认插话</option>
        </Select>
      </SettingsField>
      <SettingsField
        label="导出格式"
        id="wa-export-format"
        optionsTag="label"
        optionsClassName="wa-field"
        advanced
        help={<>聊天中的 JSON 导出使用已记录的实际 LLM 请求和返回；需先开启 LLM 请求记录。</>}
      >
        <Select
          id="wa-export-format"
          aria-label="对话导出格式"
          value={agent.conversationExportFormat}
          onChange={(value) =>
            onAgentChange({
              ...agent,
              conversationExportFormat: value as AgentBehaviorSettings["conversationExportFormat"],
            })
          }
        >
          <option value="json">JSON</option>
          <option value="markdown">Markdown</option>
          <option value="html">HTML</option>
        </Select>
      </SettingsField>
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
    </SettingsSection>
  );
}
