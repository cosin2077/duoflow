import { Film, SCENES, SFX } from "./Film";
import { Caption, DemoLabel } from "./components";
import { SHOTS, TOTAL } from "./timeline";
import voice from "./voice-data.json";
import { C } from "./theme";
export const WORKBENCH = {
  name: "Web Assist · 在浏览器里，向前一步",
  fps: 30,
  width: 1920,
  height: 1080,
  total: TOTAL,
  background: C.paper,
  shots: SHOTS.map((s, i) => ({ ...s, component: SCENES[i] })),
  transitions: [],
  captions: voice.map((c) => ({
    id: `caption-${c.id}`,
    label: `旁白字幕 ${c.id}`,
    from: c.from_frame,
    duration: c.duration_frames,
    component: Caption,
    props: { text: c.text, duration: c.duration_frames },
    schema: [{ type: "textarea", key: "text", label: "字幕", default: c.text }],
    durationProp: "duration",
  })),
  overlays: [
    {
      id: "demo-label",
      label: "示意标记",
      from: 0,
      duration: TOTAL,
      component: DemoLabel,
    },
  ],
  sfx: [
    ...SFX.map((s) => ({
      from: s.from,
      duration: s.duration,
      src: `audio/${s.src}`,
      volume: s.volume,
    })),
    ...voice.map((c) => ({
      from: c.from_frame,
      duration: c.duration_frames + 1,
      src: `audio/voice-${c.id}.mp3`,
      volume: 1.25,
      playbackRate: c.playback_rate,
    })),
  ],
  bgm: [{ from: 0, duration: TOTAL, src: "audio/score.wav", volume: 0.52 }],
  order: ["transitions", "captions", "overlays"],
  original: Film,
};
