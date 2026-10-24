import { useCurrentFrame } from "remotion";
import { Check, Frame, Header, Reveal, ShotTitle } from "../components";
import { C, ramp } from "../theme";

export const Control: React.FC = () => {
  const f = useCurrentFrame();
  return (
    <Frame>
      <Header section="YOUR MODEL. YOUR CONTROL." />
      <ShotTitle number="04" title="能力更强，选择依然在你。" />
      <div
        style={{
          position: "absolute",
          left: 125,
          right: 125,
          top: 365,
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: 70,
        }}
      >
        <Reveal
          from={18}
          style={{ borderTop: `2px solid ${C.ink}`, paddingTop: 30 }}
        >
          <div style={{ fontSize: 35, color: C.muted }}>连接你选择的模型</div>
          <div
            style={{
              marginTop: 35,
              fontSize: 48,
              fontWeight: 650,
              lineHeight: 1.7,
            }}
          >
            OpenAI-compatible
            <br />
            Anthropic{" "}
            <span style={{ fontWeight: 400, color: "#b4bccb" }}> / </span>Gemini
          </div>
          <div style={{ marginTop: 28, fontSize: 36, color: C.muted }}>
            使用自己的服务地址与凭据。
          </div>
        </Reveal>
        <Reveal
          from={30}
          style={{ borderTop: `2px solid ${C.blue}`, paddingTop: 30 }}
        >
          <div style={{ fontSize: 35, color: C.muted }}>为任务设定执行范围</div>
          <div style={{ marginTop: 36, display: "flex", gap: 16 }}>
            {["只读", "按需确认", "自动执行"].map((t, i) => (
              <div
                key={t}
                style={{
                  fontSize: 36,
                  padding: "20px 18px",
                  borderRadius: 12,
                  border: `1px solid ${i === 1 ? C.blue : C.line}`,
                  background: i === 1 ? C.pale : "white",
                  color: i === 1 ? C.blue : C.ink,
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                {i === 1 && (
                  <span style={{ opacity: ramp(f, 62, 15) }}>
                    <Check size={25} />
                  </span>
                )}
                {t}
              </div>
            ))}
          </div>
          <div
            style={{
              marginTop: 35,
              fontSize: 36,
              color: C.muted,
              lineHeight: 1.6,
            }}
          >
            模型与权限，
            <br />
            由你清楚设定。
          </div>
        </Reveal>
      </div>
    </Frame>
  );
};
