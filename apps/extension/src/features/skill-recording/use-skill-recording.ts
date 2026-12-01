import { useCallback, useEffect, useState } from "react";
import { createChromeRpcClient } from "../../platform/messaging/client";
import {
  type RecordingAnalysisState,
  SKILL_RECORDING_ANALYSIS_BROADCAST_TYPE,
  SKILL_RECORDING_BROADCAST_TYPE,
  SKILL_RECORDING_FINISH_BROADCAST_TYPE,
  type SkillRecordingFinishMode,
  type SkillRecordingIntentRefinement,
  type SkillRecordingRpcResult,
  type SkillRecordingSession,
} from "./types";

const rpc = createChromeRpcClient();

export interface UseSkillRecordingOptions {
  conversationId: string;
  targetTabId?: number | undefined;
  targetPageUrl?: string | undefined;
  onSynthesisReady?: (
    synthesisPrompt: string,
    session: SkillRecordingSession,
    mode?: SkillRecordingFinishMode,
  ) => void;
  onError?: (error: string) => void;
}

export function useSkillRecording({
  conversationId,
  targetTabId,
  targetPageUrl,
  onSynthesisReady,
  onError,
}: UseSkillRecordingOptions) {
  const [session, setSession] = useState<SkillRecordingSession | null>(null);
  const [analysis, setAnalysis] = useState<RecordingAnalysisState | null>(null);
  const [busy, setBusy] = useState(false);

  const syncStatus = useCallback(async () => {
    try {
      const result = (await rpc.call("skill-recording.manage", {
        action: "status",
        conversationId,
      })) as SkillRecordingRpcResult;
      const next = result?.state ?? null;
      setSession(next && (next.status === "recording" || next.status === "paused") ? next : null);
      const nextAnalysis = result?.analysis ?? null;
      setAnalysis(
        nextAnalysis && nextAnalysis.conversationId === conversationId ? nextAnalysis : null,
      );
    } catch {
      // Ignore in test environments without Chrome runtime.
    }
  }, [conversationId]);

  useEffect(() => {
    void syncStatus();
  }, [syncStatus]);

  useEffect(() => {
    if (typeof chrome === "undefined" || !chrome.runtime?.onMessage) return;
    const listener = (message: unknown) => {
      if (!message || typeof message !== "object" || !("type" in message)) return;
      const typed = message as {
        type?: unknown;
        state?: SkillRecordingSession | null;
        analysis?: RecordingAnalysisState | null;
        conversationId?: string;
        synthesisPrompt?: string;
        mode?: SkillRecordingFinishMode;
      };
      if (typed.type === SKILL_RECORDING_BROADCAST_TYPE) {
        const next = typed.state ?? null;
        if (
          next &&
          next.conversationId === conversationId &&
          (next.status === "recording" || next.status === "paused")
        ) {
          setSession(next);
        } else {
          setSession(null);
        }
      } else if (typed.type === SKILL_RECORDING_ANALYSIS_BROADCAST_TYPE) {
        const nextAnalysis = typed.analysis ?? null;
        if (nextAnalysis && nextAnalysis.conversationId === conversationId) {
          setAnalysis(nextAnalysis);
        } else if (!nextAnalysis) {
          setAnalysis(null);
        }
      } else if (
        typed.type === SKILL_RECORDING_FINISH_BROADCAST_TYPE &&
        typed.conversationId === conversationId &&
        typed.state &&
        typed.synthesisPrompt
      ) {
        setSession(null);
        setAnalysis(null);
        onSynthesisReady?.(typed.synthesisPrompt, typed.state, typed.mode);
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, [conversationId, onSynthesisReady]);

  const start = useCallback(
    async (goal?: string) => {
      setBusy(true);
      try {
        const result = (await rpc.call("skill-recording.manage", {
          action: "start",
          conversationId,
          ...(goal ? { goal } : {}),
          ...(targetTabId !== undefined ? { tabId: targetTabId } : {}),
          ...(targetPageUrl ? { pageUrl: targetPageUrl } : {}),
        })) as SkillRecordingRpcResult;
        if (!result.ok) {
          onError?.(result.error ?? "无法启动演示录制");
          return false;
        }
        setAnalysis(null);
        setSession(result.state ?? null);
        return true;
      } catch (error) {
        onError?.(error instanceof Error ? error.message : String(error));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [conversationId, targetTabId, targetPageUrl, onError],
  );

  const pause = useCallback(async () => {
    setBusy(true);
    try {
      const result = (await rpc.call("skill-recording.manage", {
        action: "pause",
        conversationId,
      })) as SkillRecordingRpcResult;
      if (result.ok) setSession(result.state ?? null);
    } finally {
      setBusy(false);
    }
  }, [conversationId]);

  const resume = useCallback(async () => {
    setBusy(true);
    try {
      const result = (await rpc.call("skill-recording.manage", {
        action: "resume",
        conversationId,
      })) as SkillRecordingRpcResult;
      if (result.ok) setSession(result.state ?? null);
    } finally {
      setBusy(false);
    }
  }, [conversationId]);

  const cancel = useCallback(async () => {
    setBusy(true);
    try {
      await rpc.call("skill-recording.manage", { action: "cancel", conversationId });
      setSession(null);
    } finally {
      setBusy(false);
    }
  }, [conversationId]);

  const cancelAnalysis = useCallback(async () => {
    setBusy(true);
    try {
      await rpc.call("skill-recording.manage", { action: "cancel_analysis", conversationId });
      setAnalysis(null);
    } finally {
      setBusy(false);
    }
  }, [conversationId]);

  const finish = useCallback(
    async (options?: {
      mode?: SkillRecordingFinishMode | undefined;
      refinement?: SkillRecordingIntentRefinement | undefined;
    }) => {
      setBusy(true);
      try {
        const mode: SkillRecordingFinishMode = options?.mode ?? "skill";
        const result = (await rpc.call("skill-recording.manage", {
          action: "stop",
          conversationId,
          triggerSynthesis: true,
          mode,
          ...(options?.refinement ? { refinement: options.refinement } : {}),
        })) as SkillRecordingRpcResult;
        setSession(null);
        if (result.ok && result.analysis) {
          setAnalysis(result.analysis);
        } else if (result.ok && result.state && result.synthesisPrompt) {
          onSynthesisReady?.(result.synthesisPrompt, result.state, result.mode ?? mode);
        } else if (!result.ok && result.error) {
          onError?.(result.error);
        }
      } finally {
        setBusy(false);
      }
    },
    [conversationId, onSynthesisReady, onError],
  );

  const updateGoal = useCallback(
    async (goal: string) => {
      const result = (await rpc.call("skill-recording.manage", {
        action: "update_goal",
        conversationId,
        goal,
      })) as SkillRecordingRpcResult;
      if (result.ok && result.state) setSession(result.state);
    },
    [conversationId],
  );

  const updateStep = useCallback(
    async (stepId: string, patch: { note?: string; isParameter?: boolean }) => {
      const result = (await rpc.call("skill-recording.manage", {
        action: "update_step",
        conversationId,
        stepId,
        ...patch,
      })) as SkillRecordingRpcResult;
      if (result.ok && result.state) setSession(result.state);
    },
    [conversationId],
  );

  const deleteStep = useCallback(
    async (stepId: string) => {
      const result = (await rpc.call("skill-recording.manage", {
        action: "delete_step",
        conversationId,
        stepId,
      })) as SkillRecordingRpcResult;
      if (result.ok && result.state) setSession(result.state);
    },
    [conversationId],
  );

  return {
    session,
    analysis,
    busy,
    start,
    pause,
    resume,
    finish,
    cancel,
    cancelAnalysis,
    updateGoal,
    updateStep,
    deleteStep,
  };
}
