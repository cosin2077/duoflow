import type { ConversationDraft, ConversationId } from "@duoflow/contracts";
import { type RefObject, useCallback, useMemo, useRef } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import { createChromeRpcClient } from "../../platform/messaging/client";
import type { Toast } from "../notifications/page-toasts";
import type { SkillDraftCardData } from "../skill-recording/SkillDraftCard";
import { buildSkillRepairPrompt } from "../skill-recording/synthesis-prompt";
import { useSkillRecording } from "../skill-recording/use-skill-recording";
import type { FollowedTab } from "./active-tab";
import { errorText } from "./sidepanel-chat-helpers";

export function useSidePanelSkillTeaching({
  conversationId,
  displayedPage,
  onSend,
  toastPush,
}: {
  conversationId: ConversationId;
  displayedPage: FollowedTab | undefined;
  onSend(draft: ConversationDraft): Promise<unknown>;
  toastPush: RefObject<((toast: Omit<Toast, "id">) => void) | undefined>;
}) {
  const { t } = useI18n();
  const skillRpc = useMemo(() => createChromeRpcClient(), []);
  const lastEpisodeArtifactPathRef = useRef<string | undefined>(undefined);

  const triggerSkillSynthesis = useCallback(
    (
      synthesisPrompt: string,
      recordedSession?: { episodeArtifact?: { path?: string | undefined } | undefined },
    ) => {
      if (recordedSession?.episodeArtifact?.path) {
        lastEpisodeArtifactPathRef.current = recordedSession.episodeArtifact.path;
      }
      void onSend({
        conversationId,
        text: synthesisPrompt,
        artifactIds: [],
        revision: 0,
        updatedAt: Date.now(),
      });
    },
    [conversationId, onSend],
  );

  const handleTeachingError = useCallback(
    (message: string) => {
      toastPush.current?.({
        kind: "error",
        title: t("teach.startFailed", { error: message }),
      });
    },
    [t, toastPush],
  );

  const skillRecording = useSkillRecording({
    conversationId,
    targetTabId: displayedPage?.id,
    targetPageUrl: displayedPage?.url,
    onSynthesisReady: triggerSkillSynthesis,
    onError: handleTeachingError,
  });

  const handleStartTeaching = useCallback(
    (goal?: string) => {
      if (skillRecording.session) {
        if (skillRecording.session.status === "paused") {
          void skillRecording.resume();
        } else {
          void skillRecording.pause();
        }
        return;
      }
      void skillRecording.start(goal);
    },
    [skillRecording],
  );

  const handleTestRunSkill = useCallback(
    (skill: SkillDraftCardData) => {
      const prompt = `请直接调用 \`run_skill_guide\`（传入 \`allowDraft: true\` 试跑草稿，不要在试跑前自动发布）试跑技能「${skill.name}」（scope: ${skill.scope}${skill.site ? `, site: ${skill.site}` : ""}），并在关键提交步骤前向我确认。`;
      void onSend({
        conversationId,
        text: prompt,
        artifactIds: [],
        revision: 0,
        updatedAt: Date.now(),
      });
    },
    [conversationId, onSend],
  );

  const handlePublishSkill = useCallback(
    async (skill: SkillDraftCardData): Promise<boolean> => {
      try {
        await skillRpc.call("settings.skills.publish", {
          name: skill.name,
          scope: skill.scope,
          ...(skill.site ? { site: skill.site } : {}),
        });
        toastPush.current?.({
          kind: "success",
          title: `${skill.name} · ${t("teach.publishedBadge")}`,
        });
        return true;
      } catch (cause) {
        toastPush.current?.({
          kind: "error",
          title: errorText(cause, "发布技能失败"),
        });
        return false;
      }
    },
    [skillRpc, t, toastPush],
  );

  const handleRepairSkill = useCallback(
    (skill: SkillDraftCardData) => {
      const prompt = buildSkillRepairPrompt({
        skillName: skill.name,
        scope: skill.scope,
        site: skill.site,
        failureSummary: "部分步骤未按预期命中或筛选条件需要调整",
        episodeArtifactPath: lastEpisodeArtifactPathRef.current,
      });
      void onSend({
        conversationId,
        text: prompt,
        artifactIds: [],
        revision: 0,
        updatedAt: Date.now(),
      });
    },
    [conversationId, onSend],
  );

  return {
    skillRecording,
    handleStartTeaching,
    handleTestRunSkill,
    handlePublishSkill,
    handleRepairSkill,
  };
}
