import type { AgentSessionSnapshot } from "@web-assist/contracts";
import { useEffect, useRef, useState } from "react";
import type { ConversationDraftController } from "./draft-controller";
import type { EditorOwner, EditorSurface, HandoffConversation } from "./editor-handoff";
import {
  connectChromeEditorHandoff,
  type EditorClientCallbacks,
  type EditorHandoffClient,
} from "./editor-handoff-client";

export interface PreparedEditor {
  revision: number;
  restore(): void;
}

export function useEditorHandoff(options: {
  surface: EditorSurface;
  run: AgentSessionSnapshot["run"] | undefined;
  editing: boolean;
  drafts: ConversationDraftController;
  prepareIncoming(
    conversation: HandoffConversation,
    revision: number,
    signal: AbortSignal,
  ): Promise<PreparedEditor>;
  transferredAway(): void;
  /** The other surface let go of the conversation; this one may take the editor. */
  onReleased?(): void;
  onError(message: string): void;
  connect?: (callbacks: EditorClientCallbacks) => EditorHandoffClient;
  enabled?: boolean;
}) {
  const available =
    options.enabled !== false &&
    (!!options.connect ||
      (typeof chrome !== "undefined" && typeof chrome.runtime?.connect === "function"));
  const latest = useRef(options);
  latest.current = options;
  const client = useRef<EditorHandoffClient | undefined>(undefined);
  const location = useRef<{ windowId: number; tabId?: number } | undefined>(undefined);
  // `connected` is state, not a ref: the read-only/pending projections below are what hide the
  // composer, so a dropped port must re-render or the UI keeps showing a locked surface that has
  // no way out (WA-057).
  const [connected, setConnected] = useState(false);
  // Waiting a moment before offering the recovery banner avoids flashing it during the normal
  // start-up handshake, while still guaranteeing an exit once the port is really gone.
  const [recoveryAvailable, setRecoveryAvailable] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [busy, setBusy] = useState(false);
  const [needsRecovery, setNeedsRecovery] = useState(false);
  const retrying = useRef(false);
  const connectedRef = useRef(false);
  const [state, setState] = useState<{
    conversationId: EditorOwner["conversationId"];
    owner?: EditorOwner;
  }>();
  // R7/P3: peer presence drives the owner's "sync viewer" chip; a released owner drops the
  // lock immediately instead of waiting for the next selection round-trip.
  const [peers, setPeers] = useState<EditorSurface[]>([]);
  const pending = useRef(
    new Map<string, { conversation: HandoffConversation; restore?: () => void }>(),
  );
  const incomingId = useRef<string | undefined>(undefined);
  const ourOwner = (owner: EditorOwner) =>
    owner.surface === latest.current.surface &&
    owner.windowId === location.current?.windowId &&
    (owner.surface === "sidepanel" || owner.tabId === location.current?.tabId);
  const acceptOwner = useRef<(owner: EditorOwner) => void>(() => undefined);
  acceptOwner.current = (owner) => {
    if (latest.current.run?.conversationId === owner.conversationId)
      setState({ conversationId: owner.conversationId, owner });
    const prepared = pending.current.get(owner.transferId);
    if (!prepared || prepared.conversation.conversationId !== owner.conversationId) return;
    pending.current.delete(owner.transferId);
    if (pending.current.size === 0) setNeedsRecovery(false);
    if (incomingId.current === owner.transferId) incomingId.current = undefined;
    setBusy(pending.current.size > 0);
    if (!ourOwner(owner) && latest.current.run?.conversationId === owner.conversationId)
      latest.current.transferredAway();
  };
  const reconcile = useRef(async (_id: string) => undefined);
  reconcile.current = async (id) => {
    const prepared = pending.current.get(id);
    if (!prepared || !connectedRef.current || !client.current) return;
    try {
      const owner = await client.current.select(prepared.conversation.runId, false);
      if (owner?.transferId === id) {
        acceptOwner.current(owner);
        return;
      }
      if (incomingId.current === id) {
        prepared.restore?.();
        incomingId.current = undefined;
      }
      pending.current.delete(id);
      if (pending.current.size === 0) setNeedsRecovery(false);
      setBusy(pending.current.size > 0);
      if (owner && latest.current.run?.conversationId === owner.conversationId)
        setState({ conversationId: owner.conversationId, owner });
      else if (latest.current.run?.conversationId === prepared.conversation.conversationId)
        setState({ conversationId: prepared.conversation.conversationId });
      else setState(undefined);
      setEpoch((n) => n + 1);
    } catch {
      setNeedsRecovery(true);
      latest.current.onError("交接状态尚未确认，草稿仍保留。请稍后重试或刷新界面。");
    }
  };

  useEffect(() => {
    if (!available) return;
    const callbacks: EditorClientCallbacks = {
      connected(value) {
        location.current = value;
        connectedRef.current = true;
        setConnected(true);
        setRecoveryAvailable(false);
        setEpoch((n) => n + 1);
        for (const id of pending.current.keys()) void reconcile.current(id);
      },
      disconnected() {
        connectedRef.current = false;
        setConnected(false);
        setState(undefined);
        setPeers([]);
        setEpoch((n) => n + 1);
      },
      reconnecting() {
        setRecoveryAvailable(true);
      },
      ownerChanged(owner) {
        acceptOwner.current(owner);
      },
      presence(conversationId, surfaces) {
        if (latest.current.run?.conversationId !== conversationId) return;
        setPeers((current) =>
          current.length === surfaces.length &&
          current.every((surface, index) => surface === surfaces[index])
            ? current
            : surfaces,
        );
      },
      released(conversationId) {
        // Read through `latest` so the port is not torn down and rebuilt on every run change.
        const conversation = latest.current.run?.conversationId;
        if (conversation !== conversationId) return;
        setState({ conversationId: conversation });
        // The other surface quit ownership, so this one can type right away.
        latest.current.onReleased?.();
        setEpoch((n) => n + 1);
      },
      async prepare(id, phase, conversation, revision, signal) {
        pending.current.set(id, { conversation });
        if (
          phase === "incoming" ||
          latest.current.run?.conversationId === conversation.conversationId
        )
          setBusy(true);
        if (phase === "outgoing") {
          const view = await latest.current.drafts.flush(conversation.conversationId);
          signal.throwIfAborted();
          return view.draft.revision;
        }
        incomingId.current = id;
        const prepared = await latest.current.prepareIncoming(conversation, revision ?? 0, signal);
        signal.throwIfAborted();
        pending.current.set(id, { conversation, restore: prepared.restore });
        return prepared.revision;
      },
      cancel(id) {
        return reconcile.current(id);
      },
    };
    const connection =
      options.connect?.(callbacks) ?? connectChromeEditorHandoff(options.surface, callbacks);
    client.current = connection;
    return () => {
      client.current = undefined;
      connectedRef.current = false;
      setConnected(false);
      setPeers([]);
      connection.close();
    };
  }, [available, options.connect, options.surface]);

  const selectedRunId = options.run?.id;
  const selectedConversationId = options.run?.conversationId;
  // R7/P3: the surface that stops showing the conversation drops its editor lock, so the other
  // surface types again (page panel closed, another view opened, tab changed).
  const shownConversation = useRef<string | undefined>(undefined);
  useEffect(() => {
    const next = options.editing ? selectedConversationId : undefined;
    const previous = shownConversation.current;
    if (previous !== undefined && previous !== next) client.current?.release?.(previous);
    shownConversation.current = next;
  }, [options.editing, selectedConversationId]);
  useEffect(() => {
    void epoch; // Reconcile the current selection after a port reconnect.
    const connection = client.current;
    if (!connection || !connectedRef.current) return;
    if (!selectedRunId || !selectedConversationId) {
      connection.clear();
      setState(undefined);
      return;
    }
    let active = true;
    void connection
      .select(selectedRunId, options.editing && pending.current.size === 0)
      .then((owner) => {
        if (active && latest.current.run?.id === selectedRunId)
          setState({ conversationId: selectedConversationId, ...(owner ? { owner } : {}) });
      })
      .catch((error: unknown) => {
        if (active)
          latest.current.onError(error instanceof Error ? error.message : "无法确认会话归属");
      });
    return () => {
      active = false;
    };
  }, [epoch, options.editing, selectedConversationId, selectedRunId]);

  const readOnly =
    available &&
    !!options.run &&
    (!connected ||
      state?.conversationId !== options.run.conversationId ||
      (!!state?.owner && !ourOwner(state.owner)));
  // A dropped port leaves both `readOnly` and `pending` true, which used to hide the composer
  // and the "continue elsewhere" button at the same time. The surface is therefore recoverable
  // as soon as the port goes away, and `ChatShell` keeps an exit available.
  return {
    available,
    connected,
    /** The port is down long enough that the user needs an explicit way out. */
    connectionLost: available && !!options.run && !connected && recoveryAvailable,
    reconnect() {
      client.current?.reconnect();
      setEpoch((n) => n + 1);
    },
    busy,
    needsRecovery,
    async retryConfirmation() {
      if (retrying.current) return;
      retrying.current = true;
      setNeedsRecovery(false);
      try {
        await Promise.all([...pending.current.keys()].map((id) => reconcile.current(id)));
      } finally {
        retrying.current = false;
      }
    },
    readOnly,
    /** The other surface currently shows this conversation (R7/P3 chip / notification dedupe). */
    peerVisible: peers.includes(options.surface === "page" ? "sidepanel" : "page"),
    peerSurfaces: peers,
    pending:
      available &&
      !!options.run &&
      (!connected || state?.conversationId !== options.run.conversationId),
    async transfer(runId: AgentSessionSnapshot["run"]["id"], target: EditorSurface) {
      const connection = client.current;
      if (!connection) throw new Error("界面尚未连接，请稍后重试");
      setBusy(true);
      try {
        const owner = await connection.transfer(runId, target);
        if (!owner) throw new Error("没有收到交接确认");
        acceptOwner.current(owner);
        return owner;
      } catch (error) {
        if (connectedRef.current) {
          const owner = await connection.select(runId, false).catch(() => undefined);
          if (owner) acceptOwner.current(owner);
        }
        throw error;
      } finally {
        setBusy(pending.current.size > 0);
      }
    },
  };
}
