import { useCurrentFrame } from "remotion";
import { Check, Frame, Header, Logo, Reveal, ShotTitle } from "../components";
import { C, mix, ramp } from "../theme";

const cards = [
  {
    title: "页面选区",
    detail: "原文与选区",
    tag: "READ",
    x: 120,
    y: 410,
    from: 22,
    angle: -7,
  },
  {
    title: "对话指令",
    detail: "说明目标与操作范围",
    tag: "ASK",
    x: 705,
    y: 410,
    from: 38,
    angle: 0,
  },
  {
    title: "操作确认",
    detail: "提交前审阅具体内容",
    tag: "REVIEW",
    x: 1290,
    y: 410,
    from: 52,
    angle: 7,
  },
];
export const Tasks: React.FC = () => {
  const f = useCurrentFrame();
  const line = ramp(f, 86, 45);
  return (
    <Frame>
      <Header section="ACT / 03" />
      <ShotTitle number="03" title="把工作，连贯地推进。" />
      <svg
        width="1920"
        height="1080"
        style={{ position: "absolute", inset: 0 }}
      >
        <path
          d="M590 559H705M1175 559H1290"
          stroke="#d6dfef"
          strokeWidth="3"
          strokeDasharray="8 8"
        />
        {[0, 1].map((i) => (
          <path
            key={i}
            d={`M${590 + 585 * i} 559h115`}
            stroke={C.blue}
            strokeWidth="4"
            pathLength="1"
            strokeDasharray="1"
            strokeDashoffset={1 - line}
          />
        ))}
      </svg>
      {cards.map((c, i) => {
        const p = ramp(f, c.from, 32);
        return (
          <div
            key={c.title}
            style={{
              position: "absolute",
              left: c.x,
              top: c.y,
              width: 470,
              height: 330,
              padding: 35,
              border: `1px solid ${C.line}`,
              borderRadius: 20,
              background: "white",
              boxShadow: "0 24px 70px rgba(32,50,80,.10)",
              opacity: p,
              transform: `translateY(${mix(100, 0, p)}px) rotate(${c.angle * (1 - p)}deg)`,
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <div style={{ fontSize: 24, color: C.blue, letterSpacing: 2 }}>
                {c.tag}
              </div>
              <span style={{ fontSize: 24, color: "#a2acbd" }}>0{i + 1}</span>
            </div>
            <div
              style={{
                fontSize: 44,
                fontWeight: 650,
                marginTop: 33,
                letterSpacing: -1,
              }}
            >
              {c.title}
            </div>
            <div style={{ fontSize: 36, color: C.muted, marginTop: 17 }}>
              {c.detail}
            </div>
            <div
              style={{
                marginTop: 22,
                display: "flex",
                alignItems: "center",
                gap: 10,
                color: C.blue,
                fontSize: 36,
                opacity: ramp(f, 108 + i * 18, 18),
              }}
            >
              {i < 2 && <Check size={25} />}
              {i === 2 ? "按需确认，等待决定" : "在同一段对话中"}
            </div>
          </div>
        );
      })}
      <Reveal
        from={142}
        style={{
          position: "absolute",
          left: 650,
          top: 778,
          display: "flex",
          alignItems: "center",
          gap: 18,
          fontSize: 36,
        }}
      >
        <Logo size={42} />
        <span>从理解内容，到下一步行动。</span>
      </Reveal>
    </Frame>
  );
};
