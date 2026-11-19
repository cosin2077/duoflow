import type { AgentBehaviorSettings } from "@web-assist/contracts";
import { Select } from "../../platform/ui/Select";
import { SettingsField } from "./SettingsDesign";

export function HistoryDisplayField({
  value,
  onChange,
  advanced = false,
}: {
  value: AgentBehaviorSettings["historyDisplayMode"];
  onChange(value: AgentBehaviorSettings["historyDisplayMode"]): void;
  advanced?: boolean;
}) {
  const label = "压缩后的历史显示";
  return (
    <SettingsField
      label={label}
      id="wa-history-display"
      optionsTag="label"
      optionsClassName="wa-field"
      advanced={advanced}
      help={<>模型上下文显示摘要与近期原文；完整历史按每批 100 条加载。</>}
    >
      <Select
        id="wa-history-display"
        aria-label={label}
        value={value}
        onChange={(next) => onChange(next as AgentBehaviorSettings["historyDisplayMode"])}
      >
        <option value="context">模型上下文（推荐）</option>
        <option value="full">完整历史</option>
      </Select>
    </SettingsField>
  );
}

export function RunningSendModeField({
  value,
  onChange,
  advanced = false,
}: {
  value: AgentBehaviorSettings["runningSendMode"];
  onChange(value: AgentBehaviorSettings["runningSendMode"]): void;
  advanced?: boolean;
}) {
  const label = "运行中发送方式";
  return (
    <SettingsField
      label={label}
      id="wa-running-send-mode"
      optionsTag="label"
      optionsClassName="wa-field"
      advanced={advanced}
      help={<>新消息默认排队或插话；按 Ctrl+Enter / ⌘+Enter 总是立即插话。</>}
    >
      <Select
        id="wa-running-send-mode"
        aria-label={label}
        value={value}
        onChange={(next) => onChange(next as AgentBehaviorSettings["runningSendMode"])}
      >
        <option value="queue">默认排队</option>
        <option value="steer">默认插话</option>
      </Select>
    </SettingsField>
  );
}
