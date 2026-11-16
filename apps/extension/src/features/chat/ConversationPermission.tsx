import type { RunMode } from "@web-assist/contracts";
import { Check, ChevronDown, Eye, Settings, Shield, Zap } from "lucide-react";
import { useState } from "react";
import { ActionMenu } from "./ActionMenu";

export interface ConversationPermissionProps {
  mode?: RunMode | undefined;
  /** Inherited mode is supplementary information; the trigger always names the selection. */
  effectiveMode?: RunMode | undefined;
  disabled?: boolean | undefined;
  disabledDescription?: string | undefined;
  onChange(mode: RunMode | undefined): Promise<void>;
  onSaving?(saving: boolean): void;
}
const options = [
  {
    mode: undefined,
    label: "跟随全局设置",
    description: "使用插件设置中的运行权限",
    Icon: Settings,
  },
  { mode: "read_only", label: "只读", description: "仅允许读取，不修改页面或数据", Icon: Eye },
  {
    mode: "guarded",
    label: "按需确认",
    description: "浏览与普通交互直接执行；提交、写入和代码需确认",
    Icon: Shield,
  },
  {
    mode: "autonomous",
    label: "自动执行",
    description: "允许主 Agent 自动执行提交、写入和代码；部分原生能力仍需确认",
    // Zap, not Play: the triangle read as a media "play/pause" control (R3-A/Q2).
    Icon: Zap,
  },
] as const;
export function ConversationPermission({
  mode,
  effectiveMode,
  disabled,
  disabledDescription,
  onChange,
  onSaving,
}: ConversationPermissionProps) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const selected = options.find((option) => option.mode === mode) ?? options[0];
  const inherited =
    mode === undefined && effectiveMode !== undefined
      ? (options.find((option) => option.mode === effectiveMode) ?? undefined)
      : undefined;
  const TriggerIcon = selected.Icon;
  const triggerText = mode === undefined ? "跟随全局" : selected.label;
  const description = inherited
    ? `跟随全局设置，当前生效：${inherited.label}。${inherited.description}`
    : selected.description;
  return (
    <div className="wa-permission-control">
      <ActionMenu
        align="start"
        label={`会话运行权限：${selected.label}`}
        tooltip={inherited ? `跟随全局设置 · 当前：${inherited.label}` : false}
        description={description}
        icon={
          <>
            <TriggerIcon aria-hidden="true" size={14} strokeWidth={1.6} />
            <span className="wa-r9-permission-label">{triggerText}</span>
            <ChevronDown aria-hidden="true" size={12} strokeWidth={1.8} className="wa-r9-chevron" />
          </>
        }
        disabled={disabled || saving}
        disabledDescription={disabledDescription}
      >
        {options.map((option) => (
          <button
            key={option.label}
            type="button"
            className="wa-permission-item"
            role="menuitemradio"
            aria-label={option.label}
            aria-description={option.description}
            aria-checked={option.mode === mode}
            disabled={disabled || saving}
            onClick={(event) => {
              if (!event.nativeEvent.isTrusted || disabled || saving) return;
              setSaving(true);
              onSaving?.(true);
              setError(undefined);
              void onChange(option.mode)
                .catch((cause: unknown) =>
                  setError(cause instanceof Error ? cause.message : "权限保存失败"),
                )
                .finally(() => {
                  setSaving(false);
                  onSaving?.(false);
                });
            }}
          >
            <option.Icon aria-hidden="true" size={16} />
            <span className="wa-permission-item-copy">
              <strong>{option.label}</strong>
              <small>{option.description}</small>
            </span>
            {option.mode === mode ? <Check aria-hidden="true" size={16} /> : null}
          </button>
        ))}
      </ActionMenu>
      {error ? <span role="alert">{error}</span> : null}
    </div>
  );
}
