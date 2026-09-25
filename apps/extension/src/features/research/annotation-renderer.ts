import type {
  AnnotationColor,
  AnnotationRecord,
  PageAnnotationRecord,
  ResearchAnchorRecord,
} from "@web-assist/contracts";
import { appendSafeMarkdown } from "./safe-markdown";
import { resolveTextQuote } from "./text-quote";

interface HighlightRegistry {
  set(name: string, highlight: unknown): void;
  delete(name: string): boolean;
}

type HighlightFactory = (...ranges: Range[]) => unknown;

const colors: AnnotationColor[] = ["yellow", "pink", "red", "blue", "green"];

export interface BrowserAnnotationRenderer {
  render(annotations: readonly AnnotationRecord[], root: Node): AnnotationRecord[];
  clear(): void;
}

export class ResearchAnchorRenderer {
  private marks: HTMLElement[] = [];

  private removeExistingRecordMark(root: Node, id: string): void {
    const scope = root instanceof Document || root instanceof HTMLElement ? root : root.parentNode;
    const existing = [
      ...(scope?.querySelectorAll<HTMLElement>("mark[data-web-assist-research]") ?? []),
    ].find((mark) => mark.dataset.webAssistResearch === id);
    if (!existing) return;
    existing.replaceWith(...existing.childNodes);
    existing.parentNode?.normalize();
  }

  render(records: readonly ResearchAnchorRecord[], root: Node): ResearchAnchorRecord[] {
    this.clear();
    const unresolved: ResearchAnchorRecord[] = [];
    const resolved: Array<{ record: ResearchAnchorRecord; range: Range }> = [];
    for (const record of records) {
      const range = resolveTextQuote(record.anchor, root);
      if (range) resolved.push({ record, range });
      else unresolved.push(record);
    }
    resolved.sort((left, right) =>
      right.range.compareBoundaryPoints(Range.START_TO_START, left.range),
    );
    for (const { record, range } of resolved) {
      try {
        this.removeExistingRecordMark(root, record.id);
        const mark = document.createElement("mark");
        const pending =
          (record.kind === "translation" || record.kind === "explanation") &&
          (record.model === "pending" || record.content?.startsWith("正在"));
        mark.className = `wa-research-text is-${record.kind}${pending ? " is-pending" : ""}`;
        mark.dataset.webAssistResearch = record.id;
        mark.title =
          record.kind === "translation"
            ? "翻译（点击查看）"
            : record.kind === "explanation"
              ? "解释（点击查看）"
              : "Inline 对话（点击继续）";
        mark.append(range.extractContents());
        range.insertNode(mark);
        this.marks.push(mark);
      } catch {
        unresolved.push(record);
      }
    }
    return unresolved;
  }

  clear(): void {
    for (const mark of this.marks.splice(0)) {
      const parent = mark.parentNode;
      if (!parent) continue;
      mark.replaceWith(...mark.childNodes);
      parent.normalize();
    }
  }
}

export class AnnotationRenderer {
  constructor(
    private readonly registry: HighlightRegistry,
    private readonly createHighlight: HighlightFactory,
  ) {}

  render(annotations: readonly AnnotationRecord[], root: Node): AnnotationRecord[] {
    const byColor = new Map<AnnotationColor, Range[]>();
    const unresolved: AnnotationRecord[] = [];
    for (const annotation of annotations) {
      const range = resolveTextQuote(annotation.anchor, root);
      if (!range) {
        unresolved.push(annotation);
        continue;
      }
      const ranges = byColor.get(annotation.color) ?? [];
      ranges.push(range);
      byColor.set(annotation.color, ranges);
    }
    for (const color of colors) {
      const name = `web-assist-${color}`;
      const ranges = byColor.get(color);
      if (ranges?.length) this.registry.set(name, this.createHighlight(...ranges));
      else this.registry.delete(name);
    }
    return unresolved;
  }

  clear(): void {
    for (const color of colors) this.registry.delete(`web-assist-${color}`);
  }
}

export class MarkAnnotationRenderer implements BrowserAnnotationRenderer {
  private marks: HTMLElement[] = [];

