import type { ConversationId } from "@web-assist/contracts";
import { useEffect, useState } from "react";

import type { ConversationDraftController, ConversationDraftView } from "./draft-controller";

export function useConversationDraft(
  controller: ConversationDraftController,
  conversationId: ConversationId | undefined,
): ConversationDraftView | undefined {
  const [view, setView] = useState<ConversationDraftView>();

  useEffect(() => {
    setView(undefined);
    if (conversationId === undefined) return;
    let active = true;
    const unsubscribe = controller.subscribe(conversationId, (next) => {
      if (active) setView(next);
    });
    void controller.load(conversationId).then((next) => {
      if (active) setView(next);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [controller, conversationId]);

  return view;
}
