import { Minus, Plus, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ReactMarkdown, {
  type Components,
  defaultUrlTransform,
  type UrlTransform,
} from "react-markdown";

const SAFE_IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|gif|webp|svg\+xml);/iu;

const safeMarkdownUrlTransform: UrlTransform = (url, key, node) => {
  if (node.tagName === "img" && key === "src" && SAFE_IMAGE_DATA_URL.test(url)) return url;
  return defaultUrlTransform(url);
};

interface LightboxImage {
  alt: string;
  src: string;
  target: Element | DocumentFragment;
  trigger: HTMLImageElement;
}

function MarkdownImageLightbox({ image, onClose }: { image: LightboxImage; onClose: () => void }) {
  const [scale, setScale] = useState(1);
  const closeRef = useRef<HTMLButtonElement>(null);
  const document = image.trigger.ownerDocument;
  const setBoundedScale = (next: number) =>
    setScale(Math.min(3, Math.max(0.5, Math.round(next * 4) / 4)));

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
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
    document.addEventListener("keydown", handleKeyDown, true);
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [document, onClose]);

  return createPortal(
    // biome-ignore lint/a11y/useKeyWithClickEvents: the document capture listener owns keyboard dismissal; only backdrop pointer clicks close here.
    <div
      className="wa-shot-lb"
      role="dialog"
      aria-modal="true"
      aria-label="截图放大预览"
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
        alt={`${image.alt || "截图"}，${Math.round(scale * 100)}%`}
        referrerPolicy="no-referrer"
        style={{ transform: `scale(${scale})` }}
      />
      <div className="wa-shot-lb-tools">
        <button
          type="button"
          className="wa-shot-lb-tool"
          aria-label="缩小图片"
          title="缩小图片"
          onClick={() => setBoundedScale(scale - 0.25)}
        >
          <Minus aria-hidden="true" />
        </button>
        <button
          type="button"
          className="wa-shot-lb-scale"
          aria-label="重置图片缩放"
          title="重置图片缩放"
          aria-live="polite"
          onClick={() => setScale(1)}
        >
          {Math.round(scale * 100)}%
        </button>
        <button
          type="button"
          className="wa-shot-lb-tool"
          aria-label="放大图片"
          title="放大图片"
          onClick={() => setBoundedScale(scale + 0.25)}
        >
          <Plus aria-hidden="true" />
        </button>
      </div>
      <button
        ref={closeRef}
        type="button"
        className="wa-shot-lb-close"
        aria-label="关闭截图"
        title="关闭"
        onClick={onClose}
      >
        <X aria-hidden="true" />
      </button>
    </div>,
    image.target,
  );
}

export function SafeMarkdown({
  children,
  components,
}: {
  children: string;
  components?: Components;
}): ReactNode {
  const [lightboxImage, setLightboxImage] = useState<LightboxImage>();
  const safeImage: NonNullable<Components["img"]> = ({
    node: _node,
    alt = "",
    className,
    src,
    ...props
  }) => {
    if (!src) return null;
    return (
      // biome-ignore lint/a11y/useKeyWithClickEvents: preserves the upstream image semantics; the lightbox itself exposes keyboard controls.
      <img
        {...props}
        alt={alt}
        className={["wa-markdown-image", className].filter(Boolean).join(" ")}
        src={src}
        loading="lazy"
        referrerPolicy="no-referrer"
        onClick={(event) => {
          const root = event.currentTarget.getRootNode();
          setLightboxImage({
            alt,
            src,
            target: root instanceof ShadowRoot ? root : event.currentTarget.ownerDocument.body,
            trigger: event.currentTarget,
          });
        }}
      />
    );
  };

  return (
    <>
      <ReactMarkdown
        components={{
          ...components,
          img: safeImage,
        }}
        urlTransform={safeMarkdownUrlTransform}
      >
        {children}
      </ReactMarkdown>
      {lightboxImage ? (
        <MarkdownImageLightbox image={lightboxImage} onClose={() => setLightboxImage(undefined)} />
      ) : null}
    </>
  );
}