  render(annotations: readonly AnnotationRecord[], root: Node): AnnotationRecord[] {
    this.clear();
    const resolved: Array<{ annotation: AnnotationRecord; range: Range }> = [];
    const unresolved: AnnotationRecord[] = [];
    for (const annotation of annotations) {
      const range = resolveTextQuote(annotation.anchor, root);
      if (range) resolved.push({ annotation, range });
      else unresolved.push(annotation);
    }
    resolved.sort((left, right) =>
      right.range.compareBoundaryPoints(Range.START_TO_START, left.range),
    );
    for (const { annotation, range } of resolved) {
      try {
        const mark = document.createElement("mark");
        mark.dataset.webAssistHighlight = annotation.color;
        mark.append(range.extractContents());
        range.insertNode(mark);
        this.marks.push(mark);
      } catch {
        unresolved.push(annotation);
      }
    }
    return unresolved;
  }

  clear(): void {
    for (const mark of this.marks.splice(0)) {
      const parent = mark.parentNode;
      if (!parent) continue;
      mark.replaceWith(...mark.childNodes);
      parent.normalize();
    }
  }
}

export function createBrowserAnnotationRenderer(
  engine: "mark" | "highlight" = "highlight",
): BrowserAnnotationRenderer {
  if (
    engine === "highlight" &&
    typeof CSS !== "undefined" &&
    "highlights" in CSS &&
    "Highlight" in globalThis
  ) {
    return new AnnotationRenderer(CSS.highlights, (...ranges) => new Highlight(...ranges));
  }
  return new MarkAnnotationRenderer();
}

export interface PageAnnotationRenderResult {
  id: PageAnnotationRecord["id"];
  status: "rendered" | "unresolved" | "unsupported";
  reason?: string;
}

export type PageAnnotationRetryHandler = (
  record: PageAnnotationRecord,
) => Promise<PageAnnotationRecord>;
export type PageAnnotationMutationHandler = (
  records: readonly PageAnnotationRecord[],
  action: "note" | "color" | "delete",
  note?: string,
) => Promise<PageAnnotationRecord[]>;
export type PageAnnotationRefreshHandler = (
  record: PageAnnotationRecord,
) => Promise<PageAnnotationRecord>;

export interface PageAnnotationCardActions {
  retry?: PageAnnotationRetryHandler;
  mutate?: PageAnnotationMutationHandler;
  refresh?: PageAnnotationRefreshHandler;
}

const isReadingAid = (record: PageAnnotationRecord) =>
  record.purpose === "translation" || record.purpose === "explanation";

class PageAnnotationCard {
  private host: HTMLDivElement | undefined;
  private panel: HTMLElement | undefined;
  private anchor: HTMLElement | undefined;
  private records: PageAnnotationRecord[] = [];
  private readonly statuses = new Map<string, string>();
  private readonly busy = new Set<string>();
  private editing: { recordId: string; value: string } | undefined;
  private deleteConfirmationId: string | undefined;
  private pinned = false;
  private retryBatchActive = false;
  private visible = false;
  private hideTimer: number | undefined;
  private layoutFrame = 0;
  private readonly disposers: Array<() => void> = [];

  constructor(
    private readonly document: Document,
    private readonly retry?: PageAnnotationRetryHandler,
    private readonly mutate?: PageAnnotationMutationHandler,
    private readonly refresh?: PageAnnotationRefreshHandler,
    private readonly requireTrustedActions = true,
  ) {}

  get isPinned(): boolean {
    return this.pinned;
  }

  get currentAnchor(): HTMLElement | undefined {
    return this.anchor;
  }

  show(records: readonly PageAnnotationRecord[], anchor: HTMLElement, pin: boolean): void {
    if (this.hideTimer !== undefined) this.document.defaultView?.clearTimeout(this.hideTimer);
    this.hideTimer = undefined;
    const sameGroup =
      this.records.length === records.length &&
      this.records.every((record, index) => record.id === records[index]?.id);
    if (!sameGroup) {
      this.statuses.clear();
      this.editing = undefined;
      this.deleteConfirmationId = undefined;
    }
    this.records = [...records];
    this.anchor = anchor;
    if (pin) this.pinned = true;
    this.visible = true;
    this.ensureHost();
    this.render();
    if (this.host) {
      this.host.hidden = false;
      this.host.style.display = "block";
    }
    this.position();
  }

  hide(): void {
    if (this.host) {
      this.host.hidden = true;
      this.host.style.display = "none";
    }
    this.pinned = false;
    this.visible = false;
  }

  scheduleHide(): void {
    if (this.pinned || this.hideTimer !== undefined) return;
    this.hideTimer = this.document.defaultView?.setTimeout(() => {
      this.hideTimer = undefined;
      this.hide();
    }, 180);
  }

  cancelHide(): void {
    if (this.hideTimer !== undefined) this.document.defaultView?.clearTimeout(this.hideTimer);
    this.hideTimer = undefined;
  }

