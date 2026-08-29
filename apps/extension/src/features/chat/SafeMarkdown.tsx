import type { ReactNode } from "react";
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

const safeImage: NonNullable<Components["img"]> = ({
  node: _node,
  alt = "",
  className,
  src,
  ...props
}) => {
  if (!src) return null;
  return (
    <img
      {...props}
      alt={alt}
      className={["wa-markdown-image", className].filter(Boolean).join(" ")}
      src={src}
      loading="lazy"
      referrerPolicy="no-referrer"
    />
  );
};

export function SafeMarkdown({
  children,
  components,
}: {
  children: string;
  components?: Components;
}): ReactNode {
  return (
    <ReactMarkdown
      components={{
        ...components,
        img: safeImage,
      }}
      urlTransform={safeMarkdownUrlTransform}
    >
      {children}
    </ReactMarkdown>
  );
}
