import { bundle } from "@remotion/bundler";
import {
  renderMedia,
  renderStill,
  selectComposition,
  openBrowser,
} from "@remotion/renderer";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const root = path.resolve(import.meta.dirname, "..");
const mode = process.argv[2] || "film";
const browserExecutable =
  process.env.REMOTION_BROWSER_EXECUTABLE || "/usr/bin/chromium";
const browser = await openBrowser("chrome", {
  browserExecutable,
  chromiumOptions: { gl: "angle" },
});
const options = {
  browserExecutable,
  chromiumOptions: { gl: "angle" },
  puppeteerInstance: browser,
};
try {
  const entryPoint = path.join(
    root,
    "src",
    mode === "capture" ? "Capture.tsx" : "index.ts",
  );
  const serveUrl = await bundle({
    entryPoint,
    outDir: path.join(
      root,
      ".render-bundle",
      mode === "capture" ? "capture" : "film",
    ),
    publicDir: path.join(root, "public"),
  });
  if (mode === "capture") {
    await fs.mkdir(path.join(root, "public/textures"), { recursive: true });
    for (const scene of ["research", "writing", "actions"]) {
      const composition = await selectComposition({
        serveUrl,
        id: `Capture-${scene}`,
        ...options,
      });
      await renderStill({
        serveUrl,
        composition,
        ...options,
        frame: 0,
        scale: 2,
        imageFormat: "png",
        output: path.join(root, `public/textures/${scene}.png`),
      });
      console.log("Captured repository website demo:", scene);
    }
  } else {
    const inputProps = { bgm: mode !== "nobgm" };
    const composition = await selectComposition({
      serveUrl,
      id: "WebAssist",
      inputProps,
      ...options,
    });
    await fs.mkdir(path.join(root, "out/qa"), { recursive: true });
    if (mode === "nobgm") {
      const track = path.join(root, "out/qa/voice-sfx.wav");
      await renderMedia({
        serveUrl,
        composition,
        inputProps,
        ...options,
        codec: "wav",
        audioCodec: "pcm-16",
        outputLocation: track,
      });
      const target = path.join(root, "out/web-assist-promo-no-music.mp4");
      const pending = path.join(
        root,
        "out/web-assist-promo-no-music.pending.mp4",
      );
      await promisify(execFile)("ffmpeg", [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        path.join(root, "out/web-assist-promo.mp4"),
        "-i",
        track,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-t",
        "50",
        "-movflags",
        "+faststart",
        pending,
      ]);
      await fs.rename(pending, target);
      console.log(
        "Exported shared picture stream with Remotion bgm:false audio:",
        target,
      );
    } else if (mode === "stills") {
      for (const frame of process.argv[3]
        ? process.argv[3].split(",").map(Number)
        : [
            45, 118, 225, 277, 345, 410, 540, 695, 840, 1000, 1120, 1245, 1378,
            1435, 1490,
          ]) {
        await renderStill({
          serveUrl,
          composition,
          inputProps,
          ...options,
          frame,
          imageFormat: "png",
          output: path.join(
            root,
            `out/qa/frame-${String(frame).padStart(4, "0")}.png`,
          ),
        });
        console.log("Still:", frame);
      }
    } else {
      const sample = mode === "sample";
      const name = sample ? "web-assist-style-12s.mp4" : "web-assist-promo.mp4";
      const pending = path.join(
        root,
        "out",
        name.replace(".mp4", ".pending.mp4"),
      );
      let printed = -1;
      await renderMedia({
        serveUrl,
        composition,
        inputProps,
        ...options,
        codec: "h264",
        audioCodec: "aac",
        audioBitrate: "192k",
        crf: 18,
        pixelFormat: "yuv420p",
        colorSpace: "bt709",
        imageFormat: "jpeg",
        jpegQuality: 95,
        concurrency: Number(process.env.REMOTION_CONCURRENCY || 2),
        outputLocation: pending,
        ...(sample ? { frameRange: [0, 359] } : {}),
        onProgress: ({ progress }) => {
          const step = Math.floor(progress * 20);
          if (step !== printed) {
            printed = step;
            console.log(name, `${step * 5}%`);
          }
        },
        metadata: {
          title: "Web Assist · 在浏览器里，向前一步",
          comment:
            "Product interaction illustration. Repository website demo visuals. Original motion and audio score.",
        },
      });
      await fs.rename(pending, path.join(root, "out", name));
      console.log("Exported:", path.join(root, "out", name));
    }
  }
} finally {
  await browser.close({ silent: true });
}
