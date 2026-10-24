import { Composition, registerRoot, AbsoluteFill, staticFile } from "remotion";
import { loadFont } from "@remotion/fonts";
import demo from "./website-demo.json";
import "./capture-website.css";
void loadFont({
  family: "FilmChinese",
  url: staticFile("fonts/web-assist-zh-400.woff2"),
  weight: "400",
});

const modeCss = (mode: string) => `
  @font-face{font-family:FilmChinese;src:url('${staticFile("fonts/web-assist-zh-400.woff2")}')}
  @font-face{font-family:Inter;src:url('${staticFile("fonts/inter-variable.woff2")}');font-weight:100 900}
  html,body{margin:0!important;background:#f7f7f9;font-family:Inter,FilmChinese,sans-serif!important}
  *{animation:none!important;transition:none!important}
  .product-stage{width:1780px!important;max-width:none!important;margin:0!important;padding:0!important}
  .stage-lines,.stage-caption{display:none!important}
  .workspace-window{margin:0!important;max-width:none!important;width:1780px!important;box-shadow:none!important;transform:none!important}
  .workspace-layout{min-height:820px!important;grid-template-columns:244px minmax(0,1fr)!important}
  .workspace-sidebar{width:244px!important}
  .workspace-panel{display:none!important}
  #workspace-panel-${mode}{display:block!important}
  .workspace-tabs button{background:transparent!important;color:#707a8b!important}
  #workspace-tab-${mode}{background:#e9ebef!important;color:#1c1d1f!important}
  .demo-sample-note{display:block!important}
`;
const Page: React.FC<{ mode: string }> = ({ mode }) => (
  <AbsoluteFill style={{ background: "#f7f7f9", padding: 0 }}>
    <style>{modeCss(mode)}</style>
    <div dangerouslySetInnerHTML={{ __html: demo.html }} />
  </AbsoluteFill>
);
const Captures: React.FC = () => (
  <>
    {["research", "writing", "actions"].map((mode) => (
      <Composition
        key={mode}
        id={`Capture-${mode}`}
        component={Page}
        defaultProps={{ mode }}
        durationInFrames={1}
        fps={30}
        width={1780}
        height={900}
      />
    ))}
  </>
);
registerRoot(Captures);
