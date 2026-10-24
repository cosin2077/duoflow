import { Composition, Folder } from "remotion";
import { Film, SCENES } from "./Film";
import { SHOTS, TOTAL } from "./timeline";

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="WebAssist"
        component={Film}
        defaultProps={{ bgm: true }}
        durationInFrames={TOTAL}
        fps={30}
        width={1920}
        height={1080}
      />
      <Folder name="Scenes">
        {SHOTS.map((shot, i) => (
          <Composition
            key={shot.id}
            id={`Scene-${shot.id}`}
            component={SCENES[i]}
            durationInFrames={shot.duration}
            fps={30}
            width={1920}
            height={1080}
          />
        ))}
      </Folder>
    </>
  );
};
