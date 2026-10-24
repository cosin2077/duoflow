// Motion adaptation of video-shotcraft/TextAsMask (Apache-2.0).
// Keep the 8f anticipation, 24f exponential takeover and inverse content transform.
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import { Frame, Header, Texture } from "../components";
import { C, clamp, mix, ramp, smooth } from "../theme";

const maskSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080"><g transform="translate(120 0)"><path fill="white" fill-rule="evenodd" d="M400 790L600 280H790L990 790H810L775 680H600L564 790Z M650 530H730L690 400Z"/><path fill="white" d="M1100 280H1280V790H1100Z"/></g></svg>`;
const mask = `url("data:image/svg+xml,${encodeURIComponent(maskSvg)}")`;
const OX = 1310,
  OY = 540;
export const Opening: React.FC = () => {
  const f = useCurrentFrame();
  const intro = ramp(f, 0, 18);
  const breath = ramp(f, 96, 8);
  const rush = ramp(f, 104, 24, (t) => t) ** 1.8;
  const s0 = mix(1.04, 1, intro) * (1 - 0.035 * breath);
  const scale = s0 * (46 / s0) ** rush;
  const dx = (960 - OX) * rush;
  const dy = (540 - OY) * rush;
  const land = ramp(f, 104, 28);
  const drift = mix(150, -150, ramp(f, 18, 78, smooth)) * (1 - land);
  const exit = 1 - ramp(f, 96, 10, (t) => t * t);
  const cover = interpolate(rush, [0.86, 0.95], [0, 1], clamp);
  const product = (
    <AbsoluteFill style={{ background: C.blue, overflow: "hidden" }}>
      <div
        style={{
          position: "absolute",
          inset: 0,
          transform: `translate(${drift}px,${550 * (1 - land)}px) scale(${mix(2.7, 1, land)})`,
        }}
      >
        <Texture
          mode="writing"
          style={{
            width: 1920,
            height: 971,
            objectFit: "cover",
            marginTop: 64,
          }}
        />
      </div>
    </AbsoluteFill>
  );
  return (
    <Frame>
      <div
        style={{
          position: "absolute",
          inset: 0,
          background:
            "radial-gradient(ellipse at 45% 35%,#fff 20%,#edf0f6 100%)",
        }}
      />
      <div style={{ opacity: exit }}>
        <Header section="YOUR PAGE. YOUR AI. SIDE BY SIDE." />
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 168,
            fontSize: 76,
            textAlign: "center",
            fontWeight: 600,
            letterSpacing: -4,
            opacity: ramp(f, 8, 22),
            transform: `translateY(${20 * (1 - ramp(f, 8, 22))}px)`,
          }}
        >
          网页在眼前，
        </div>
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 832,
            fontSize: 62,
            textAlign: "center",
            fontWeight: 550,
            letterSpacing: -2,
            opacity: ramp(f, 20, 24),
          }}
        >
          助手在身边。
        </div>
      </div>
      <AbsoluteFill
        style={{
          // Separate the light page from the light background without recoloring it.
          filter: `drop-shadow(0 0 2px rgba(50,70,105,${0.5 * (1 - land)}))`,
        }}
      >
        <AbsoluteFill
          style={{
            transform: `translate(${dx}px,${dy}px) scale(${scale})`,
            transformOrigin: `${OX}px ${OY}px`,
            maskImage: mask,
            WebkitMaskImage: mask,
            maskSize: "1920px 1080px",
            WebkitMaskSize: "1920px 1080px",
            maskRepeat: "no-repeat",
            clipPath: `inset(0 0 ${(1 - intro) * 800}px 0)`,
          }}
        >
          <AbsoluteFill
            style={{
              transform: `scale(${1 / scale}) translate(${-dx}px,${-dy}px)`,
              transformOrigin: `${OX}px ${OY}px`,
            }}
          >
            {product}
          </AbsoluteFill>
        </AbsoluteFill>
      </AbsoluteFill>
      {cover > 0 && (
        <AbsoluteFill style={{ opacity: cover }}>{product}</AbsoluteFill>
      )}
    </Frame>
  );
};
