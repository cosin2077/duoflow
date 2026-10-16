import { useEffect, useRef, useState } from "react";
import { RpcClientError } from "../../platform/messaging/client";
import type { AgentSource } from "../agent/source";

/** Normal background browsing does not revoke the current approval view. */
export function useConversationApprovalView(
  source: Pick<AgentSource, "reportApprovalView"> | undefined,
  conversationId: string | undefined,
): string | undefined {
  const [viewId] = useState(() => crypto.randomUUID());
  const revision = useRef(0);
  const [ready, setReady] = useState<string>();
  useEffect(() => {
    let active = true;
    let generation = 0;
    const report = (id?: string) => {
      const current = ++generation;
      setReady(undefined);
      void source
        ?.reportApprovalView?.({
          viewId,
          revision: ++revision.current,
          ...(id === undefined ? {} : { conversationId: id }),
        })
        .then(() => {
          if (active && current === generation) setReady(id);
        })
        .catch((error: unknown) => {
          const code = error instanceof RpcClientError ? error.code : "INTERNAL";
          // Surfaces without a page (side panel) cannot hold a per-conversation approval view;
          // the one-time approval still works, so this is expected, not a warning.
          if (code === "PERMISSION_DENIED") return;
          console.info("[web-assist] approval view unavailable", code);
        });
    };
    const open = () => report(conversationId);
    const close = () => report();
    open();
    window.addEventListener("pagehide", close);
    window.addEventListener("pageshow", open);
    return () => {
      active = false;
      window.removeEventListener("pagehide", close);
      window.removeEventListener("pageshow", open);
      close();
    };
  }, [source, conversationId, viewId]);
  return conversationId !== undefined && ready === conversationId ? viewId : undefined;
}
