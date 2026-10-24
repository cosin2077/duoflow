import { Composition, registerRoot, AbsoluteFill, staticFile } from "remotion";
import { loadFont } from "@remotion/fonts";
import demo from "./website-demo.json";
import "./capture-website.css";
void loadFont({
  family: "FilmChinese",
  url: staticFile("fonts/web-assist-zh-400.woff2"),
  weight: "400",
});
void loadFont({
  family: "FilmChinese",
  url: staticFile("fonts/web-assist-zh-700.woff2"),
  weight: "700",
});

const modeCss = (mode: string) => `
  @font-face{font-family:FilmChinese;src:url('${staticFile("fonts/web-assist-zh-400.woff2")}')}
  @font-face{font-family:FilmChinese;src:url('${staticFile("fonts/web-assist-zh-700.woff2")}');font-weight:700}
  @font-face{font-family:Inter;src:url('${staticFile("fonts/inter-variable.woff2")}');font-weight:100 900}
  html,body{margin:0!important;background:#f7f7f9;font-family:Inter,FilmChinese,sans-serif!important}
  *{animation:none!important;transition:none!important}
  .browser-demo{width:1780px!important;max-width:none!important;margin:0!important;padding:0!important;font-family:Inter,FilmChinese,sans-serif!important}
  .demo-intro,.demo-scenarios,.demo-caption{display:none!important}
  .demo-scenario{display:none!important;border-radius:20px!important;height:900px!important}
  #demo-panel-${mode}{display:block!important}
  .demo-browser-bar{height:56px!important;min-height:56px!important;padding:10px 24px!important;font-size:18px!important}
  .demo-browser-label{font-size:16px!important}
  .demo-browser-body{height:842px!important;min-height:0!important;grid-template-columns:930px minmax(0,1fr)!important}
  .demo-page{padding:64px 64px 75px!important}
  .demo-document{max-width:none!important}
  .demo-document-kicker,.demo-selection-label{font-size:17px!important}
  .demo-document h3{font-size:43px!important;margin-top:28px!important}
  .demo-document p{font-size:24px!important;margin-top:24px!important}
  .demo-document mark{font-size:24px!important;margin-top:28px!important;padding:20px 24px!important}
  .demo-page-fab{width:54px!important;height:54px!important;right:24px!important;bottom:24px!important}
  .demo-page-fab .brand-mark{width:38px!important;height:38px!important}
  .demo-chat{font-size:23px!important}
  .demo-chat-header{min-height:70px!important;padding:14px 24px!important}
  .demo-chat-header strong{font-size:23px!important}
  .demo-chat-header .brand-mark,.demo-speaker .brand-mark{width:32px!important;height:32px!important}
  .demo-messages{padding:26px 32px!important}
  .demo-user-message{font-size:23px!important;padding:14px 20px!important}
  .demo-speaker{font-size:20px!important;margin-bottom:12px!important}
  .demo-assistant-message{margin-top:22px!important}
  .demo-assistant-message h3{font-size:28px!important}
  .demo-assistant-message p,.demo-assistant-message li{line-height:1.65!important}
  .demo-assistant-message .demo-grounding{font-size:18px!important}
  .demo-file,.demo-text-button{font-size:20px!important;min-height:50px!important;margin-top:18px!important}
  .demo-composer-area{padding:0 20px 18px!important}
  .demo-run-status{font-size:17px!important;min-height:30px!important}
  .demo-composer{padding:12px 18px!important}
  .demo-composer-label,.demo-permission{font-size:17px!important}
  .demo-preset{font-size:21px!important;line-height:1.5!important}
  .demo-send{font-size:19px!important;min-height:42px!important}
  .demo-page-fields div,.demo-approval dl div{font-size:22px!important}
  .demo-page-state{font-size:23px!important}
  .demo-approval{padding:18px!important;margin-top:18px!important}
  .demo-approval h3{font-size:26px!important}
  .demo-approval > strong,.demo-approval > p{font-size:21px!important}
  .demo-approval dl{margin:12px 0!important}
  .demo-approval-actions button{font-size:21px!important;min-height:48px!important}
`;

// These are completed preset examples for film textures, not a task recording.
const snapshot = demo.html
  .replaceAll(
    'src="/web-assist-logo.svg"',
    `src="${staticFile("web-assist-logo.svg")}"`,
  )
  .replaceAll(/(data-demo-(?:result|user)) hidden/g, "$1")
  .replaceAll(
    /(<p class="demo-empty" data-demo-empty)(?! hidden)/g,
    "$1 hidden",
  )
  .replaceAll(/(<dd data-demo-field-state>)[^<]+/g, "$1已完成")
  .replaceAll(/(<span data-demo-send-label>)[^<]+/g, "$1重播示例")
  .replaceAll(
    /(<p class="demo-run-status" data-demo-status role="status">)[^<]+/g,
    "$1官网预设示例 · 不调用模型或操作真实网页",
  );
const Page: React.FC<{ mode: string }> = ({ mode }) => (
  <AbsoluteFill style={{ background: "#f7f7f9", padding: 0 }}>
    <style>{modeCss(mode)}</style>
    <div dangerouslySetInnerHTML={{ __html: snapshot }} />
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
