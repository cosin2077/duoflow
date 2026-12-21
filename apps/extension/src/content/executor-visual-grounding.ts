import type { DomSnapshotOptions, ElementFingerprint } from "./dom-snapshot";
import { isCloseIconControl } from "./dom-snapshot";
import {
  elementDisplayLabel,
  elementTopViewportRect,
  isExtensionMutationTarget,
  isOwnedByDocumentTree,
  type NearbyInteractiveCandidate,
} from "./executor-dom-helpers";

export interface VisualGroundingViewport {
  width: number;
  height: number;
  scrollY: number;
  capturedAt: number;
}

export interface VisualRegion {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  markCount: number;
}

export interface VisualGroundingHost {
  document: Document;
  documentId: string;
  getRevision(): number;
  getElements(): Map<number, Element>;
  getSnapshotHistory(): Map<
    number,
    {
      url: string;
      entries: Map<number, { element: Element; fingerprint: ElementFingerprint }>;
    }
  >;
  lastVisualRegions: Map<string, VisualRegion>;
  setLastVisualGroundingViewport(viewport: VisualGroundingViewport): void;
  refreshSnapshot(options: DomSnapshotOptions): void;
}

export function computeVisionMasks(document: Document): {
  viewportWidth: number;
  viewportHeight: number;
  devicePixelRatio: number;
  masks: { x: number; y: number; width: number; height: number }[];
} {
  const view = document.defaultView;
  const vw = Math.max(1, view?.innerWidth ?? document.documentElement?.clientWidth ?? 1280);
  const vh = Math.max(1, view?.innerHeight ?? document.documentElement?.clientHeight ?? 720);
  const dpr = Math.max(1, Number(view?.devicePixelRatio ?? 1) || 1);
  const masks: { x: number; y: number; width: number; height: number }[] = [];
  const seen = new Set<string>();
  const pad = 4;
  const viewportArea = vw * vh;

  const pushRect = (rect: DOMRect | undefined, allowFullViewport: boolean) => {
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const x1 = Math.max(0, Math.floor(rect.left - pad));
    const y1 = Math.max(0, Math.floor(rect.top - pad));
    const x2 = Math.min(vw, Math.ceil(rect.right + pad));
    const y2 = Math.min(vh, Math.ceil(rect.bottom + pad));
    const w = x2 - x1;
    const h = y2 - y1;
    if (w <= 0 || h <= 0) return;
    if (!allowFullViewport && ((w >= vw - 8 && h >= vh - 8) || w * h >= viewportArea * 0.7)) {
      return;
    }
    const key = `${x1},${y1},${w},${h}`;
    if (seen.has(key)) return;
    seen.add(key);
    masks.push({ x: x1, y: y1, width: w, height: h });
  };

  // 1. Sensitive form controls are ALWAYS masked (fail-closed, never exempted by size).
  const sensitiveInputSelector = [
    'input[type="password"]',
    'input[autocomplete*="cc-"]',
    'input[autocomplete="current-password"]',
    'input[autocomplete="new-password"]',
    'input[autocomplete="one-time-code"]',
  ].join(", ");
  for (const el of document.querySelectorAll(sensitiveInputSelector)) {
    pushRect(el.getBoundingClientRect?.(), true);
  }

  // 2. DuoFlow extension UI overlays: skip transparent full-viewport Shadow DOM wrappers
  //    (e.g. #duoflow-page-shell-host, #webassist-agent-pointer) and mask only bounded visible
  //    widgets/badges so the page viewport is never blacked out.
  const ownedOverlaySelector = [
    "[data-duoflow-owned]",
    "[data-duoflow-root]",
    "#duoflow-page-shell-host",
    "#webassist-agent-pointer",
    "#webassist-agent-pointer-toast",
    "#webassist-skill-recording-bar",
    "#webassist-human-takeover-guard",
  ].join(", ");
  for (const el of document.querySelectorAll(ownedOverlaySelector)) {
    const rect = el.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0) continue;
    const isFullViewportWrapper =
      (rect.width >= vw - 8 && rect.height >= vh - 8) ||
      rect.width * rect.height >= viewportArea * 0.7;
    if (!isFullViewportWrapper) {
      pushRect(rect, false);
      continue;
    }
    // Inspect Shadow DOM children for actual bounded floating controls (FAB, toast, dialog)
    const shadow = el instanceof HTMLElement ? el.shadowRoot : null;
    if (!shadow) continue;
    for (const child of shadow.querySelectorAll(
      '[role="dialog"], [role="status"], [role="alert"], [role="toolbar"], .toast, .pill, .wa-fab, button',
    )) {
      const style = view?.getComputedStyle?.(child);
      if (
        style &&
        (style.display === "none" || style.visibility === "hidden" || style.opacity === "0")
      ) {
        continue;
      }
      pushRect(child.getBoundingClientRect?.(), false);
    }
  }
  return { viewportWidth: vw, viewportHeight: vh, devicePixelRatio: dpr, masks };
}