  clear(): void {
    this.cancelHide();
    if (this.layoutFrame) this.document.defaultView?.cancelAnimationFrame(this.layoutFrame);
    this.layoutFrame = 0;
    for (const dispose of this.disposers.splice(0)) dispose();
    this.host?.remove();
    this.host = undefined;
    this.panel = undefined;
    this.anchor = undefined;
    this.records = [];
    this.statuses.clear();
    this.busy.clear();
    this.editing = undefined;
    this.deleteConfirmationId = undefined;
    this.retryBatchActive = false;
    this.pinned = false;
    this.visible = false;
  }

  private ensureHost(): void {
    if (this.host?.isConnected) return;
    const host = this.document.createElement("div");
    host.dataset.webAssistAnnotationCard = "true";
    host.dataset.webAssistRoot = "true";
    host.style.cssText =
      "position:fixed;z-index:2147483646;inset:0 auto auto 0;pointer-events:none;max-width:calc(100vw - 16px)";
    const shadow = host.attachShadow({ mode: "open" });
    const style = this.document.createElement("style");
    style.textContent = `
      :host{all:initial;color-scheme:light;font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
      *{box-sizing:border-box}
      .panel{pointer-events:auto;width:min(360px,calc(100vw - 16px));max-height:min(440px,calc(100vh - 16px));overflow:auto;border:1px solid #d7dce5;border-radius:12px;background:#fff;color:#1f2937;box-shadow:0 12px 36px rgba(15,23,42,.24)}
      header{position:sticky;top:0;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;background:#fff;border-bottom:1px solid #e5e7eb;font-weight:650}
      .close{border:0;background:transparent;color:#64748b;padding:2px 6px;font:inherit;cursor:pointer;border-radius:6px}
      .close:hover{background:#f1f5f9;color:#0f172a}
      section{padding:10px 12px;border-bottom:1px solid #edf0f4}
      section:last-of-type{border-bottom:0}
      strong{display:block;margin-bottom:5px;font-size:13px}
      h4{margin:8px 0 3px;color:#64748b;font-size:11px;font-weight:650}
      p{margin:4px 0;white-space:pre-wrap;overflow-wrap:anywhere}
      h1,h2,h3,h4,h5,h6{margin:8px 0 4px;font-size:13px;line-height:1.35}
      pre{margin:6px 0;padding:8px;overflow:auto;border-radius:6px;background:#f1f5f9;white-space:pre-wrap}
      code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.92em}
      blockquote{margin:6px 0;padding-left:8px;border-left:2px solid #cbd5e1;color:#64748b}
      ul{margin:4px 0;padding-left:19px}
      a{color:#2563eb;text-decoration:underline;overflow-wrap:anywhere}
      button.action{margin-top:7px;border:1px solid #cbd5e1;border-radius:7px;background:#f8fafc;color:#1f2937;padding:4px 8px;font:inherit;cursor:pointer}
      button.action:hover{background:#eff6ff;border-color:#93c5fd}
      button.action:disabled{cursor:wait;opacity:.65}
      .status{margin-top:4px;color:#64748b;font-size:12px}
      .status[data-error="true"]{color:#b42318}
      footer{padding:8px 12px;background:#f8fafc;border-top:1px solid #e5e7eb}
    `;
    const panel = this.document.createElement("div");
    panel.className = "panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "网页标注详情");
    panel.tabIndex = -1;
    shadow.append(style, panel);
    const pointerEnter = () => this.cancelHide();
    const pointerLeave = () => this.scheduleHide();
    panel.addEventListener("pointerenter", pointerEnter);
    panel.addEventListener("pointerleave", pointerLeave);
    this.disposers.push(() => panel.removeEventListener("pointerenter", pointerEnter));
    this.disposers.push(() => panel.removeEventListener("pointerleave", pointerLeave));
    const view = this.document.defaultView;
    const schedulePosition = () => {
      if (this.layoutFrame) return;
      const requestFrame =
        view?.requestAnimationFrame?.bind(view) ??
        ((callback: FrameRequestCallback) => view?.setTimeout(() => callback(Date.now()), 16) ?? 0);
      this.layoutFrame = requestFrame(() => {
        this.layoutFrame = 0;
        this.position();
      });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && this.pinned) this.hide();
    };
    this.document.addEventListener("scroll", schedulePosition, true);
    view?.addEventListener("resize", schedulePosition);
    view?.visualViewport?.addEventListener("scroll", schedulePosition);
    view?.visualViewport?.addEventListener("resize", schedulePosition);
    this.document.addEventListener("keydown", onKeyDown);
    this.disposers.push(() => this.document.removeEventListener("scroll", schedulePosition, true));
    this.disposers.push(() => view?.removeEventListener("resize", schedulePosition));
    this.disposers.push(() =>
      view?.visualViewport?.removeEventListener("scroll", schedulePosition),
    );
    this.disposers.push(() =>
      view?.visualViewport?.removeEventListener("resize", schedulePosition),
    );
    this.disposers.push(() => this.document.removeEventListener("keydown", onKeyDown));
    (this.document.body ?? this.document.documentElement).append(host);
    this.host = host;
    this.panel = panel;
  }

  private render(): void {
    if (!this.panel) return;
    const header = this.document.createElement("header");
    const title = this.document.createElement("span");
    title.textContent =
      this.records.length > 1 ? `标注详情（${this.records.length} 项）` : "标注详情";
    const close = this.document.createElement("button");
    close.className = "close";
    close.type = "button";
    close.setAttribute("aria-label", "关闭标注详情");
    close.textContent = "关闭";
    close.addEventListener("click", () => this.hide());
    header.append(title, close);
    this.panel.replaceChildren(header);

    const renderedMutationGroups = new Set<string>();
    for (const record of this.records) {
      const section = this.document.createElement("section");
      section.dataset.annotationId = record.id;
      if (record.content?.title) {
        const heading = this.document.createElement("strong");
        heading.textContent = record.content.title;
        section.append(heading);
      }
      for (const item of record.content?.sections ?? []) {
        if (item.title) {
          const subheading = this.document.createElement("h4");
          subheading.textContent = item.title;
          section.append(subheading);
        }
        appendSafeMarkdown(section, item.markdown);
      }
      if (record.content?.sources?.length) {
        const heading = this.document.createElement("h4");
        heading.textContent = "来源";
        const list = this.document.createElement("ul");
        for (const source of record.content.sources) {
          const url = safeSourceUrl(source.url);
          if (!url) continue;
          const item = this.document.createElement("li");
          const link = this.document.createElement("a");
          link.href = url;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.textContent = source.title || source.url;
          item.append(link);
          list.append(item);
        }
        if (list.childNodes.length) section.append(heading, list);
      }
      if (!record.content?.sections?.length && record.target.kind === "text") {
        const quote = this.document.createElement("blockquote");
        quote.textContent = record.target.anchor.exact;
        section.append(quote);
      }
      if (this.retry && isReadingAid(record)) {
        const button = this.document.createElement("button");
        button.className = "action";
        button.type = "button";
        button.dataset.retryAnnotation = record.id;
        button.textContent = record.purpose === "explanation" ? "重新解释" : "重新翻译";
        button.disabled = this.retryBatchActive || this.busy.has(record.id);
        button.addEventListener("click", (event) => {
          if (this.requireTrustedActions && !event.isTrusted) return;
          void this.retryRecords([record]);
        });
        section.append(button);
      }
      const mutationGroupKey = record.groupId ? `group:${record.groupId}` : `id:${record.id}`;
      if (!renderedMutationGroups.has(mutationGroupKey)) {
        renderedMutationGroups.add(mutationGroupKey);
        this.appendMutationActions(section, record);
      }
      const statusText = this.statuses.get(record.id);
      if (statusText) {
        const status = this.document.createElement("div");
        status.className = "status";
        status.dataset.annotationStatus = record.id;
        status.dataset.error = statusText.startsWith("失败：") ? "true" : "false";
        status.setAttribute("role", "status");
        status.textContent = statusText;
        section.append(status);
      }
      this.panel.append(section);
    }

    const retryable = this.records.filter((record) => isReadingAid(record));
    const firstGroupId = this.records[0]?.groupId;
    if (this.retry && firstGroupId && retryable.length > 1) {
      const footer = this.document.createElement("footer");
      const button = this.document.createElement("button");
      button.className = "action";
      button.type = "button";
      button.textContent = retryable.every((record) => record.purpose === "translation")
        ? "重试同组翻译"
        : retryable.every((record) => record.purpose === "explanation")
          ? "重试同组解释"
          : "重试同组阅读辅助";
      button.disabled = this.retryBatchActive;
      button.addEventListener("click", (event) => {
        if (this.requireTrustedActions && !event.isTrusted) return;
        void this.retryRecords(retryable);
      });
      footer.append(button);
      this.panel.append(footer);
    }
  }

  private appendMutationActions(section: HTMLElement, record: PageAnnotationRecord): void {
    if (!this.mutate) return;
    const group = record.groupId
      ? this.records.filter((candidate) => candidate.groupId === record.groupId)
      : [record];
    const actions = this.document.createElement("div");
    actions.className = "actions";
    const actionButton = (
      label: string,
      action: "note" | "color" | "delete",
      affected = [record],
    ) => {
      const button = this.document.createElement("button");
      button.className = "action";
      button.type = "button";
      button.textContent = label;
      button.disabled = this.busy.has(record.id);
      if (action === "delete" && this.deleteConfirmationId === record.id) {
        button.dataset.confirmAnnotationDelete = record.id;
      }
      button.addEventListener("click", (event) => {
        if (this.requireTrustedActions && !event.isTrusted) return;
        if (action === "note") {
          this.editing = {
            recordId: record.id,
            value:
              record.content?.sections?.find((item) => /^(注释|note)$/i.test(item.title ?? ""))
                ?.markdown ?? "",
          };
          this.render();
        } else if (action === "delete") {
          if (this.deleteConfirmationId === record.id) void this.mutateRecords(affected, action);
          else {
            this.deleteConfirmationId = record.id;
            this.render();
          }
        } else {
          void this.mutateRecords(affected, action);
        }
      });
      actions.append(button);
    };

    if (isReadingAid(record)) {
      actionButton(this.deleteConfirmationId === record.id ? "确认删除" : "删除", "delete", group);
    } else if (record.presentation.style === "note" || record.purpose === "note") {
      actionButton("编辑", "note");
      actionButton("换色", "color");
      actionButton(this.deleteConfirmationId === record.id ? "确认删除" : "删除", "delete");
    } else if (record.presentation.style === "highlight") {
      actionButton("换色", "color", group);
      actionButton("添加注释", "note", group);
      actionButton(this.deleteConfirmationId === record.id ? "确认删除" : "删除", "delete", group);
    } else {
      actionButton(this.deleteConfirmationId === record.id ? "确认删除" : "删除", "delete");
    }
    if (this.deleteConfirmationId === record.id) {
      actions.setAttribute("aria-label", "确认删除这条标注");
      const cancel = this.document.createElement("button");
      cancel.className = "action";
      cancel.type = "button";
      cancel.textContent = "取消";
      cancel.dataset.cancelAnnotationDelete = record.id;
      cancel.addEventListener("click", (event) => {
        if (this.requireTrustedActions && !event.isTrusted) return;
        this.deleteConfirmationId = undefined;
        this.render();
      });
      actions.append(cancel);
    }
    section.append(actions);

    if (this.editing?.recordId !== record.id) return;
    const form = this.document.createElement("form");
    form.className = "edit-form";
    const textarea = this.document.createElement("textarea");
    textarea.value = this.editing.value;
    textarea.maxLength = 16_384;
    textarea.rows = 3;
    textarea.setAttribute("aria-label", "标注注释");
    const save = this.document.createElement("button");
    save.className = "action";
    save.type = "submit";
    save.textContent = "保存注释";
    const cancel = this.document.createElement("button");
    cancel.className = "action";
    cancel.type = "button";
    cancel.textContent = "取消";
    cancel.addEventListener("click", () => {
      this.editing = undefined;
      this.render();
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (this.requireTrustedActions && !event.isTrusted) return;
      const note = textarea.value.trim();
      if (!note) {
        textarea.setCustomValidity("注释内容不能为空");
        textarea.reportValidity();
        return;
      }
      this.editing = undefined;
      void this.mutateRecords(group, "note", note);
    });
    form.append(textarea, save, cancel);
    section.append(form);
  }

  private async refreshAfterConflict(
    records: readonly PageAnnotationRecord[],
    error: unknown,
  ): Promise<boolean> {
    const value = error as { code?: unknown; message?: unknown; detail?: unknown } | null;
    const description = [value?.code, value?.message, value?.detail, error]
      .map((part) => String(part ?? ""))
      .join(" ");
    if (!this.refresh || !/REVISION_CONFLICT|标注已变化|revision conflict/i.test(description)) {
      return false;
    }
    if (records.length === 0) return false;
    const refreshed = await Promise.allSettled(records.map((record) => this.refresh?.(record)));
    let didRefresh = false;
    for (const result of refreshed) {
      if (result.status !== "fulfilled" || !result.value) continue;
      const index = this.records.findIndex(({ id }) => id === result.value?.id);
      if (index < 0 || !result.value) continue;
      this.records[index] = result.value;
      didRefresh = true;
    }
    return didRefresh;
  }

  private async mutateRecords(
    records: readonly PageAnnotationRecord[],
    action: "note" | "color" | "delete",
    note?: string,
  ): Promise<void> {
    if (!this.mutate || records.length === 0) return;
    const primary = records[0];
    if (!primary) return;
    this.busy.add(primary.id);
    this.render();
    try {
      const updated = await this.mutate(records, action, note);
      const updatedById = new Map(updated.map((record) => [record.id, record]));
      this.records = this.records
        .map((record) => updatedById.get(record.id) ?? record)
        .filter((record) => action !== "delete" || !records.some(({ id }) => record.id === id));
      this.statuses.set(primary.id, action === "delete" ? "已删除" : "已更新");
      this.deleteConfirmationId = undefined;
    } catch (error) {
      this.statuses.set(
        primary.id,
        (await this.refreshAfterConflict(records, error))
          ? "记录已更新，请重新操作"
          : `失败：${error instanceof Error ? error.message : String(error || "标注更新失败")}`,
      );
    } finally {
      this.busy.delete(primary.id);
      this.render();
    }
  }

  private async retryRecords(records: readonly PageAnnotationRecord[]): Promise<void> {
    if (!this.retry || this.retryBatchActive) return;
    this.retryBatchActive = true;
    this.render();
    for (const original of records) {
      const current = this.records.find((record) => record.id === original.id) ?? original;
      this.busy.add(current.id);
      this.statuses.set(current.id, "处理中…");
      this.render();
      try {
        const updated = await this.retry(current);
        if (
          updated.id !== current.id ||
          updated.pageKey !== current.pageKey ||
          updated.revision <= current.revision
        ) {
          throw new Error("重试返回了过期或不匹配的标注记录");
        }
        const index = this.records.findIndex((record) => record.id === updated.id);
        if (index >= 0) this.records[index] = updated;
        this.statuses.set(updated.id, "已更新");
      } catch (error) {
        this.statuses.set(
          current.id,
          (await this.refreshAfterConflict([current], error))
            ? "记录已更新，请重新操作"
            : `失败：${error instanceof Error ? error.message : String(error || "重试失败")}`,
        );
      } finally {
        this.busy.delete(current.id);
        this.render();
      }
    }
    this.retryBatchActive = false;
    this.render();
  }

  private position(): void {
    if (!this.visible || !this.host || !this.anchor?.isConnected) return;
    const rect = this.anchor.getBoundingClientRect();
    const view = this.document.defaultView;
    const width = view?.innerWidth ?? 1024;
    const height = view?.innerHeight ?? 768;
    if (rect.bottom < 0 || rect.top > height || rect.right < 0 || rect.left > width) {
      this.host.hidden = true;
      this.host.style.display = "none";
      return;
    }
    this.host.hidden = false;
    this.host.style.display = "block";
    const cardWidth = Math.min(360, width - 16);
    const cardHeight = this.panel?.getBoundingClientRect().height || 0;
    let left = rect.left;
    if (left + cardWidth > width - 8) left = rect.right - cardWidth;
    left = Math.min(Math.max(8, left), Math.max(8, width - cardWidth - 8));
    let top = rect.bottom + 8;
    if (top + cardHeight > height - 8) top = rect.top - cardHeight - 8;
    top = Math.min(Math.max(8, top), Math.max(8, height - cardHeight - 8));
    this.host.style.left = `${left}px`;
    this.host.style.top = `${top}px`;
  }
}

function safeSourceUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function v3Range(record: PageAnnotationRecord, root: Node): Range | undefined {
  if (record.target.kind !== "text") return undefined;
  const { anchor } = record.target;
  return resolveTextQuote(
    {
      exact: anchor.exact,
      prefix: anchor.prefix ?? "",
      suffix: anchor.suffix ?? "",
      start: anchor.startHint ?? 0,
      end: anchor.endHint ?? (anchor.startHint ?? 0) + anchor.exact.length,
    },
    root,
  );
}

/** Light-DOM renderer for the V3 authority model. Storage commits do not depend on rendering. */
export class PageAnnotationRenderer {
  private readonly document: Document;
  private readonly marks: HTMLElement[] = [];
  private readonly outlined = new Map<
    HTMLElement,
    { outline: string; marker: string | null; title: string | null; tabIndex: string | null }
  >();
  private readonly records = new Map<string, PageAnnotationRecord>();
  private readonly listeners: Array<() => void> = [];
  private readonly card: PageAnnotationCard;

  constructor(
    onRetry?: PageAnnotationRetryHandler,
    pageDocument: Document = document,
    requireTrustedActions = true,
    onMutate?: PageAnnotationMutationHandler,
    onRefresh?: PageAnnotationRefreshHandler,
  ) {
    this.document = pageDocument;
    const retryAndStore = onRetry
      ? async (record: PageAnnotationRecord) => {
          const updated = await onRetry(record);
          this.records.set(updated.id, updated);
          return updated;
        }
      : undefined;
    const refreshAndStore = onRefresh
      ? async (record: PageAnnotationRecord) => {
          const anchorId = this.card.currentAnchor?.dataset.webAssistAnnotationV3;
          const pinned = this.card.isPinned;
          const updated = await onRefresh(record);
          this.records.set(updated.id, updated);
          this.render([...this.records.values()], pageDocument.body);
          const refreshedAnchor = this.findRenderedAnchor(anchorId ? [anchorId] : [updated.id]);
          if (refreshedAnchor) {
            const group = updated.groupId
              ? [...this.records.values()].filter(
                  (candidate) => candidate.groupId === updated.groupId,
                )
              : [updated];
            this.card.show(group, refreshedAnchor, pinned);
          }
          return updated;
        }
      : undefined;
    const mutateAndStore = onMutate
      ? async (
          records: readonly PageAnnotationRecord[],
          action: "note" | "color" | "delete",
          note?: string,
        ) => {
          const anchorId = this.card.currentAnchor?.dataset.webAssistAnnotationV3;
          const pinned = this.card.isPinned;
          const groupId = records[0]?.groupId;
          const updated = await onMutate(records, action, note);
          if (action === "delete") {
            for (const record of records) this.records.delete(record.id);
          } else {
            for (const record of updated) this.records.set(record.id, record);
          }
          this.render([...this.records.values()], pageDocument.body);
          const remaining = groupId
            ? [...this.records.values()].filter((record) => record.groupId === groupId)
            : updated;
          const nextAnchor = this.findRenderedAnchor([
            ...(anchorId ? [anchorId] : []),
            ...remaining.map((record) => record.id),
          ]);
          if (remaining.length && nextAnchor) {
            this.card.show(remaining, nextAnchor, pinned || true);
          }
          return updated;
        }
      : undefined;
    this.card = new PageAnnotationCard(
      pageDocument,
      retryAndStore,
      mutateAndStore,
      refreshAndStore,
      requireTrustedActions,
    );
  }

