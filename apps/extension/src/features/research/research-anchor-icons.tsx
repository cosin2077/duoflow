import type { ResearchAnchorRecord } from "@web-assist/contracts";
import { Languages, MessageSquareText, Sparkles } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";

import { resolveTextQuote } from "./text-quote";

interface PositionedAnchor {
  record: ResearchAnchorRecord;
  left: number;
  top: number;
}

function iconFor(record: ResearchAnchorRecord): ReactNode {
  if (record.kind === "translation") return <Languages aria-hidden="true" size={15} />;
  if (record.kind === "explanation") return <Sparkles aria-hidden="true" size={15} />;
  return <MessageSquareText aria-hidden="true" size={15} />;
}

function labelFor(record: ResearchAnchorRecord): string {
  if (record.kind === "translation") return "打开已保存翻译";
  if (record.kind === "explanation") return "打开已保存解释";
  return "打开已保存 Inline 对话";
}

export function ResearchAnchorIcons({
  records,
  onOpen,
}: {
  records: readonly ResearchAnchorRecord[];
  onOpen(record: ResearchAnchorRecord, position: { x: number; y: number }): void;
}) {
  const [revision, setRevision] = useState(0);
  const positions = useMemo<PositionedAnchor[]>(() => {
    void revision;
    const next: PositionedAnchor[] = [];
    let previousBottom = 0;
    for (const record of records) {
      const range = resolveTextQuote(record.anchor, document.body);
      if (!range) continue;
      let rects: DOMRect[] = [];
      try {
        rects = [...(range.getClientRects?.() ?? [])].filter(
          (rect) =>
            rect.width > 0 &&
            rect.height > 0 &&
            rect.bottom > 0 &&
            rect.top < window.innerHeight &&
            rect.right > 0 &&
            rect.left < window.innerWidth,
        );
      } catch {
        rects = [];
      }
      if (rects.length === 0) {
        try {
          const rect = range.getBoundingClientRect?.();
          if (rect && (rect.width > 0 || rect.height > 0)) rects = [rect];
        } catch {
          rects = [];
        }
      }
      const target = rects.at(-1);
      if (!target) continue;
      const top = Math.max(8, target.top, previousBottom ? previousBottom + 6 : 8);
      previousBottom = top + 30;
      next.push({
        record,
        left: Math.max(8, window.innerWidth - 38),
        top: Math.min(top, Math.max(8, window.innerHeight - 38)),
      });
    }
    return next;
  }, [records, revision]);

  useEffect(() => {
    let frame = 0;
    const refresh = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        setRevision((current) => current + 1);
      });
    };
    document.addEventListener("scroll", refresh, true);
    window.addEventListener("resize", refresh, { passive: true });
    window.visualViewport?.addEventListener("scroll", refresh);
    window.visualViewport?.addEventListener("resize", refresh);
    return () => {
      document.removeEventListener("scroll", refresh, true);
      window.removeEventListener("resize", refresh);
      window.visualViewport?.removeEventListener("scroll", refresh);
      window.visualViewport?.removeEventListener("resize", refresh);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  if (positions.length === 0) return null;
  return createPortal(
    <div
      data-web-assist-anchor-icon-layer="true"
      aria-hidden="false"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 2147483647,
        pointerEvents: "none",
        overflow: "visible",
      }}
    >
      {positions.map(({ record, left, top }) => (
        <button
          key={record.id}
          type="button"
          data-web-assist-anchor-icon={record.id}
          aria-label={labelFor(record)}
          title={labelFor(record)}
          onClick={() => onOpen(record, { x: left, y: top })}
          style={{
            position: "fixed",
            left,
            top,
            width: 30,
            height: 30,
            display: "grid",
            placeItems: "center",
            padding: 0,
            border: "1px solid rgba(255,255,255,.84)",
            borderRadius: 999,
            background:
              record.kind === "translation"
                ? "#0d9488"
                : record.kind === "explanation"
                  ? "#7c3aed"
                  : "#0891b2",
            color: "#fff",
            boxShadow: "0 2px 8px rgba(15,23,42,.24)",
            cursor: "pointer",
            pointerEvents: "auto",
            boxSizing: "border-box",
            lineHeight: 1,
          }}
        >
          {iconFor(record)}
        </button>
      ))}
    </div>,
    document.body,
  );
}