export function computeVisualMarks(
  host: VisualGroundingHost,
  options: {
    level?: "overview" | "detail";
    maxMarks?: number;
    refresh?: "always" | "auto";
    regionId?: string;
    region?: { x: number; y: number; width: number; height: number };
  } = {},
): {
  documentId: string;
  revision: number;
  viewportWidth: number;
  viewportHeight: number;
  level: "overview" | "detail";
  hasCanvas: boolean;
  hasForegroundModal: boolean;
  totalForegroundMarks: number;
  canvasRects: { x: number; y: number; width: number; height: number }[];
  regions: VisualRegion[];
  cropViewportRect?: { x: number; y: number; width: number; height: number };
  marks: {
    idx: number;
    x: number;
    y: number;
    width: number;
    height: number;
    category: "close" | "input" | "button" | "link";
    label?: string;
  }[];
} {
  const { document } = host;
  const level: "overview" | "detail" =
    options.level ?? (options.region || options.regionId ? "detail" : "overview");
  const refresh = options.refresh ?? "auto";
  const defaultMax = level === "detail" ? 40 : 12;
  const maxMarks = options.maxMarks ?? defaultMax;
  const view = document.defaultView;
  const vw = Math.max(1, view?.innerWidth ?? document.documentElement?.clientWidth ?? 1280);
  const vh = Math.max(1, view?.innerHeight ?? document.documentElement?.clientHeight ?? 720);

  const lastHist = host.getSnapshotHistory().get(host.getRevision());
  const sameUrl = lastHist?.url === document.location.href;
  const currentElements = host.getElements();
  let connectedCount = 0;
  for (const el of currentElements.values()) {
    if (el.isConnected) connectedCount += 1;
  }
  const shouldRefresh =
    refresh === "always" ||
    currentElements.size === 0 ||
    !sameUrl ||
    connectedCount < Math.ceil(currentElements.size * 0.6);

  if (shouldRefresh) {
    host.refreshSnapshot({ viewportOnly: true });
  }

  const deepHitAt = (x: number, y: number): Element | null => {
    let current: Element | null = document.elementFromPoint?.(x, y) ?? null;
    let depth = 0;
    while (current && depth < 6) {
      const sr = (current as HTMLElement).shadowRoot;
      if (!sr || typeof sr.elementFromPoint !== "function") break;
      const inner = sr.elementFromPoint(x, y);
      if (!inner || inner === current) break;
      current = inner;
      depth += 1;
    }
    return current;
  };

  // Detect if a foreground fixed modal/dialog is covering viewport center
  const centerHit = deepHitAt(vw * 0.5, vh * 0.5);
  let foregroundModalRoot: Element | null = null;
  for (
    let cur: Element | null = centerHit;
    cur && cur !== document.body && cur !== document.documentElement;
    cur = cur.parentElement
  ) {
    if (isExtensionMutationTarget(cur)) continue;
    const role = cur.getAttribute("role");
    const style = view?.getComputedStyle(cur);
    const rect = cur.getBoundingClientRect();
    const isModal =
      role === "dialog" ||
      role === "alertdialog" ||
      cur.getAttribute("aria-modal") === "true" ||
      cur.tagName === "DIALOG" ||
      (style?.position === "fixed" && rect.width * rect.height >= vw * vh * 0.15);
    if (isModal) {
      foregroundModalRoot = cur;
      break;
    }
  }

  // Detect visible <canvas> elements >= 80x80 for automatic coordinate grid assistance
  const canvasRects: { x: number; y: number; width: number; height: number }[] = [];
  for (const canvas of document.querySelectorAll("canvas")) {
    if (isExtensionMutationTarget(canvas)) continue;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 80 || rect.height < 80) continue;
    if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= vw || rect.top >= vh) continue;
    const cx = Math.max(1, Math.min(vw - 1, rect.left + rect.width / 2));
    const cy = Math.max(1, Math.min(vh - 1, rect.top + rect.height / 2));
    const hit = deepHitAt(cx, cy);
    if (hit && hit !== canvas && !canvas.contains(hit) && foregroundModalRoot) continue;
    canvasRects.push({
      x: Math.max(0, Math.round(rect.left)),
      y: Math.max(0, Math.round(rect.top)),
      width: Math.min(vw, Math.round(rect.width)),
      height: Math.min(vh, Math.round(rect.height)),
    });
  }

  const categorize = (el: Element): "close" | "input" | "button" | "link" => {
    if (isCloseIconControl(el)) return "close";
    const tag = el.tagName;
    const role = (el.getAttribute("role") || "").toLowerCase();
    if (
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      el.hasAttribute("contenteditable") ||
      role === "textbox" ||
      role === "searchbox" ||
      role === "combobox"
    ) {
      return "input";
    }
    if (tag === "A" || role === "link") return "link";
    return "button";
  };

  const isReachableForeground = (
    el: Element,
    rect: { left: number; top: number; width: number; height: number },
  ): boolean => {
    if (el.ownerDocument !== document) return true;
    if (typeof document.elementFromPoint !== "function") return true;
    const cx = Math.max(1, Math.min(vw - 1, rect.left + rect.width / 2));
    const cy = Math.max(1, Math.min(vh - 1, rect.top + rect.height / 2));
    const hit = deepHitAt(cx, cy);
    if (!hit) return true;
    if (isExtensionMutationTarget(hit)) return false;
    return hit === el || el.contains(hit) || hit.contains(el);
  };

  host.setLastVisualGroundingViewport({
    width: vw,
    height: vh,
    scrollY: view?.scrollY ?? 0,
    capturedAt: Date.now(),
  });

  type ScoredMark = {
    idx: number;
    x: number;
    y: number;
    width: number;
    height: number;
    category: "close" | "input" | "button" | "link";
    label?: string;
    priority: number;
  };

  const topBarThresholdY = Math.min(120, Math.round(vh * 0.16));

  const collectMarks = (): ScoredMark[] => {
    const collected: ScoredMark[] = [];
    for (const [idx, el] of host.getElements().entries()) {
      if (!isOwnedByDocumentTree(el, document) || isExtensionMutationTarget(el)) continue;
      if (el.getClientRects().length === 0) continue;
      const rect = elementTopViewportRect(el, document);
      if (rect.width < 6 || rect.height < 6) continue;
      if (rect.right <= 2 || rect.bottom <= 2 || rect.left >= vw - 2 || rect.top >= vh - 2) {
        continue;
      }
      if (rect.width * rect.height >= vw * vh * 0.45) continue;
      if (foregroundModalRoot && !foregroundModalRoot.contains(el)) continue;
      if (!isReachableForeground(el, rect)) continue;

      const category = categorize(el);
      const label = elementDisplayLabel(el);
      const hasLabel = Boolean(label && label.trim().length > 0);
      const cy = rect.top + rect.height / 2;
      const inTopBar = cy <= topBarThresholdY;
      const isTinyUnlabelledFeedWidget =
        !inTopBar && !hasLabel && (rect.width < 24 || rect.height < 24);
      const isTopPrimaryCta =
        inTopBar &&
        hasLabel &&
        /(?:登录|注册|投稿|发布|搜索|login|sign\s*in|sign\s*up|search|upload|create|post)/iu.test(
          label ?? "",
        );
      // Tiered priority calibrated across Bilibili / YouTube / Douyin / Canvas workbenches:
      // 0: modal close X, 1: inputs/searchboxes, 1.5: top-bar primary CTAs (search/login/publish),
      // 2: top-bar primary controls (toolbar icons/nav), 3: labeled primary buttons,
      // 4: icon buttons (>=20px), 5: primary links,
      // 6: tiny unlabelled feed-card corner sub-icons (demoted in Level 0, fully shown in Level 1).
      const priority =
        category === "close"
          ? 0
          : category === "input"
            ? 1
            : isTopPrimaryCta
              ? 1.5
              : inTopBar && (category === "button" || hasLabel)
                ? 2
                : category === "button" && hasLabel && rect.width >= 24 && rect.height >= 22
                  ? 3
                  : category === "button" && !isTinyUnlabelledFeedWidget
                    ? 4
                    : category === "link" && !isTinyUnlabelledFeedWidget
                      ? 5
                      : 6;
      collected.push({
        idx,
        x: Math.max(0, Math.round(rect.left)),
        y: Math.max(0, Math.round(rect.top)),
        width: Math.min(vw, Math.round(rect.width)),
        height: Math.min(vh, Math.round(rect.height)),
        category,
        ...(label ? { label: label.slice(0, 60) } : {}),
        priority,
      });
    }
    return collected;
  };

  let allMarks = collectMarks();
  if (allMarks.length === 0 && !shouldRefresh && refresh === "auto") {
    host.refreshSnapshot({ viewportOnly: true });
    allMarks = collectMarks();
  }

  const totalForegroundMarks = allMarks.length;

  const intersectsBox = (
    m: { x: number; y: number; width: number; height: number },
    box: { x: number; y: number; width: number; height: number },
  ): boolean => {
    const cx = m.x + m.width / 2;
    const cy = m.y + m.height / 2;
    return cx >= box.x && cx <= box.x + box.width && cy >= box.y && cy <= box.y + box.height;
  };

  // Build Level 0 macro regions (semantic landmarks + geometric layout bands) for non-modal pages
  const buildMacroRegions = (): VisualRegion[] => {
    if (foregroundModalRoot) return [];
    if (totalForegroundMarks <= maxMarks && canvasRects.length === 0) return [];

    const rawCandidates: Array<{
      label: string;
      x: number;
      y: number;
      width: number;
      height: number;
      isCanvas?: boolean;
    }> = [];

    const addBox = (
      label: string,
      x: number,
      y: number,
      w: number,
      h: number,
      isCanvas = false,
    ) => {
      const rx = Math.max(0, Math.round(x));
      const ry = Math.max(0, Math.round(y));
      const rw = Math.min(vw - rx, Math.round(w));
      const rh = Math.min(vh - ry, Math.round(h));
      if (rw < 100 || rh < 56) return;
      rawCandidates.push({ label, x: rx, y: ry, width: rw, height: rh, isCanvas });
    };

    // 1. Top header / toolbar band
    const topMarks = allMarks.filter((m) => m.y + m.height / 2 <= topBarThresholdY);
    if (topMarks.length >= 2) {
      const maxBottom = Math.min(
        Math.round(vh * 0.2),
        Math.max(...topMarks.map((m) => m.y + m.height)) + 8,
      );
      addBox("顶部栏", 0, 0, vw, Math.max(56, maxBottom));
    }

    // Helper: verify a sidebar column is a real navigation/panel column rather than
    // wide multi-column feed cards (e.g. Bilibili's 4-col homepage grid) getting sliced in half.
    const isGenuineColumn = (
      marks: ScoredMark[],
      colStartX: number,
      colEndX: number,
      side: "left" | "right",
    ): boolean => {
      const minMarks = side === "right" ? 4 : 3;
      if (marks.length < minMarks) return false;
      const widths = marks.map((m) => m.width).sort((a, b) => a - b);
      const medianWidth = widths[Math.floor(widths.length / 2)] ?? 0;
      const colW = Math.max(1, colEndX - colStartX);
      if (medianWidth > Math.min(220, colW * 0.92)) return false;
      const overflowing = marks.filter((m) =>
        side === "left" ? m.x + m.width > colEndX + 24 : m.x < colStartX - 24,
      ).length;
      if (overflowing / marks.length > 0.3) return false;
      // Reject false sidebars that slice through a multi-column card grid (e.g. Bilibili's 4-col homepage):
      // if wide card elements (>= 180px) exist in this column AND similar-width cards sit at the same Y outside it,
      // this column is part of the main feed grid rather than an independent sidebar.
      const wideInCol = marks.filter((m) => m.width >= 180 && m.height >= 40);
      if (wideInCol.length > 0) {
        const hasHorizontalGridPeer = wideInCol.some((wm) =>
          allMarks.some(
            (other) =>
              other !== wm &&
              Math.abs(other.y - wm.y) <= 36 &&
              Math.abs(other.width - wm.width) <= 60 &&
              (side === "left" ? other.x >= colEndX - 16 : other.x + other.width <= colStartX + 16),
          ),
        );
        if (hasHorizontalGridPeer) return false;
      }
      // Require vertical spread (a real sidebar stacks items vertically, not a single row)
      const ys = marks.map((m) => m.y + m.height / 2);
      const ySpan = Math.max(...ys) - Math.min(...ys);
      return ySpan >= 90;
    };

    // 2. Left sidebar navigation column (semantic <aside>/<nav> or verified narrow stacked column)
    const topEndY = rawCandidates[0]?.height ?? 0;
    const leftWidth = Math.min(240, Math.round(vw * 0.21));
    const leftMarks = allMarks.filter(
      (m) => m.y + m.height / 2 > topEndY && m.x + m.width / 2 <= leftWidth,
    );
    if (isGenuineColumn(leftMarks, 0, leftWidth, "left")) {
      const tightRight = Math.min(
        leftWidth,
        Math.max(140, Math.max(...leftMarks.map((m) => m.x + m.width)) + 16),
      );
      addBox("左侧栏", 0, topEndY, tightRight, vh - topEndY);
    }

    // 3. Visible <canvas> boards get dedicated regions so Level 1 can zoom directly into them
    for (let i = 0; i < Math.min(2, canvasRects.length); i += 1) {
      const cr = canvasRects[i];
      if (!cr) continue;
      addBox(
        canvasRects.length > 1 ? `画板${i + 1}` : "画板区",
        cr.x,
        cr.y,
        cr.width,
        cr.height,
        true,
      );
    }

    // 4. Right sidebar / comment drawer column (only when genuine narrow column, not feed cards)
    const rightStartX = Math.round(vw * 0.72);
    const rightMarks = allMarks.filter(
      (m) =>
        m.y + m.height / 2 > topEndY &&
        m.x + m.width / 2 >= rightStartX &&
        !canvasRects.some((cr) => intersectsBox(m, cr)),
    );
    if (isGenuineColumn(rightMarks, rightStartX, vw, "right")) {
      addBox("右侧栏", rightStartX, topEndY, vw - rightStartX, vh - topEndY);
    }

    // 5. Primary central content area (split cleanly upper/lower if very dense >= 28 marks)
    const leftCand = rawCandidates.find((c) => c.label === "左侧栏");
    const rightCand = rawCandidates.find((c) => c.label === "右侧栏");
    const mainX = leftCand ? leftCand.x + leftCand.width : 0;
    const mainRight = rightCand ? rightCand.x : vw;
    const mainW = mainRight - mainX;
    const mainH = vh - topEndY;
    if (
      mainW >= 240 &&
      mainH >= 160 &&
      !canvasRects.some((cr) => cr.width * cr.height >= mainW * mainH * 0.5)
    ) {
      const mainBox = { x: mainX, y: topEndY, width: mainW, height: mainH };
      const mainMarks = allMarks.filter((m) => intersectsBox(m, mainBox));
      if (mainMarks.length >= 28 && mainH >= 360) {
        const midY = topEndY + Math.round(mainH * 0.5);
        addBox("主内容区·上", mainX, topEndY, mainW, midY - topEndY);
        addBox("主内容区·下", mainX, midY, mainW, vh - midY);
      } else if (mainMarks.length >= 3) {
        addBox("主内容区", mainX, topEndY, mainW, mainH);
      }
    }

    // Deduplicate & assign R1..Rn IDs
    const regions: VisualRegion[] = [];
    let nextIdx = 1;
    for (const cand of rawCandidates) {
      const count = allMarks.filter((m) => intersectsBox(m, cand)).length;
      if (!cand.isCanvas && count < 2) continue;
      regions.push({
        id: `R${nextIdx}`,
        label: cand.label,
        x: cand.x,
        y: cand.y,
        width: cand.width,
        height: cand.height,
        markCount: count,
      });
      nextIdx += 1;
      if (regions.length >= 6) break;
    }
    return regions;
  };

  // Level 1: Detail drill-down for a specific regionId or normalized region rect
  if (level === "detail" && (options.regionId || options.region)) {
    let cropBox: { x: number; y: number; width: number; height: number } | undefined;
    if (options.regionId) {
      const normalizedId = options.regionId.trim().toUpperCase();
      const cached = host.lastVisualRegions.get(normalizedId);
      if (cached) {
        cropBox = { x: cached.x, y: cached.y, width: cached.width, height: cached.height };
      } else {
        // Rebuild macro regions on demand if cache was empty
        const rebuilt = buildMacroRegions();
        host.lastVisualRegions.clear();
        for (const r of rebuilt) host.lastVisualRegions.set(r.id.toUpperCase(), r);
        const found = host.lastVisualRegions.get(normalizedId);
        if (found) {
          cropBox = { x: found.x, y: found.y, width: found.width, height: found.height };
        }
      }
    }
    if (!cropBox && options.region) {
      const rawX = Math.round(options.region.x * vw);
      const rawY = Math.round(options.region.y * vh);
      const rawW = Math.max(120, Math.round(options.region.width * vw));
      const rawH = Math.max(120, Math.round(options.region.height * vh));
      const x = Math.max(0, Math.min(vw - 120, rawX));
      const y = Math.max(0, Math.min(vh - 120, rawY));
      cropBox = {
        x,
        y,
        width: Math.min(vw - x, rawW),
        height: Math.min(vh - y, rawH),
      };
    }
    const effectiveCrop = cropBox ?? { x: 0, y: 0, width: vw, height: vh };
    const localMarks = allMarks
      .filter((m) => intersectsBox(m, effectiveCrop))
      .sort((a, b) => a.priority - b.priority || a.idx - b.idx)
      .slice(0, maxMarks)
      .map(({ priority: _p, ...rest }) => rest);
    const localCanvases = canvasRects.filter(
      (c) =>
        c.x < effectiveCrop.x + effectiveCrop.width &&
        c.x + c.width > effectiveCrop.x &&
        c.y < effectiveCrop.y + effectiveCrop.height &&
        c.y + c.height > effectiveCrop.y,
    );
    return {
      documentId: host.documentId,
      revision: host.getRevision(),
      viewportWidth: vw,
      viewportHeight: vh,
      level: "detail",
      hasCanvas: localCanvases.length > 0,
      hasForegroundModal: Boolean(foregroundModalRoot),
      totalForegroundMarks,
      canvasRects: localCanvases,
      regions: [],
      cropViewportRect: effectiveCrop,
      marks: localMarks,
    };
  }

  // Level 0: Progressive Overview (decluttered landmarks + macro regions)
  const regions = buildMacroRegions();
  host.lastVisualRegions.clear();
  for (const r of regions) host.lastVisualRegions.set(r.id.toUpperCase(), r);

  allMarks.sort((a, b) => a.priority - b.priority || a.idx - b.idx);
  let selectedMarks: ScoredMark[];
  if (foregroundModalRoot) {
    // Foreground modal is already compact and focused: expose up to 16 modal controls cleanly.
    selectedMarks = allMarks.slice(0, Math.max(maxMarks, 16));
  } else if (allMarks.length <= maxMarks) {
    selectedMarks = allMarks;
  } else {
    // Empirically calibrated Level 0 decluttering across dense sites (Bilibili/YouTube/Douyin):
    // 1. Horizontal strip cap: top-bar allows up to 5 landmarks (nav/search/login/CTA);
    //    body rows cap repetitive strips (e.g. 10 category tabs) to 3 representatives.
    // 2. Vertical column strip cap: cap sidebar lists to 4 representatives so top-bar/main CTAs remain visible.
    // 3. Repeating card-widget cap: cap identical-size body widgets (e.g. feed card corner icons) to 2.
    const rowBuckets = new Map<number, number>();
    const colBuckets = new Map<number, number>();
    const bodyWidgetBuckets = new Map<string, number>();
    const decluttered: ScoredMark[] = [];
    for (const m of allMarks) {
      if (decluttered.length >= maxMarks) break;
      const isHighSignal = m.category === "close" || m.category === "input";
      if (!isHighSignal) {
        const cy = m.y + m.height / 2;
        const cx = m.x + m.width / 2;
        const inTopBar = cy <= topBarThresholdY;
        const rowKey = Math.round(cy / 28);
        const rowCap = inTopBar ? 5 : 3;
        const inRow = rowBuckets.get(rowKey) ?? 0;
        if (inRow >= rowCap) continue;

        if (!inTopBar) {
          const colKey = Math.round(cx / 64);
          const inCol = colBuckets.get(colKey) ?? 0;
          if (inCol >= 4) continue;

          const sizeSig = `${m.category}:${Math.round(m.width / 8)}x${Math.round(m.height / 8)}`;
          const sameWidget = bodyWidgetBuckets.get(sizeSig) ?? 0;
          if (sameWidget >= 2) continue;

          colBuckets.set(colKey, inCol + 1);
          bodyWidgetBuckets.set(sizeSig, sameWidget + 1);
        }
        rowBuckets.set(rowKey, inRow + 1);
      }
      decluttered.push(m);
    }
    selectedMarks = decluttered;
  }

  return {
    documentId: host.documentId,
    revision: host.getRevision(),
    viewportWidth: vw,
    viewportHeight: vh,
    level: "overview",
    hasCanvas: canvasRects.length > 0,
    hasForegroundModal: Boolean(foregroundModalRoot),
    totalForegroundMarks,
    canvasRects,
    regions,
    marks: selectedMarks.map(({ priority: _p, ...rest }) => rest),
  };
}

