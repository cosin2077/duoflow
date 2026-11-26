import { Check, Copy, Minus, Plus, X } from "lucide-react";
import {
  Children,
  type ComponentProps,
  isValidElement,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import ReactMarkdown, {
  type Components,
  defaultUrlTransform,
  type ExtraProps,
  type UrlTransform,
} from "react-markdown";
import remarkGfm from "remark-gfm";
import { useI18n } from "../../platform/i18n/I18nContext";
import { lockDocumentScroll, useUiRoot } from "../../platform/ui/ui-root";
import { useManagedDialog } from "../../platform/ui/use-managed-dialog";
import { MarkdownTable, MarkdownTableCell, MarkdownTableHeader } from "./markdown-components";
import { prepareMarkdownTables } from "./markdown-tables";

// Bitmap-only on purpose: every consumer today is <img src>, but a future "open image in a new
// tab" path would turn an inline SVG into a script-executing document, so it stays out.
const SAFE_IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|gif|webp);/iu;
const SAFE_REMOTE_IMAGE_URL = /^https?:\/\//iu;

const safeMarkdownUrlTransform: UrlTransform = (url, key, node) => {
  if (node.tagName === "img" && key === "src") {
    return SAFE_REMOTE_IMAGE_URL.test(url) || SAFE_IMAGE_DATA_URL.test(url) ? url : "";
  }
  if (node.tagName === "a" && key === "href") {
    const href = url.trim();
    return /^(?:https?:|mailto:|magnet:)/iu.test(href) || href.startsWith("/") ? href : "#";
  }
  return defaultUrlTransform(url);
};

interface LightboxImage {
  alt: string;
  src: string;
  target: Element | DocumentFragment;
  trigger: HTMLImageElement;
}

type MarkdownImageProps = ComponentProps<"img"> & ExtraProps;
type MarkdownAnchorProps = ComponentProps<"a"> & ExtraProps;

function fenceLanguage(className: string | undefined): string {
  const match = /language-([\w#+.-]+)/u.exec(className ?? "");
  return match?.[1] ?? "";
}

function MarkdownCodeBlock({ children, className, ...props }: ComponentProps<"pre"> & ExtraProps) {
  const { t } = useI18n();
  const host = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const language = Children.toArray(children).reduce((found, node) => {
    if (found || !isValidElement<{ className?: string }>(node)) return found;
    return fenceLanguage(node.props.className);
  }, "");
  const copy = () => {
    const text = host.current?.querySelector("code")?.textContent ?? "";
    const write = navigator.clipboard?.writeText(text);
    if (!write) return;
    void write.then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      },
      () => setCopied(false),
    );
  };
  return (
    <div className="wa-code-block">
      <div className="wa-code-block-bar">
        {language ? <span className="wa-code-block-lang">{language}</span> : <span />}
        <button
          type="button"
          aria-label={copied ? t("common.copied") : t("common.copyCode")}
          onClick={copy}
        >
          {copied ? <Check aria-hidden="true" size={14} /> : <Copy aria-hidden="true" size={14} />}
          {copied ? t("common.copied") : t("common.copyCode")}
        </button>
      </div>
      <pre ref={host} className={className} {...props}>
        {children}
      </pre>
    </div>
  );
}

function MarkdownLink({ node: _node, href, children, ...props }: MarkdownAnchorProps) {
  // WA-027: disable email autolink so email addresses remain plain text
  if (href?.startsWith("mailto:")) {
    return <>{children}</>;
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
      {children}
    </a>
  );
}

function MarkdownImageLightbox({ image, onClose }: { image: LightboxImage; onClose: () => void }) {
  const { t } = useI18n();
  const [scale, setScale] = useState(1);
  const ownerDocument = image.trigger.ownerDocument;
  const dialogRef = useManagedDialog<HTMLDivElement>(onClose, ".wa-shot-lb-close", {
    modal: true,
    trigger: image.trigger,
  });
  const setBoundedScale = (next: number) =>
    setScale(Math.min(3, Math.max(0.5, Math.round(next * 4) / 4)));

  useEffect(() => {
    const releaseScrollLock = lockDocumentScroll(ownerDocument);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      } else if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        setScale((current) => Math.min(3, current + 0.25));
      } else if (event.key === "-") {
        event.preventDefault();
        setScale((current) => Math.max(0.5, current - 0.25));
      } else if (event.key === "0") {
        event.preventDefault();
        setScale(1);
      }
    };
    ownerDocument.addEventListener("keydown", handleKeyDown, true);
    return () => {
      releaseScrollLock();
      ownerDocument.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [ownerDocument, onClose]);

  return createPortal(
    // biome-ignore lint/a11y/useKeyWithClickEvents: the document capture listener owns keyboard dismissal; only backdrop pointer clicks close here.
    <div
      ref={dialogRef}
      className="wa-shot-lb"
      role="dialog"
      aria-modal="true"
      aria-label={t("lightbox.aria")}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onWheel={(event) => {
        event.preventDefault();
        setScale((current) =>
          Math.min(3, Math.max(0.5, current + (event.deltaY < 0 ? 0.25 : -0.25))),
        );
      }}
    >
      <img
        src={image.src}
        alt={t("lightbox.alt", {
          alt: image.alt || t("lightbox.screenshot"),
          percent: Math.round(scale * 100),
        })}
        referrerPolicy="no-referrer"
        style={{ transform: `scale(${scale})` }}
      />
      <div className="wa-shot-lb-tools">
        <button
          type="button"
          className="wa-shot-lb-tool"
          aria-label={t("lightbox.zoomOut")}
          data-tip={t("lightbox.zoomOut")}
          onClick={() => setBoundedScale(scale - 0.25)}
        >
          <Minus aria-hidden="true" />
        </button>
        <button
          type="button"
          className="wa-shot-lb-scale"
          aria-label={t("lightbox.resetZoom")}
          aria-live="polite"
          onClick={() => setScale(1)}
        >
          {Math.round(scale * 100)}%
        </button>
        <button
          type="button"
          className="wa-shot-lb-tool"
          aria-label={t("lightbox.zoomIn")}
          data-tip={t("lightbox.zoomIn")}
          onClick={() => setBoundedScale(scale + 0.25)}
        >
          <Plus aria-hidden="true" />
        </button>
      </div>
      <button
        type="button"
        className="wa-shot-lb-close"
        aria-label={t("lightbox.closeAria")}
        data-tip={t("common.close")}
        onClick={onClose}
      >
        <X aria-hidden="true" />
      </button>
    </div>,
    image.target,
  );
}

