// Camera/layer timing adapted from video-shotcraft/ExplodedView (Apache-2.0).
import { spring, useCurrentFrame } from "remotion";
import { Frame, Header, Texture } from "../components";
import { C, mix, ramp, smooth } from "../theme";

const layers = [
  { x: 0, y: 50, w: 244, h: 790, z: 140 },
  { x: 244, y: 50, w: 1536, h: 78, z: 520 },
  { x: 244, y: 128, w: 1536, h: 285, z: 270 },
  { x: 244, y: 413, w: 1536, h: 427, z: 390 },
];
export const Context: React.FC = () => {
  const f = useCurrentFrame();
  const orbit = ramp(f, 30, 74, smooth);
  const tall = ramp(f, 22, 40, smooth) * (1 - ramp(f, 106, 30, smooth));
  const flat = ramp(f, 136, 24, smooth);
  const angle = mix(54, 50, orbit) * (1 - flat);
  const rz = mix(-32, -22, orbit) * (1 - flat);
  const scale = mix(0.64, 0.52, tall) * (1 + 0.03 * ramp(f, 0, 140));
  const since = f - 136;
  const thud =
    since >= 0 ? 8 * Math.exp(-since / 3) * Math.cos(since * 0.9) : 0;
  return (
    <Frame>
      <Header section="ONE CONNECTED CONTEXT" />
      <div
        style={{
          position: "absolute",
          left: 105,
          top: 158,
          fontSize: 80,
          fontWeight: 650,
          letterSpacing: -3,
          zIndex: 5,
          opacity: ramp(f, 0, 18) * (1 - ramp(f, 145, 20)),
        }}
      >
        同一个页面。
        <br />
        <span style={{ color: C.blue }}>同一个上下文。</span>
      </div>
      <div style={{ position: "absolute", inset: 0, perspective: 2400 }}>
        <div
          style={{
            position: "absolute",
            left: 70,
            top: 90,
            width: 1780,
            height: 900,
            transformStyle: "preserve-3d",
            transform: `translate(${mix(165, 0, flat)}px,${mix(40 + 50 * tall, 65, flat) + thud}px) scale(${mix(scale, 0.84, flat)}) rotateX(${angle}deg) rotateZ(${rz}deg)`,
          }}
        >
          <div
            style={{
              position: "absolute",
              inset: 0,
              background: "#d8dfe9",
              borderRadius: 22,
              transform: "translateZ(-14px)",
              boxShadow: "30px 50px 85px #25395b28",
            }}
          />
          <div
            style={{
              position: "absolute",
              inset: 0,
              background: "#e7ebf2",
              borderRadius: 22,
              border: "2px solid #d3dce9",
            }}
          />
          {layers.map((l, i) => {
            const up = spring({
              fps: 30,
              frame: f - 24 - i * 5,
              config: { damping: 15, stiffness: 120 },
            });
            const down = ramp(
              f,
              108 + (layers.length - 1 - i) * 3,
              14,
              (t) => t * t,
            );
            const p = up * (1 - down);
            const z = l.z * p + 2;
            return (
              <div
                key={i}
                style={{
                  position: "absolute",
                  left: l.x,
                  top: l.y,
                  width: l.w,
                  height: l.h,
                  overflow: "hidden",
                  borderRadius: i === 0 ? 14 : 8,
                  transform: `translateZ(${z}px)`,
                  background: "white",
                  boxShadow:
                    p > 0.03
                      ? "0 12px 35px rgba(38,59,98,.2),0 0 0 2px #fff"
                      : undefined,
                }}
              >
                <Texture
                  style={{ position: "absolute", left: -l.x, top: -l.y }}
                />
              </div>
            );
          })}
        </div>
      </div>
      <div
        style={{
          position: "absolute",
          right: 105,
          top: 250,
          display: "flex",
          flexDirection: "column",
          gap: 26,
          opacity: ramp(f, 65, 18) * (1 - ramp(f, 108, 10)),
        }}
      >
        {["当前页面", "选中的内容", "连续的对话"].map((t, i) => (
          <div
            key={t}
            style={{
              fontSize: 35,
              display: "flex",
              alignItems: "center",
              gap: 16,
            }}
          >
            <span style={{ width: 35, height: 2, background: C.blue }} />
            <span style={{ color: C.muted, fontSize: 24 }}>0{i + 1}</span>
            {t}
          </div>
        ))}
      </div>
    </Frame>
  );
};
