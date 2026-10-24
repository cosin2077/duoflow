import type { CSSProperties, ReactNode } from "react";
import {
  AbsoluteFill,
  Img,
  interpolate,
  staticFile,
  useCurrentFrame,
} from "remotion";
import { C, FONT, clamp, ramp } from "./theme";

export const Logo: React.FC<{
  size?: number;
  dark?: boolean;
  style?: CSSProperties;
}> = ({ size = 48, dark = false, style }) => (
  <div
    style={{
      width: size,
      height: size,
      borderRadius: size * 0.27,
      background: dark ? "#f7f8fa" : C.ink,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      flexShrink: 0,
      ...style,
    }}
  >
    <svg width={size * 0.72} height={size * 0.72} viewBox="0 0 48 48">
      <path
        d="M6 12l8 24 10-24 10 24 8-24"
        fill="none"
        stroke={dark ? C.ink : "#fafaf6"}
        strokeWidth="4.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  </div>
);
export const Frame: React.FC<{ children: ReactNode; dark?: boolean }> = ({
  children,
  dark = false,
}) => (
  <AbsoluteFill
    style={{
      fontFamily: FONT,
      color: dark ? "#f7f8fa" : C.ink,
      background: dark ? C.dark : C.paper,
      overflow: "hidden",
    }}
  >
    {children}
  </AbsoluteFill>
);
export const Header: React.FC<{ section?: string; dark?: boolean }> = ({
  section = "",
  dark = false,
}) => (
  <div
    style={{
      position: "absolute",
      left: 104,
      right: 104,
      top: 62,
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center",
      color: dark ? "#f7f8fa" : C.ink,
    }}
  >
    <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
      <Logo size={38} dark={dark} />
      <span style={{ fontSize: 30, fontWeight: 650, letterSpacing: -1 }}>
        Web Assist
      </span>
    </div>
    <div
      style={{
        fontSize: 24,
        color: dark ? "#aab4ca" : C.muted,
        letterSpacing: 2,
      }}
    >
      {section}
    </div>
  </div>
);
export const ShotTitle: React.FC<{
  number: string;
  title: string;
  subtitle?: string;
}> = ({ number, title, subtitle }) => {
  const f = useCurrentFrame();
  const p = ramp(f, 2, 26);
  return (
    <div
      style={{
        position: "absolute",
        left: 104,
        top: 158,
        opacity: p,
        transform: `translateY(${24 * (1 - p)}px)`,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 22 }}>
        <span
          style={{
            fontSize: 26,
            color: C.blue,
            letterSpacing: 2,
            fontWeight: 650,
          }}
        >
          {number}
        </span>
        <h1
          style={{
            margin: 0,
            fontSize: 84,
            fontWeight: 700,
            lineHeight: 1.16,
            letterSpacing: -3,
          }}
        >
          {title}
        </h1>
      </div>
      {subtitle && (
        <div
          style={{
            fontSize: 36,
            color: C.muted,
            marginTop: 18,
            marginLeft: 64,
          }}
        >
          {subtitle}
        </div>
      )}
    </div>
  );
};
export const DemoLabel: React.FC = () => (
  <div
    style={{
      position: "absolute",
      left: 105,
      bottom: 34,
      color: C.muted,
      fontSize: 36,
      letterSpacing: 1,
    }}
  >
    产品交互示意
  </div>
);
export const Texture: React.FC<{ mode?: string; style?: CSSProperties }> = ({
  mode = "research",
  style,
}) => (
  <Img
    src={staticFile(`textures/${mode}.png`)}
    style={{ width: 1780, height: 900, display: "block", ...style }}
  />
);
export const Window: React.FC<{
  children: ReactNode;
  style?: CSSProperties;
  address?: string;
}> = ({ children, style, address = "当前网页 · Web Assist" }) => (
  <div
    style={{
      border: `1px solid ${C.line}`,
      borderRadius: 20,
      background: C.surface,
      boxShadow: "0 30px 90px rgba(32,40,68,.12),0 2px 6px rgba(32,40,68,.04)",
      overflow: "hidden",
      ...style,
    }}
  >
    <div
      style={{
        height: 58,
        background: "#eef0f4",
        display: "flex",
        alignItems: "center",
        gap: 9,
        padding: "0 22px",
        borderBottom: `1px solid ${C.line}`,
      }}
    >
      {["#d0d5df", "#d0d5df", "#d0d5df"].map((color, i) => (
        <span
          key={i}
          style={{ width: 11, height: 11, borderRadius: 10, background: color }}
        />
      ))}
      <span
        style={{
          marginLeft: 28,
          fontSize: 22,
          color: "#5c6574",
          letterSpacing: 0.5,
        }}
      >
        {address}
      </span>
      <span
        style={{
          marginLeft: "auto",
          display: "flex",
          alignItems: "center",
          gap: 8,
          fontSize: 20,
          color: "#667085",
        }}
      >
        Web Assist <Logo size={23} />
      </span>
    </div>
    {children}
  </div>
);
export const Pointer: React.FC<{ x: number; y: number; click?: number }> = ({
  x,
  y,
  click = 0,
}) => (
  <div
    style={{
      position: "absolute",
      left: x,
      top: y,
      width: 46,
      height: 58,
      filter: "drop-shadow(0 3px 2px #0003)",
    }}
  >
    {click > 0 && (
      <span
        style={{
          position: "absolute",
          left: -20,
          top: -20,
          width: 58,
          height: 58,
          borderRadius: 50,
          border: `3px solid rgba(49,107,250,${1 - click})`,
          transform: `scale(${0.6 + click * 1.2})`,
        }}
      />
    )}
    <svg width="42" height="52" viewBox="0 0 42 52">
      <path
        d="M5 3L7 43l10-10 9 15 8-5-9-14 14-3z"
        fill="#222733"
        stroke="white"
        strokeWidth="3"
        strokeLinejoin="round"
      />
    </svg>
  </div>
);
export const Check: React.FC<{ size?: number }> = ({ size = 28 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
    <path
      d="m5 12 4 4L19 6"
      stroke="currentColor"
      strokeWidth="2.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
export const Reveal: React.FC<{
  children: ReactNode;
  from?: number;
  style?: CSSProperties;
}> = ({ children, from = 0, style }) => {
  const f = useCurrentFrame();
  const p = ramp(f, from, 24);
  return (
    <div
      style={{
        opacity: p,
        transform: `translateY(${24 * (1 - p)}px)`,
        ...style,
      }}
    >
      {children}
    </div>
  );
};
export const Caption: React.FC<{ text: string; duration?: number }> = ({
  text,
  duration = 150,
}) => {
  const f = useCurrentFrame();
  return (
    <div
      style={{
        position: "absolute",
        left: 100,
        right: 100,
        bottom: 78,
        display: "flex",
        justifyContent: "center",
        opacity: interpolate(
          f,
          [0, 6, Math.max(8, duration - 7), duration],
          [0, 1, 1, 0],
          clamp,
        ),
      }}
    >
      <div
        style={{
          fontFamily: FONT,
          fontSize: 64,
          fontWeight: 400,
          lineHeight: 1.4,
          color: C.ink,
          textAlign: "center",
          maxWidth: 1710,
          padding: "8px 26px",
          background: "rgba(247,248,250,.96)",
          borderRadius: 12,
        }}
      >
        {text}
      </div>
    </div>
  );
};