  replaceRecord(record: PageAnnotationRecord): void {
    this.records.set(record.id, record);
    const anchor = this.card.currentAnchor;
    if (!anchor?.isConnected) return;
    const visible = [...this.records.values()].filter((candidate) =>
      record.groupId ? candidate.groupId === record.groupId : candidate.id === record.id,
    );
    this.card.show(visible, anchor, this.card.isPinned);
  }

  render(
    records: readonly PageAnnotationRecord[],
    root: Document | HTMLElement,
  ): PageAnnotationRenderResult[] {
    this.clear();
    const results: PageAnnotationRenderResult[] = [];
    const text: Array<{ record: PageAnnotationRecord; range: Range }> = [];
    for (const record of records) {
      if (record.tombstone) continue;
      this.records.set(record.id, record);
      if (record.target.kind === "element") {
        const element = root.querySelector<HTMLElement>(record.target.selectorHint);
        if (!element) {
          results.push({ id: record.id, status: "unresolved", reason: "element_not_found" });
          continue;
        }
        if (record.presentation.style !== "outline" && record.presentation.style !== "note") {
          results.push({ id: record.id, status: "unsupported", reason: "unsupported_style" });
          continue;
        }
        if (!this.outlined.has(element)) {
          this.outlined.set(element, {
            outline: element.style.outline,
            marker: element.getAttribute("data-web-assist-annotation-v3"),
            title: element.getAttribute("title"),
            tabIndex: element.getAttribute("tabindex"),
          });
        }
        element.dataset.webAssistAnnotationV3 = record.id;
        element.style.outline = `2px solid ${this.color(record.presentation.color)}`;
        this.attachInteractions(element, record);
        results.push({ id: record.id, status: "rendered" });
        continue;
      }
      const range = v3Range(record, root);
      if (!range) {
        results.push({ id: record.id, status: "unresolved", reason: "text_not_found" });
        continue;
      }
      text.push({ record, range });
    }
    text.sort((left, right) => right.range.compareBoundaryPoints(Range.START_TO_START, left.range));
    for (const { record, range } of text) {
      try {
        const mark = (root.ownerDocument ?? root).createElement("mark");
        mark.dataset.webAssistAnnotationV3 = record.id;
        mark.dataset.webAssistAnnotationStyle = record.presentation.style;
        mark.style.color = "inherit";
        const color = this.color(record.presentation.color);
        if (record.presentation.style === "highlight") mark.style.backgroundColor = color;
        if (record.presentation.style === "underline") {
          mark.style.backgroundColor = "transparent";
          mark.style.textDecoration = `underline 2px ${color}`;
        }
        if (record.presentation.style === "note") {
          mark.style.backgroundColor = "transparent";
          mark.style.borderBottom = `2px dotted ${color}`;
          mark.title = record.content?.title ?? record.content?.sections?.[0]?.markdown ?? "";
        }
        mark.append(range.extractContents());
        range.insertNode(mark);
        this.marks.push(mark);
        this.attachInteractions(mark, record);
        results.push({ id: record.id, status: "rendered" });
      } catch {
        results.push({ id: record.id, status: "unresolved", reason: "range_render_failed" });
      }
    }
    return results;
  }

