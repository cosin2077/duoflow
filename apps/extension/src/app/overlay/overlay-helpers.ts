import { PRODUCT_NAME } from "@duoflow/brand";
import {
  type AnnotationRecord,
  AnnotationRecordSchema,
  type ArtifactId,
  type PageAnnotationRecord,
  type ReadingAidResult,
  type ResearchAnchorRecord,
  SettingsSnapshotSchema,
  type ShortcutSettings,
  type TextQuoteAnchor,
} from "@duoflow/contracts";
import type { AgentStatusSummary } from "../../features/agent/source";
import type { PageAgentLauncherState } from "../../features/notifications/page-agent-launcher";
import { resolveAnnotationColor } from "../../features/research/annotations";
import type { ResearchPopoverPosition } from "../../features/research/floating-position";
import type { useI18n } from "../../platform/i18n/I18nContext";
import type { SidePanelIntent } from "../../platform/side-panel-intent";

export interface SelectionState {
  text: string;
  anchor: TextQuoteAnchor;
  segments?: TextQuoteAnchor[];
  range: Range;
  position: ResearchPopoverPosition;
  toolbarPosition: ResearchPopoverPosition;
}

export interface TranslationCardState {
  requestId?: string;
  kind: "translation" | "explanation";
  selectedText: string;
  targetLanguage?: string;
  anchor?: TextQuoteAnchor;
  range?: Range;
  researchAnchorId?: ResearchAnchorRecord["id"];
  result?: string;
  readingAid?: ReadingAidResult;
  error?: string;
  loading: boolean;
  startedAt?: number;
  position: ResearchPopoverPosition;
  size?: { width: number; height: number };
}

export interface SelectionSpeechState {
  id: string;
  text: string;
  position: ResearchPopoverPosition;
  range?: Range;
}

export const DEFAULT_SHORTCUTS: ShortcutSettings = SettingsSnapshotSchema.parse({
  providers: { profiles: [] },
}).shortcuts;

export function matchesShortcut(event: KeyboardEvent, shortcut: string): boolean {
  const parts = shortcut
    .toLowerCase()
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return false;
  const key = parts.at(-1);
  const modifiers = new Set(parts.slice(0, -1));
  if (
    event.altKey !== modifiers.has("alt") ||
    event.shiftKey !== modifiers.has("shift") ||
    event.ctrlKey !== modifiers.has("ctrl") ||
    event.metaKey !== (modifiers.has("meta") || modifiers.has("cmd"))
  ) {
    return false;
  }
  return event.key.toLowerCase() === key;
}

export function viewport() {
  return {
    width: typeof window === "undefined" ? 1280 : window.innerWidth,
    height: typeof window === "undefined" ? 800 : window.innerHeight,
  };
}

export function launcherStateFromSummary(
  summary: AgentStatusSummary | undefined,
  t: ReturnType<typeof useI18n>["t"],
): PageAgentLauncherState {
  if (!summary) {
    return {
      state: "idle",
      phase: "idle",
      label: "",
      outcome: undefined,
      approvals: 0,
      busy: false,
    };
  }
  const attention = summary.approvalCount + summary.uncertainCount;
  if (attention > 0) {
    return {
      state: "paused",
      phase: "attention",
      label: summary.approvalCount > 0 ? t("chat.waitingApproval") : t("fab.statusNeedsReview"),
      outcome: undefined,
      approvals: attention,
      busy: false,
    };
  }
  if (summary.activeCount > 0) {
    return {
      state: "running",
      phase: "working",
      label:
        summary.tabActiveCount > 0
          ? t("fab.statusWorkingPage")
          : t("fab.statusActiveCount", { count: summary.activeCount }),
      outcome: undefined,
      approvals: 0,
      busy: true,
    };
  }
  return {
    state: "idle",
    phase: "idle",
    label: "",
    outcome: undefined,
    approvals: 0,
    busy: false,
  };
}

export function toAnnotationRecord(record: PageAnnotationRecord): AnnotationRecord | undefined {
  if (record.target.kind !== "text") return undefined;
  const anchor = record.target.anchor;
  const note = record.content?.sections?.map((s) => s.markdown).join("\n\n");
  return AnnotationRecordSchema.parse({
    id: record.id,
    pageKey: record.pageKey,
    anchor: {
      exact: anchor.exact,
      prefix: anchor.prefix ?? "",
      suffix: anchor.suffix ?? "",
      start: anchor.startHint ?? 0,
      end: anchor.endHint ?? (anchor.startHint ?? 0) + anchor.exact.length,
    },
    color: resolveAnnotationColor(record.presentation.color),
    ...(note ? { note } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
}

export function buildReadingAidResult(input: {
  kind: "translation" | "explanation";
  translation?: string | undefined;
  explanation?: string | undefined;
  sources?: ReadingAidResult["sources"] | undefined;
}): ReadingAidResult | undefined {
  if (!input.translation && !input.explanation) return undefined;
  return {
    kind: input.kind,
    ...(input.translation ? { translation: input.translation } : {}),
    ...(input.explanation ? { explanation: input.explanation } : {}),
    sources: input.sources ?? [],
  };
}

export function buildSelectionComposeIntent(input: {
  text: string;
  prefix?: string | undefined;
  suffix?: string | undefined;
}): { intent: SidePanelIntent; stagedNotice: string } {
  return {
    intent: {
      view: "chat",
      action: "compose_context",
      intentId: crypto.randomUUID(),
      createdAt: Date.now(),
      sourceUrl: location.href,
      sourceTitle: document.title,
      context: {
        kind: "selection",
        text: input.text,
        ...(input.prefix ? { prefix: input.prefix } : {}),
        ...(input.suffix ? { suffix: input.suffix } : {}),
      },
    },
    stagedNotice: `选区内容已暂存，请点击右上角 ${PRODUCT_NAME} 图标打开侧栏`,
  };
}

export function buildTranslationFollowupIntent(input: {
  selectedText: string;
  resultText: string;
  mode: "translation" | "explanation";
}): { intent: SidePanelIntent; stagedNotice: string } {
  return {
    intent: {
      view: "chat",
      action: "compose_context",
      intentId: crypto.randomUUID(),
      createdAt: Date.now(),
      sourceUrl: location.href,
      sourceTitle: document.title,
      context: {
        kind: "translation_followup",
        selectedText: input.selectedText,
        resultText: input.resultText,
        mode: input.mode,
      },
    },
    stagedNotice: `翻译内容已暂存，请点击右上角 ${PRODUCT_NAME} 图标打开侧栏`,
  };
}

export function buildArtifactComposeIntent(input: { artifactId: ArtifactId; label: string }): {
  intent: SidePanelIntent;
  stagedNotice: string;
} {
  return {
    intent: {
      view: "chat",
      action: "compose_context",
      intentId: crypto.randomUUID(),
      createdAt: Date.now(),
      sourceUrl: location.href,
      sourceTitle: document.title,
      context: {
        kind: "artifact",
        artifactId: input.artifactId,
        label: input.label,
      },
    },
    stagedNotice: `截图已保存，请点击右上角 ${PRODUCT_NAME} 图标在侧栏查看`,
  };
}