const REMARK_PLUGINS = [remarkGfm];
const STREAMING_SPLIT_MIN_CHARS = 1200;
const REFERENCE_DEF_LINE_RE = /^[ ]{0,3}\[[^\]]+\]:\s*\S/m;
const FENCE_RE = /^[ ]{0,3}(`{3,}|~{3,})/;
const CONTINUATION_START_RE = /^(?:[ ]{2,}|\t|[-*+]\s|\d+[.)]\s|>\s?|\|)/;

/**
 * Splits a long streaming Markdown string into settled top-level blocks plus the active tail block.
 * Only splits at blank-line boundaries outside fenced code blocks and skips documents containing
 * link-reference definitions so cross-block references stay intact.
 */
function splitStreamingMarkdownBlocks(source: string): string[] {
  if (source.length < STREAMING_SPLIT_MIN_CHARS || REFERENCE_DEF_LINE_RE.test(source)) {
    return [source];
  }
  const lines = source.split("\n");
  const blocks: string[] = [];
  let blockStart = 0;
  let fenceChar = "";
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1] ?? "";
      if (!fenceChar) {
        fenceChar = marker[0] ?? "";
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && line.trim() === marker) {
        fenceChar = "";
        fenceLen = 0;
      }
      continue;
    }
    if (fenceChar) continue;
    if (line.trim() !== "") continue;

    // Look ahead to the next non-blank line to ensure we don't split inside a list/table/blockquote.
    let next = i + 1;
    while (next < lines.length && (lines[next] ?? "").trim() === "") next += 1;
    if (next >= lines.length) break;
    const nextLine = lines[next] ?? "";
    if (CONTINUATION_START_RE.test(nextLine)) continue;
    // Also don't split if the previous non-blank line was a table row or list continuation.
    let prev = i - 1;
    while (prev >= blockStart && (lines[prev] ?? "").trim() === "") prev -= 1;
    if (prev < blockStart) continue;

    const chunk = lines.slice(blockStart, i).join("\n");
    if (chunk.trim()) {
      blocks.push(chunk);
      blockStart = next;
      i = next - 1;
    }
  }

  const tail = lines.slice(blockStart).join("\n");
  if (tail || blocks.length === 0) blocks.push(tail);
  return blocks;
}

const MarkdownBlock = memo(function MarkdownBlock({
  content,
  components,
}: {
  content: string;
  components: Components;
}): ReactNode {
  const markdown = useMemo(() => prepareMarkdownTables(content), [content]);
  return (
    <ReactMarkdown
      remarkPlugins={REMARK_PLUGINS}
      components={components}
      urlTransform={safeMarkdownUrlTransform}
    >
      {markdown}
    </ReactMarkdown>
  );
});

export const SafeMarkdown = memo(function SafeMarkdown({
  children,
  components,
  streaming = false,
}: {
  children: string;
  components?: Components;
  streaming?: boolean;
}): ReactNode {
  const blocks = useMemo(
    () => (streaming ? splitStreamingMarkdownBlocks(children) : [children]),
    [children, streaming],
  );
  const [lightboxImage, setLightboxImage] = useState<LightboxImage>();
  const uiRoot = useUiRoot();
  const closeLightbox = useCallback(() => setLightboxImage(undefined), []);
  const safeImage = useCallback(
    ({ node: _node, alt = "", className, src, ...props }: MarkdownImageProps) => {
      if (!src) return null;
      return (
        <img
          {...props}
          alt={alt}
          className={["wa-markdown-image", className].filter(Boolean).join(" ")}
          src={src}
          loading="lazy"
          referrerPolicy="no-referrer"
          onClick={(event) => {
            setLightboxImage({
              alt,
              src,
              target: uiRoot.getOverlayContainer(event.currentTarget),
              trigger: event.currentTarget,
            });
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            event.currentTarget.click();
          }}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: Markdown images open an interactive lightbox from the keyboard.
          tabIndex={0}
        />
      );
    },
    [uiRoot],
  );
  const mergedComponents = useMemo<Components>(
    () => ({
      a: MarkdownLink,
      ...components,
      img: safeImage,
      th: MarkdownTableHeader,
      td: MarkdownTableCell,
      pre: MarkdownCodeBlock,
      table: MarkdownTable,
    }),
    [components, safeImage],
  );

  return (
    <>
      {blocks.length === 1 ? (
        <MarkdownBlock content={blocks[0] ?? ""} components={mergedComponents} />
      ) : (
        blocks.map((block, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: Settled streaming blocks are append-only by positional index.
          <MarkdownBlock key={index} content={block} components={mergedComponents} />
        ))
      )}
      {lightboxImage ? (
        <MarkdownImageLightbox image={lightboxImage} onClose={closeLightbox} />
      ) : null}
    </>
  );
});
