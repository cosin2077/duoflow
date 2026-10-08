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
          console.warn(
            "[web-assist] approval view unavailable",
            error instanceof RpcClientError ? error.code : "INTERNAL",
          );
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
