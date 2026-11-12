import type {
  BrowserObservation,
  CaptureConfig,
  CaptureOwner,
} from "../features/trajectory/observations";
import type { NetworkObservation } from "./network-observer";

interface StreamOwner {
  owner: CaptureOwner;
  startedAt: number;
  url: string;
  protocol: string;
  method?: string | undefined;
  observedMidstream?: boolean;
}
interface StreamActivity extends StreamOwner {
  networkId: string;
  firstAt: number;
  lastAt: number;
  incoming: number;
  outgoing: number;
  incomingChars: number;
  outgoingChars: number;
  timer?: ReturnType<typeof setTimeout>;
}

export class PageTrajectoryObserver {
  private owners: CaptureOwner[] = [];
  private generation = -1;
  private disposed = false;
  private rows: BrowserObservation[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private chain = Promise.resolve();
  private pending = new Map<
    string,
    {
      owner: CaptureOwner;
      startedAt: number;
      url: string;
      method?: string | undefined;
      protocol: string;
    }
  >();
  private streamOwners = new Map<string, StreamOwner>();
  private streams = new Map<string, StreamActivity>();
  private snapshotOwners = new Set<string>();
  private failed = false;
  deliveryFailed(): boolean {
    return this.failed;
  }
  private mutation: MutationObserver;
  private observing = false;
  private lastMouse = { at: 0, x: 0, y: 0 };
  constructor(
    private document: Document,
    private target: Window,
    private documentId: string,
    private send: (packet: {
      documentId: string;
      batchId: string;
      rows: BrowserObservation[];
    }) => Promise<unknown>,
  ) {
    this.mutation = new MutationObserver((records) => this.onDom(records));
  }
  // Observation runs only while at least one capture owner is active: every frame
  // builds its own observer, so an unconditional document-wide MutationObserver plus
  // mouse listeners would tax iframe-heavy pages even when recording is off.
  private startObserving() {
    if (this.observing || this.disposed) return;
    this.observing = true;
    this.mutation.observe(this.document, { subtree: true, childList: true, characterData: true });
    this.document.addEventListener("mousemove", this.onMove, { passive: true });
    this.document.addEventListener("click", this.onClick, true);
    this.target.addEventListener("pagehide", this.onHide);
    this.target.addEventListener("pageshow", this.onShow);
  }
  private stopObserving() {
    if (!this.observing) return;
    this.observing = false;
    this.mutation.disconnect();
    this.document.removeEventListener("mousemove", this.onMove);
    this.document.removeEventListener("click", this.onClick, true);
    this.target.removeEventListener("pagehide", this.onHide);
    this.target.removeEventListener("pageshow", this.onShow);
  }
  private own(mouse = false): CaptureOwner | undefined {
    if (this.disposed || !this.owners.length) return;
    const foreground = this.owners.filter((owner) => owner.foreground),
      tools = this.owners.filter((owner) => owner.callId);
    if (mouse) {
      const visible = foreground[0];
      return foreground.length === 1 && visible ? { ...visible } : undefined;
    }
    const pick =
      tools.length === 1
        ? tools
        : tools.length > 1
          ? []
          : this.owners.length === 1
            ? this.owners
            : [];
    const owner = pick[0];
    return owner ? { ...owner } : undefined;
  }
  private ignored(element: Element | undefined) {
    return (
      !element ||
      !!element.closest(
        "[data-web-assist-root],[data-web-assist-pointer-root],.wa-root,#webassist-root,#webassist-agent-operation-pointer,web-assist",
      )
    );
  }
  private label(element: Element): string {
    if (
      element.matches(
        "input,textarea,select,[contenteditable],[role=textbox],script,style,noscript",
      )
    )
      return "";
    const walker = this.document.createTreeWalker(
      element,
      NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
      {
        acceptNode: (node) => {
          if (
            node instanceof Element &&
            (this.ignored(node) ||
              node.matches(
                "input,textarea,select,[contenteditable],[role=textbox],script,style,noscript,[hidden]",
              ) ||
              this.target.getComputedStyle(node).display === "none" ||
              this.target.getComputedStyle(node).visibility === "hidden")
          )
            return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      },
    );
    let text = "",
      count = 0;
    while (text.length < 160 && count++ < 200) {
      const node = walker.nextNode();
      if (!node) break;
      if (node.nodeType === 3) text += `${(node.nodeValue ?? "").slice(0, 320)} `;
    }
    return text.replace(/\s+/gu, " ").trim().slice(0, 160);
  }
  private add(
    owner: CaptureOwner,
    category: BrowserObservation["category"],
    data: Record<string, unknown>,
    source: "page" | "agent" = "page",
    observedAt = Date.now(),
  ) {
    if (this.rows.length >= 100) {
      this.failed = true;
      return;
    }
    this.rows.push({ owner, category, data, source, observedAt });
    if (!this.timer)
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.flush(false);
      }, 300);
  }
  async configure(config: CaptureConfig) {
    if (config.generation < this.generation) return;
    const removed = this.owners.filter(
      (old) => !config.owners.some((owner) => owner.runId === old.runId),
    );
    if (removed.length) {
      for (const [id, request] of this.pending)
        if (removed.some((owner) => owner.runId === request.owner.runId)) {
          this.add(request.owner, "network", {
            protocol: request.protocol,
            networkId: id,
            url: request.url,
            phase: "pending",
            reason: "recording_ended",
            durationMs: Date.now() - request.startedAt,
          });
          this.pending.delete(id);
        }
    }
    await this.flush();
    for (const [id, connection] of this.streamOwners)
      if (removed.some((owner) => owner.runId === connection.owner.runId))
        this.streamOwners.delete(id);
    if (config.generation < this.generation || this.disposed) return;
    this.owners = config.owners;
    this.generation = config.generation;
    for (const owner of this.owners)
      if (!this.snapshotOwners.has(owner.runId)) {
        this.snapshotOwners.add(owner.runId);
        if (this.snapshotOwners.size > 1000)
          this.snapshotOwners.delete(this.snapshotOwners.values().next().value ?? "");
        const elements: Array<{ tag: string; label: string }> = [];
        let scanned = 0;
        for (const element of this.document.querySelectorAll(
          "a,button,summary,[role=button],h1,h2,h3",
        )) {
          if (++scanned > 500 || elements.length >= 60) break;
          if (!this.ignored(element) && element.getBoundingClientRect().width > 0)
            elements.push({ tag: element.tagName.toLowerCase(), label: this.label(element) });
        }
        this.add(owner, "dom", {
          kind: "snapshot",
          url: this.target.location.href,
          title: this.document.title.slice(0, 1000),
          viewport: { width: this.target.innerWidth, height: this.target.innerHeight },
          scroll: { x: this.target.scrollX, y: this.target.scrollY },
          elements,
        });
      }
    if (!this.owners.length) {
      this.pending.clear();
      this.streams.clear();
      this.streamOwners.clear();
    }
    if (this.owners.length) this.startObserving();
    else this.stopObserving();
  }
  network(entry: NetworkObservation) {
    if (
      !["fetch", "xhr", "ws", "sse"].includes(entry.type) ||
      !("phase" in entry) ||
      !("url" in entry)
    )
      return;
    const id = entry.networkId;
    if (entry.type === "fetch" || entry.type === "xhr") {
      if (entry.phase === "request") {
        const owner = this.own();
        if (!owner || !id) return;
        if (this.pending.size >= 1000) {
          this.failed = true;
          return;
        }
        this.pending.set(id, {
          owner,
          startedAt: entry.timestamp,
          url: entry.url,
          method: entry.method,
          protocol: entry.type,
        });
        this.add(
          owner,
          "network",
          {
            protocol: entry.type,
            networkId: id,
            url: entry.url,
            method: entry.method,
            phase: "request",
            ...(entry.requestBytes === undefined ? {} : { requestBytes: entry.requestBytes }),
          },
          "page",
          entry.timestamp,
        );
      } else if (id) {
        const request = this.pending.get(id);
        if (!request) return;
        this.pending.delete(id);
        if (!this.owners.some((owner) => owner.runId === request.owner.runId)) return;
        this.add(
          request.owner,
          "network",
          {
            protocol: entry.type,
            networkId: id,
            url: request.url,
            method: request.method,
            phase: entry.phase,
            status: entry.status,
            contentType: entry.contentType,
            durationMs: entry.durationMs ?? Math.max(0, entry.timestamp - request.startedAt),
            ...(entry.responseBytes === undefined ? {} : { responseBytes: entry.responseBytes }),
            ...(entry.error === undefined ? {} : { error: entry.error }),
          },
          "page",
          entry.timestamp,
        );
      }
      return;
    }
    if (!id) return;
    let connection = this.streamOwners.get(id);
    if (entry.phase === "open") {
      const owner = this.own();
      if (!owner) return;
      if (this.streamOwners.size >= 1000 && !connection) {
        this.failed = true;
        return;
      }
      connection = {
        owner,
        startedAt: entry.timestamp,
        url: entry.url,
        protocol: entry.type,
        method: entry.method ?? "GET",
      };
      this.streamOwners.set(id, connection);
    } else if (
      !connection ||
      !this.owners.some((owner) => owner.runId === connection?.owner.runId)
    ) {
      const owner = this.own();
      if (!owner) {
        this.streamOwners.delete(id);
        return;
      }
      if (this.streamOwners.size >= 1000 && !connection) {
        this.failed = true;
        return;
      }
      connection = {
        owner,
        startedAt: entry.timestamp,
        url: entry.url,
        protocol: entry.type,
        observedMidstream: true,
      };
      this.streamOwners.set(id, connection);
    }
    if (entry.phase === "message") {
      const key = `${connection.owner.runId}:${id}`;
      let row = this.streams.get(key);
      if (!row) {
        if (this.streams.size >= 128) {
          this.failed = true;
          return;
        }
        row = {
          ...connection,
          networkId: id,
          firstAt: entry.timestamp,
          lastAt: entry.timestamp,
          incoming: 0,
          outgoing: 0,
          incomingChars: 0,
          outgoingChars: 0,
        };
        this.streams.set(key, row);
        const current = row;
        current.timer = setTimeout(() => {
          if (this.streams.get(key) === current) this.flushStream(key, current);
          void this.flush(false);
        }, 1000);
      }
      row.lastAt = entry.timestamp;
      const incoming = entry.direction !== "out";
      if (incoming) {
        row.incoming++;
        row.incomingChars += entry.bodyChars ?? 0;
      } else {
        row.outgoing++;
        row.outgoingChars += entry.bodyChars ?? 0;
      }
    } else {
      this.add(
        connection.owner,
        "network",
        {
          protocol: connection.protocol,
          networkId: id,
          url: connection.url,
          phase: entry.phase,
          ...(connection.method === undefined ? {} : { method: connection.method }),
          ...(connection.observedMidstream ? { observedMidstream: true } : {}),
          durationMs: Math.max(0, entry.timestamp - connection.startedAt),
          ...(entry.error === undefined ? {} : { error: entry.error }),
        },
        "page",
        entry.timestamp,
      );
      if (entry.phase === "close" || entry.phase === "error") {
        for (const [key, row] of this.streams)
          if (row.networkId === id && row.owner.runId === connection.owner.runId)
            this.flushStream(key, row);
        if (entry.phase === "close") this.streamOwners.delete(id);
      }
    }
  }
  private flushStream(key: string, row: StreamActivity) {
    if (row.timer) clearTimeout(row.timer);
    this.streams.delete(key);
    this.add(
      row.owner,
      "network",
      {
        protocol: row.protocol,
        networkId: row.networkId,
        url: row.url,
        phase: "activity",
        ...(row.method === undefined ? {} : { method: row.method }),
        ...(row.observedMidstream ? { observedMidstream: true } : {}),
        incoming: row.incoming,
        outgoing: row.outgoing,
        incomingChars: row.incomingChars,
        outgoingChars: row.outgoingChars,
        firstAt: row.firstAt,
      },
      "page",
      row.lastAt,
    );
  }
  pointer(data: { kind: string; x: number; y: number }) {
    const owner = this.own();
    if (owner)
      this.add(
        owner,
        "mouse",
        { ...data, space: "viewport", scrollX: this.target.scrollX, scrollY: this.target.scrollY },
        "agent",
      );
  }
  private onDom(records: MutationRecord[]) {
    const owner = this.own();
    if (!owner) return;
    const changes: Record<string, unknown>[] = [];
    for (const row of records) {
      if (changes.length >= 5) break;
      const host = row.target instanceof Element ? row.target : row.target.parentElement;
      if (
        this.ignored(host ?? undefined) ||
        host?.closest("input,textarea,select,[contenteditable],[role=textbox]")
      )
        continue;
      if (row.type === "characterData") {
        if (host)
          changes.push({
            action: "text",
            tag: host.tagName.toLowerCase(),
            label: this.label(host),
          });
      } else {
        for (const node of row.addedNodes) {
          if (changes.length >= 5) break;
          if (node instanceof Element && !this.ignored(node))
            changes.push({
              action: "added",
              tag: node.tagName.toLowerCase(),
              label: this.label(node),
            });
        }
        for (const node of row.removedNodes) {
          if (changes.length >= 5) break;
          if (node instanceof Element && !this.ignored(node))
            changes.push({ action: "removed", tag: node.tagName.toLowerCase() });
        }
      }
    }
    if (changes.length) this.add(owner, "dom", { kind: "changes", changes });
  }
  private onMove = (event: MouseEvent) => {
    if (!event.isTrusted) return;
    const now = Date.now();
    if (
      now - this.lastMouse.at < 250 ||
      Math.abs(event.clientX - this.lastMouse.x) + Math.abs(event.clientY - this.lastMouse.y) < 6
    )
      return;
    const owner = this.own(true);
    if (!owner) return;
    this.lastMouse = { at: now, x: event.clientX, y: event.clientY };
    this.add(owner, "mouse", {
      kind: "move",
      x: event.clientX,
      y: event.clientY,
      space: "viewport",
      scrollX: this.target.scrollX,
      scrollY: this.target.scrollY,
    });
  };
  private onClick = (event: MouseEvent) => {
    if (!event.isTrusted) return;
    const element = event.target instanceof Element ? event.target : undefined;
    if (this.ignored(element)) return;
    const owner = this.own(true);
    if (!owner || !element) return;
    this.add(owner, "mouse", {
      kind: "click",
      x: event.clientX,
      y: event.clientY,
      space: "viewport",
      scrollX: this.target.scrollX,
      scrollY: this.target.scrollY,
    });
    this.add(owner, "dom", {
      kind: "click",
      tag: element.tagName.toLowerCase(),
      label: this.label(element),
    });
  };
  private onHide = (event: PageTransitionEvent) => {
    const owner = this.own();
    if (owner) this.add(owner, "dom", { kind: "pagehide", persisted: event.persisted });
    void this.flush();
  };
  private onShow = (event: PageTransitionEvent) => {
    const owner = this.own();
    if (owner) this.add(owner, "dom", { kind: "pageshow", persisted: event.persisted });
  };
  async flush(forceStreams = true) {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (forceStreams) for (const [key, row] of this.streams) this.flushStream(key, row);
    if (!this.rows.length) return this.chain;
    const rows = this.rows.splice(0);
    this.chain = this.chain
      .then(() => this.send({ documentId: this.documentId, batchId: crypto.randomUUID(), rows }))
      .then((result) => {
        if (
          !result ||
          typeof result !== "object" ||
          !("accepted" in result) ||
          result.accepted !== rows.length
        )
          this.failed = true;
      })
      .catch(() => {
        this.failed = true;
      });
    return this.chain;
  }
  dispose() {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    for (const row of this.streams.values()) if (row.timer) clearTimeout(row.timer);
    this.streams.clear();
    this.streamOwners.clear();
    this.pending.clear();
    this.snapshotOwners.clear();
    this.stopObserving();
    this.owners = [];
    this.rows = [];
    this.pending.clear();
    this.streams.clear();
  }
}