export function findNearbyInteractiveCandidates(
  host: Pick<VisualGroundingHost, "document" | "getElements" | "refreshSnapshot">,
  clientX: number,
  clientY: number,
  maxRadiusPx = 72,
): NearbyInteractiveCandidate[] {
  const { document } = host;
  const view = document.defaultView;
  const vw = Math.max(1, view?.innerWidth ?? document.documentElement?.clientWidth ?? 1280);
  const vh = Math.max(1, view?.innerHeight ?? document.documentElement?.clientHeight ?? 720);
  if (host.getElements().size === 0) {
    host.refreshSnapshot({ viewportOnly: true });
  }
  const candidates: NearbyInteractiveCandidate[] = [];
  for (const [idx, el] of host.getElements().entries()) {
    if (!el.isConnected || isExtensionMutationTarget(el)) continue;
    if (el.getClientRects().length === 0) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 6 || rect.height < 6) continue;
    if (rect.width * rect.height >= vw * vh * 0.45) continue;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = Math.max(rect.left - clientX, 0, clientX - rect.right);
    const dy = Math.max(rect.top - clientY, 0, clientY - rect.bottom);
    const dist = Math.hypot(dx, dy);
    if (dist > maxRadiusPx) continue;
    const label =
      elementDisplayLabel(el) ||
      (isCloseIconControl(el) ? "关闭图标 (close)" : el.tagName.toLowerCase());
    candidates.push({
      idx,
      label: label.slice(0, 60),
      x: Number((Math.max(0, Math.min(vw, cx)) / vw).toFixed(3)),
      y: Number((Math.max(0, Math.min(vh, cy)) / vh).toFixed(3)),
      distPx: Math.round(dist),
    });
  }
  candidates.sort((a, b) => a.distPx - b.distPx);
  return candidates.slice(0, 3);
}
