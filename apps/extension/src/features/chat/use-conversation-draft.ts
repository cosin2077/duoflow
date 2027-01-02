import type { ConversationId } from "@duoflow/contracts";
import { useEffect, useState } from "react";

import type { ConversationDraftController, ConversationDraftView } from "./draft-controller";

export function useConversationDraft(
  controller: ConversationDraftController,
  conversationId: ConversationId | undefined,
): ConversationDraftView | undefined {
  return useConversationDraftState(controller, conversationId).view;
}

export function useConversationDraftState(
  controller: ConversationDraftController,
  conversationId: ConversationId | undefined,
) {
  const cached =
    conversationId === undefined ? undefined : controller.getCachedView(conversationId);
  const [view, setView] = useState<ConversationDraftView | undefined>(cached);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    void attempt; // An explicit retry repeats the persisted read.
    setError(false);
    if (conversationId === undefined) {
      setView(undefined);
      return;
    }
    const currentCached = controller.getCachedView(conversationId);
    setView(currentCached);
    let active = true;
    const unsubscribe = controller.subscribe(conversationId, (next) => {
      if (active) {
        setView(next);
        setError(false);
      }
    });
    if (
      attempt === 0 &&
      controller.isLocallySeeded(conversationId) &&
      currentCached !== undefined
    ) {
      return () => {
        active = false;
        unsubscribe();
      };
    }
    void controller.load(conversationId).then(
      (next) => {
        if (active) {
          setView(controller.getCachedView(conversationId) ?? next);
          setError(false);
        }
      },
      () => {
        if (active && controller.getCachedView(conversationId) === undefined) {
          setError(true);
        }
      },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [controller, conversationId, attempt]);

  const resolvedView =
    view?.draft.conversationId === conversationId
      ? view
      : cached?.draft.conversationId === conversationId
        ? cached
        : undefined;

  return {
    view: resolvedView,
    error: resolvedView === undefined ? error : false,
    retry: () => setAttempt((value) => value + 1),
  };
}
