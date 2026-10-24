import { useCurrentFrame } from "remotion";
import {
  Check,
  Frame,
  Header,
  Logo,
  Reveal,
  ShotTitle,
  Texture,
  Window,
} from "../components";
import { C, mix, ramp, smooth } from "../theme";

export const Writing: React.FC = () => {
  const f = useCurrentFrame();
  const close = ramp(f, 108, 38, smooth);
  return (
    <Frame>
      <Header section="WRITE / 02" />
      <ShotTitle number="02" title="把想法，表达清楚。" />
      <Window
        style={{
          position: "absolute",
          left: 105,
          top: 304,
          width: 1710,
          height: 565,
          overflow: "hidden",
        }}
        address="当前内容 · 团队通知"
      >
        <div style={{ position: "relative", height: 507, overflow: "hidden" }}>
          <Texture
            mode="writing"
            style={{
              position: "absolute",
              width: 1710,
              height: 865,
              left: mix(0, -200, close),
              top: -54,
              transform: `scale(${mix(1, 1.2, close)})`,
              transformOrigin: "72% 35%",
            }}
          />
        </div>
      </Window>
      <div
        style={{
          position: "absolute",
          left: 135,
          top: 353,
          width: 620,
          padding: "28px 32px",
          background: C.ink,
          color: "white",
          borderRadius: 18,
          opacity: ramp(f, 28, 22) * (1 - ramp(f, 105, 15)),
          boxShadow: "0 20px 50px #0002",
        }}
      >
        <div
          style={{
            display: "flex",
            gap: 13,
            alignItems: "center",
            fontSize: 36,
            color: "#cbd3df",
          }}
        >
          <Logo size={28} dark />
          继续这段对话
        </div>
        <div style={{ fontSize: 36, lineHeight: 1.5, marginTop: 16 }}>
          帮我把这段通知，
          <br />
          改得更清晰、友好。
        </div>
      </div>
      <div
        style={{
          position: "absolute",
          left: 800,
          top: 318,
          width: 930,
          opacity: ramp(f, 128, 24),
          background: "white",
          border: `1px solid ${C.line}`,
          borderRadius: 18,
          boxShadow: "0 18px 70px #263b6220",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            padding: "16px 30px",
            borderBottom: `1px solid ${C.line}`,
            fontSize: 36,
            color: C.muted,
            display: "flex",
            justifyContent: "space-between",
          }}
        >
          <span style={{ display: "flex", alignItems: "center", gap: 14 }}>
            <Logo size={34} /> Web Assist · 对话回复
          </span>
          <span>尚未发送</span>
        </div>
        <div style={{ padding: "24px 36px" }}>
          <div style={{ fontSize: 43, fontWeight: 650, letterSpacing: -1 }}>
            团队通知 · 示例草稿
          </div>
          <Reveal
            from={155}
            style={{ fontSize: 36, lineHeight: 1.45, marginTop: 18 }}
          >
            大家好，团队 API 即将升级。
            <br />
            请在周五前检查服务，并同步接入情况。
          </Reveal>
          <Reveal
            from={194}
            style={{ fontSize: 36, lineHeight: 1.45, marginTop: 12 }}
          >
            如果需要协助，直接在这里回复。
            <br />
            我们一起把这次更新顺利完成。
          </Reveal>
          <Reveal
            from={228}
            style={{
              display: "flex",
              gap: 12,
              alignItems: "center",
              fontSize: 36,
              color: C.blue,
              marginTop: 18,
            }}
          >
            <Check size={24} />
            回复留在对话中，尚未发送。
          </Reveal>
        </div>
      </div>
    </Frame>
  );
};
