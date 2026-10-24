import { Audio } from "@remotion/media";
import { loadFont } from "@remotion/fonts";
import { AbsoluteFill, Sequence, staticFile } from "remotion";
import { Caption, DemoLabel } from "./components";
import { Opening } from "./scenes/Opening";
import { Context } from "./scenes/Context";
import { Reading } from "./scenes/Reading";
import { Writing } from "./scenes/Writing";
import { Tasks } from "./scenes/Tasks";
import { Control } from "./scenes/Control";
import { Closing } from "./scenes/Closing";
import { C, FONT } from "./theme";
import { SHOTS, TOTAL } from "./timeline";
import voice from "./voice-data.json";

void loadFont({
  family: "Web Assist Chinese",
  url: staticFile("fonts/web-assist-zh-400.woff2"),
  weight: "400",
});
void loadFont({
  family: "Web Assist Chinese",
  url: staticFile("fonts/web-assist-zh-700.woff2"),
  weight: "700",
});
void loadFont({
  family: "Inter",
  url: staticFile("fonts/inter-variable.woff2"),
  weight: "100 900",
});

export const SCENES = [
  Opening,
  Context,
  Reading,
  Writing,
  Tasks,
  Control,
  Closing,
];
export const SFX = [
  { from: SHOTS[0].from + 104, src: "whoosh.wav", volume: 0.48, duration: 18 },
  { from: SHOTS[1].from + 24, src: "whoosh.wav", volume: 0.32, duration: 18 },
  { from: SHOTS[1].from + 136, src: "land.wav", volume: 0.33, duration: 12 },
  { from: SHOTS[2].from + 90, src: "click.wav", volume: 0.35, duration: 4 },
  { from: SHOTS[2].from + 163, src: "whoosh.wav", volume: 0.18, duration: 18 },
  { from: SHOTS[3].from + 130, src: "whoosh.wav", volume: 0.24, duration: 18 },
  { from: SHOTS[4].from + 22, src: "land.wav", volume: 0.16, duration: 12 },
  { from: SHOTS[4].from + 38, src: "land.wav", volume: 0.13, duration: 12 },
  { from: SHOTS[4].from + 52, src: "land.wav", volume: 0.11, duration: 12 },
  { from: SHOTS[5].from + 62, src: "click.wav", volume: 0.3, duration: 4 },
  { from: SHOTS[6].from + 15, src: "whoosh.wav", volume: 0.29, duration: 18 },
  { from: SHOTS[6].from + 38, src: "land.wav", volume: 0.3, duration: 12 },
] as const;
export const Film: React.FC<{ bgm?: boolean }> = ({ bgm = true }) => (
  <AbsoluteFill style={{ background: C.paper, fontFamily: FONT }}>
    {SHOTS.map((shot, i) => {
      const Scene = SCENES[i];
      return (
        <Sequence
          key={shot.id}
          from={shot.from}
          durationInFrames={shot.duration}
          name={shot.label}
        >
          <Scene />
        </Sequence>
      );
    })}
    {voice.map((c) => (
      <Sequence
        key={c.id}
        from={c.from_frame}
        durationInFrames={c.duration_frames + 1}
        name={`旁白 ${c.id}`}
      >
        <Audio
          src={staticFile(`audio/voice-${c.id}.mp3`)}
          playbackRate={c.playback_rate}
          volume={1.25}
        />
        <Caption text={c.text} duration={c.duration_frames} />
      </Sequence>
    ))}
    {SFX.map((s, i) => (
      <Sequence
        key={i}
        from={s.from}
        durationInFrames={s.duration}
        name={`SFX ${s.src}`}
      >
        <Audio src={staticFile(`audio/${s.src}`)} volume={s.volume} />
      </Sequence>
    ))}
    {bgm && <Audio src={staticFile("audio/score.wav")} volume={0.52} />}
    <Sequence durationInFrames={TOTAL}>
      <DemoLabel />
    </Sequence>
  </AbsoluteFill>
);