  verify(
    records: readonly PageAnnotationRecord[],
    root: Document | HTMLElement,
  ): PageAnnotationRenderResult[] {
    const results = this.render(records, root);
    this.clear();
    return results;
  }

  clear(): void {
    this.card.clear();
    for (const dispose of this.listeners.splice(0)) dispose();
    this.records.clear();
    for (const mark of this.marks.splice(0)) {
      const parent = mark.parentNode;
      if (!parent) continue;
      mark.replaceWith(...mark.childNodes);
      parent.normalize();
    }
    for (const [element, previous] of this.outlined) {
      if (previous.marker === null) delete element.dataset.webAssistAnnotationV3;
      else element.setAttribute("data-web-assist-annotation-v3", previous.marker);
      if (previous.title === null) element.removeAttribute("title");
      else element.setAttribute("title", previous.title);
      if (previous.tabIndex === null) element.removeAttribute("tabindex");
      else element.setAttribute("tabindex", previous.tabIndex);
      element.style.outline = previous.outline;
    }
    this.outlined.clear();
  }

  private attachInteractions(element: HTMLElement, record: PageAnnotationRecord): void {
    const nativeInteractive = element.matches(
      "a[href],button,input,select,textarea,[role='button'],[contenteditable='true']",
    );
    if (!element.hasAttribute("title")) element.title = "查看标注详情";
    if (!nativeInteractive && !element.hasAttribute("tabindex")) element.tabIndex = 0;
    const show = (pin: boolean) => {
      const grouped = record.groupId
        ? [...this.records.values()].filter((candidate) => candidate.groupId === record.groupId)
        : [record];
      this.card.show(grouped, element, pin);
    };
    const onPointerEnter = () => {
      if (!this.card.isPinned) show(false);
      else this.card.cancelHide();
    };
    const onPointerLeave = () => this.card.scheduleHide();
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0) return;
      show(true);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (nativeInteractive) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      show(true);
    };
    element.addEventListener("pointerenter", onPointerEnter);
    element.addEventListener("pointerleave", onPointerLeave);
    element.addEventListener("click", onClick);
    element.addEventListener("keydown", onKeyDown);
    this.listeners.push(() => element.removeEventListener("pointerenter", onPointerEnter));
    this.listeners.push(() => element.removeEventListener("pointerleave", onPointerLeave));
    this.listeners.push(() => element.removeEventListener("click", onClick));
    this.listeners.push(() => element.removeEventListener("keydown", onKeyDown));
  }

  private findRenderedAnchor(ids: readonly string[]): HTMLElement | undefined {
    const candidates = this.document.querySelectorAll<HTMLElement>(
      "[data-web-assist-annotation-v3]",
    );
    return [...candidates].find((candidate) =>
      ids.includes(candidate.dataset.webAssistAnnotationV3 ?? ""),
    );
  }

  private color(color: PageAnnotationRecord["presentation"]["color"]): string {
    return {
      auto: "#f6c945",
      yellow: "#f6c945",
      green: "#42b883",
      blue: "#4c8bf5",
      pink: "#ec6fa9",
    }[color];
  }
}
