import { useCurrentFrame } from "remotion";
import {
  Check,
  Frame,
  Header,
  Pointer,
  Reveal,
  ShotTitle,
  Texture,
  Window,
} from "../components";
import { C, mix, ramp, smooth } from "../theme";

export const Reading: React.FC = () => {
  const f = useCurrentFrame();
  const focus = ramp(f, 126, 42, smooth);
  const show = ramp(f, 160, 28);
  const pointer = ramp(f, 25, 65, smooth);
  return (
    <Frame>
      <Header section="READ / 01" />
      <ShotTitle number="01" title="读懂网页，抓住重点。" />
      <Window
        style={{
          position: "absolute",
          left: 105,
          top: 304,
          width: 1710,
          height: 565,
          transform: `translateY(${20 * (1 - ramp(f, 0, 28))}px)`,
        }}
        address="docs.example.com / api-update"
      >
        <div
          style={{
            position: "relative",
            width: 1710,
            height: 507,
            overflow: "hidden",
          }}
        >
          <Texture
            style={{
              position: "absolute",
              width: 1710,
              height: 865,
              left: mix(0, -120, focus),
              top: mix(-102, -175, focus),
              transform: `scale(${mix(1, 1.12, focus)})`,
              transformOrigin: "55% 30%",
            }}
          />
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              height: 80,
              background: "linear-gradient(transparent,#fff)",
            }}
          />
        </div>
      </Window>
      <Pointer
        x={mix(1460, 610, pointer)}
        y={mix(780, 480, pointer)}
        click={ramp(f, 90, 18) * (1 - ramp(f, 109, 1))}
      />
      <div
        style={{
          position: "absolute",
          left: 970,
          top: 365,
          width: 720,
          padding: "38px 42px",
          borderRadius: 20,
          background: "white",
          border: `1px solid ${C.line}`,
          boxShadow: "0 24px 90px #263c6220",
          opacity: show,
          transform: `translateY(${35 * (1 - show)}px)`,
        }}
      >
        <div
          style={{
            color: C.blue,
            fontSize: 36,
            fontWeight: 600,
            letterSpacing: 2,
          }}
        >
          来自当前页面与选区
        </div>
        <div
          style={{
            fontSize: 71,
            fontWeight: 700,
            marginTop: 18,
            letterSpacing: -3,
          }}
        >
          10 月 28 日前
        </div>
        <div style={{ fontSize: 36, color: C.muted, marginTop: 10 }}>
          两件事，清楚呈现。
        </div>
        {["检查使用旧版密钥的服务", "更新配置，并验证运行"].map((text, i) => (
          <Reveal
            key={text}
            from={165 + i * 18}
            style={{
              display: "flex",
              gap: 16,
              alignItems: "center",
              fontSize: 36,
              marginTop: 26,
            }}
          >
            <span style={{ color: C.blue }}>
              <Check />
            </span>
            {text}
          </Reveal>
        ))}
      </div>
      <div
        style={{
          position: "absolute",
          left: 155,
          top: 362,
          fontSize: 36,
          fontWeight: 600,
          padding: "14px 24px",
          borderRadius: 12,
          background: C.ink,
          color: "white",
          opacity: ramp(f, 30, 22) * (1 - ramp(f, 135, 18)),
          maxWidth: 1290,
        }}
      >
        这次更新需要做什么？给我截止时间和行动清单。
      </div>
    </Frame>
  );
};
