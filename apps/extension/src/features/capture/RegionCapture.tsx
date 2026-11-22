import { Clipboard, Download, MessageSquareText, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../platform/i18n/I18nContext";
import type { NormalizedCaptureRegion, ScreenshotFrame } from "./source";

interface PixelPoint {
  x: number;
  y: number;
}

interface PixelRegion {
  left: number;
  top: number;
  width: number;
  height: number;
}

type ResizeDirection = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

type CaptureInteraction =
  | { kind: "draw"; pointerId: number; origin: PixelPoint }
  | { kind: "move"; pointerId: number; origin: PixelPoint; region: PixelRegion }
  | {
      kind: "resize";
      pointerId: number;
      origin: PixelPoint;
      region: PixelRegion;
      direction: ResizeDirection;
    };

const resizeDirections: ResizeDirection[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const minimumRegionSize = 5;

function clamp(value: number, minimum: number, maximum: number) {
  return Math.max(minimum, Math.min(maximum, value));
}

function regionBetween(start: PixelPoint, end: PixelPoint, width: number, height: number) {
  const left = Math.max(0, Math.min(start.x, end.x));
  const top = Math.max(0, Math.min(start.y, end.y));
  const right = Math.min(width, Math.max(start.x, end.x));
  const bottom = Math.min(height, Math.max(start.y, end.y));
  return { left, top, width: right - left, height: bottom - top };
}

function moveRegion(
  initial: PixelRegion,
  origin: PixelPoint,
  point: PixelPoint,
  width: number,
  height: number,
): PixelRegion {
  return {
    ...initial,
    left: clamp(initial.left + point.x - origin.x, 0, Math.max(0, width - initial.width)),
    top: clamp(initial.top + point.y - origin.y, 0, Math.max(0, height - initial.height)),
  };
}

function resizeRegion(
  initial: PixelRegion,
  origin: PixelPoint,
  point: PixelPoint,
  direction: ResizeDirection,
  width: number,
  height: number,
): PixelRegion {
  let left = initial.left;
  let top = initial.top;
  let right = initial.left + initial.width;
  let bottom = initial.top + initial.height;
  const deltaX = point.x - origin.x;
  const deltaY = point.y - origin.y;
  if (direction.includes("e")) right = clamp(right + deltaX, left + minimumRegionSize, width);
  if (direction.includes("s")) {
    bottom = clamp(bottom + deltaY, top + minimumRegionSize, height);
  }
  if (direction.includes("w")) left = clamp(left + deltaX, 0, right - minimumRegionSize);
  if (direction.includes("n")) top = clamp(top + deltaY, 0, bottom - minimumRegionSize);
  return { left, top, width: right - left, height: bottom - top };
}

export function RegionCapture({
  actionBusy = false,
  frame,
  onCancel,
  onCopy,
  onDownload,
  onAttach,
}: {
  frame: ScreenshotFrame;
  actionBusy?: boolean;
  onCancel(): void;
  onCopy(region: NormalizedCaptureRegion): void;
  onDownload(region: NormalizedCaptureRegion): void;
  onAttach(region: NormalizedCaptureRegion): void;
}) {
  const { t } = useI18n();
  const stage = useRef<HTMLDivElement>(null);
  const interaction = useRef<CaptureInteraction | undefined>(undefined);
  const [region, setRegion] = useState<PixelRegion>();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [onCancel]);

  const normalized = (): NormalizedCaptureRegion | undefined => {
    const bounds = stage.current?.getBoundingClientRect();
    if (!bounds || !region || region.width < 2 || region.height < 2) return undefined;
    return {
      x: region.left / bounds.width,
      y: region.top / bounds.height,
      width: region.width / bounds.width,
      height: region.height / bounds.height,
    };
  };
  const action = (callback: (value: NormalizedCaptureRegion) => void) => {
    const value = normalized();
    if (value) callback(value);
  };
  const hasSelection = Boolean(region && region.width >= 2 && region.height >= 2);

  const stagePoint = (element: HTMLDivElement, clientX: number, clientY: number) => {
    const bounds = element.getBoundingClientRect();
    return {
      bounds,
      point: {
        x: clamp(clientX - bounds.left, 0, bounds.width),
        y: clamp(clientY - bounds.top, 0, bounds.height),
      },
    };
  };

  const finishInteraction = (element: HTMLDivElement, pointerId: number) => {
    interaction.current = undefined;
    try {
      if (element.hasPointerCapture?.(pointerId)) element.releasePointerCapture?.(pointerId);
    } catch {
      // Pointer capture may already be lost when the browser cancels a drag.
    }
  };

  return (
    <div
      className="wa-capture-overlay"
      role="dialog"
      aria-label={t("capture.dialogAria")}
      aria-modal="true"
    >
      <div className="wa-capture-hint">{t("capture.hint")}</div>
      <div
        ref={stage}
        className="wa-capture-stage"
        style={{ aspectRatio: `${frame.width} / ${frame.height}` }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          const { bounds, point } = stagePoint(event.currentTarget, event.clientX, event.clientY);
          const target = event.target instanceof Element ? event.target : undefined;
          const direction = target?.closest<HTMLElement>("[data-resize-handle]")?.dataset
            .resizeHandle as ResizeDirection | undefined;
          if (region && direction && resizeDirections.includes(direction)) {
            interaction.current = {
              kind: "resize",
              pointerId: event.pointerId,
              origin: point,
              region,
              direction,
            };
          } else if (region && target?.closest(".wa-capture-selection")) {
            interaction.current = {
              kind: "move",
              pointerId: event.pointerId,
              origin: point,
              region,
            };
          } else {
            interaction.current = { kind: "draw", pointerId: event.pointerId, origin: point };
            setRegion(regionBetween(point, point, bounds.width, bounds.height));
          }
          try {
            event.currentTarget.setPointerCapture?.(event.pointerId);
          } catch {
            // Native pointer capture can fail if the pointer was cancelled during setup.
          }
          event.preventDefault();
        }}
        onPointerMove={(event) => {
          const current = interaction.current;
          if (!current || current.pointerId !== event.pointerId) return;
          const { bounds, point } = stagePoint(event.currentTarget, event.clientX, event.clientY);
          if (current.kind === "draw") {
            setRegion(regionBetween(current.origin, point, bounds.width, bounds.height));
          } else if (current.kind === "move") {
            setRegion(
              moveRegion(current.region, current.origin, point, bounds.width, bounds.height),
            );
          } else {
            setRegion(
              resizeRegion(
                current.region,
                current.origin,
                point,
                current.direction,
                bounds.width,
                bounds.height,
              ),
            );
          }
        }}
        onPointerUp={(event) => {
          finishInteraction(event.currentTarget, event.pointerId);
        }}
        onPointerCancel={(event) => finishInteraction(event.currentTarget, event.pointerId)}
        onLostPointerCapture={() => {
          interaction.current = undefined;
        }}
      >
        <img src={frame.dataUrl} alt={t("capture.imageAlt")} draggable={false} />
        {region ? (
          <div
            className="wa-capture-selection"
            style={{
              left: region.left,
              top: region.top,
              width: region.width,
              height: region.height,
            }}
          >
            <span>{`${Math.round(region.width)} x ${Math.round(region.height)}`}</span>
            {resizeDirections.map((direction) => (
              <i
                key={direction}
                className="wa-capture-resize-handle"
                data-resize-handle={direction}
                aria-hidden="true"
              />
            ))}
          </div>
        ) : null}
      </div>
      <div className="wa-capture-actions" hidden={!hasSelection}>
        <button type="button" disabled={!hasSelection || actionBusy} onClick={() => action(onCopy)}>
          <Clipboard aria-hidden="true" size={15} /> {t("capture.copy")}
        </button>
        <button
          type="button"
          disabled={!hasSelection || actionBusy}
          onClick={() => action(onDownload)}
        >
          <Download aria-hidden="true" size={15} /> {t("capture.download")}
        </button>
        <button
          type="button"
          className="is-primary"
          disabled={!hasSelection || actionBusy}
          onClick={() => action(onAttach)}
        >
          <MessageSquareText aria-hidden="true" size={15} /> {t("capture.attach")}
        </button>
        <button
          type="button"
          className="is-close"
          aria-label={t("capture.cancelAria")}
          data-tip={t("common.cancel")}
          onClick={onCancel}
        >
          <X aria-hidden="true" size={16} />
        </button>
      </div>
    </div>
  );
}
