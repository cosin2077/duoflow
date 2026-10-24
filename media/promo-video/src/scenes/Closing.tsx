// Brand choreography adapted from video-shotcraft/LogoShrinkWordmarkLockup.
// Context cards replace the reference's neon ring to retain Web Assist's material.
import { useCurrentFrame } from "remotion";
import { Frame, Logo } from "../components";
import { C, mix, ramp, smooth } from "../theme";

export const Closing: React.FC<{ tagline?: string }> = ({
  tagline = "你的下一步，就在浏览器里。",
}) => {
  const f = useCurrentFrame();
  const gather = ramp(f, 2, 37, smooth);
  const mark = ramp(f, 33, 12);
  const move = ramp(f, 53, 20, smooth);
  const words = "Web Assist";
  const lockupLeft = (1920 - 709) / 2; // rendered icon + gap + wordmark width
  return (
    <Frame>
      <div
        style={{
          position: "absolute",
          inset: 0,
          background: "radial-gradient(ellipse at 50% 44%,#edf2ff,#f7f8fa 65%)",
        }}
      />
      {["页面资料", "通知草稿", "行动清单"].map((title, i) => {
        const p = ramp(f, 2 + i * 3, 31, smooth);
        const x = [390, 960, 1530][i];
        const y = [340, 740, 360][i];
        return (
          <div
            key={title}
            style={{
              position: "absolute",
              left: mix(x - 145, 815, p),
              top: mix(y - 75, 455, p),
              width: 290,
              height: 150,
              border: `1px solid ${C.line}`,
              background: "white",
              borderRadius: 17,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 35,
              boxShadow: "0 15px 45px #263c6215",
              opacity: 1 - ramp(f, 32, 10),
              transform: `rotate(${mix([-16, 6, 18][i], 0, p)}deg) scale(${mix(1, 0.3, p)})`,
            }}
          >
            {title}
          </div>
        );
      })}
      <div
        style={{
          position: "absolute",
          left: mix(890, lockupLeft, move),
          top: 414,
          width: 140,
          height: 140,
          transform: `scale(${mix(1.28, 1, gather) * (1 + 0.06 * Math.sin(ramp(f, 34, 16, (t) => t) * Math.PI))})`,
          opacity: mark,
        }}
      >
        <Logo size={140} />
      </div>
      <div
        style={{
          position: "absolute",
          left: lockupLeft + 185,
          top: 412,
          height: 145,
          display: "flex",
          alignItems: "center",
          fontSize: 112,
          fontWeight: 650,
          letterSpacing: -6,
        }}
      >
        {[...words].map((ch, i) => {
          const p = ramp(f, 68 + i * 1.6, 15);
          return (
            <span
              key={i}
              style={{
                whiteSpace: "pre",
                opacity: p,
                transform: `translateX(${18 * (1 - p)}px)`,
              }}
            >
              {ch}
            </span>
          );
        })}
      </div>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 636,
          textAlign: "center",
          fontSize: 61,
          fontWeight: 550,
          letterSpacing: -2,
          opacity: ramp(f, 92, 20),
          color: C.ink,
        }}
      >
        {tagline}
      </div>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 754,
          textAlign: "center",
          fontSize: 36,
          color: C.muted,
          letterSpacing: 1,
          opacity: ramp(f, 108, 16),
        }}
      >
        Chrome 原生扩展{" "}
        <span style={{ padding: "0 20px", color: "#c5ccda" }}>·</span> 读懂网页{" "}
        <span style={{ padding: "0 20px", color: "#c5ccda" }}>·</span> 写好内容{" "}
        <span style={{ padding: "0 20px", color: "#c5ccda" }}>·</span> 推进任务
      </div>
    </Frame>
  );
};
