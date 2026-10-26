import type { ConversationId } from "@web-assist/contracts";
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
  const [view, setView] = useState<ConversationDraftView>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    void attempt; // An explicit retry repeats the persisted read.
    setView(undefined);
    setError(false);
    if (conversationId === undefined) return;
    let active = true;
    const unsubscribe = controller.subscribe(conversationId, (next) => {
      if (active) {
        setView(next);
        setError(false);
      }
    });
    void controller.load(conversationId).then(
      (next) => {
        if (active) setView(next);
      },
      () => {
        if (active) setError(true);
      },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [controller, conversationId, attempt]);

  return {
    view: view?.draft.conversationId === conversationId ? view : undefined,
    error,
    retry: () => setAttempt((value) => value + 1),
  };
}
