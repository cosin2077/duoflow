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
const exec = promisify(execFile);
const guardScript = process.env.REMOTION_GUARD_SCRIPT;
const guardResource = process.env.REMOTION_GUARD_RESOURCE;
const guardSession = process.env.REMOTION_GUARD_SESSION;
const guard = async (...args) => {
  if (!guardScript) return;
  if (!guardResource || !guardSession) {
    throw new Error("A render guard needs its resource and session.");
  }
  const { stdout } = await exec("python3", [guardScript, ...args]);
  const response = JSON.parse(stdout);
  if (!response.ok) throw new Error(`Render resource check failed: ${stdout}`);
  return response.result;
};
if (guardScript) {
  const state = await guard("status", guardResource);
  if (
    !state.states.some(
      (s) => s.session_id === guardSession && s.state === "held",
    )
  ) {
    throw new Error("The requested render session is not held by this task.");
  }
}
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
  if (guardScript) {
    // Remotion 4.0.538 closes its startup page before openBrowser resolves.
    // Keep an explicit control target for this reservation instead of waiting
    // for a rendering page that selectComposition has not created yet.
    const {
      value: { targetId },
    } = await browser.connection.send("Target.createTarget", {
      url: "about:blank",
    });
    await browser.waitForTarget((target) => target._targetId === targetId, {
      timeout: 10_000,
    });
    await guard(
      "bind",
      guardResource,
      "--session",
      guardSession,
      "--backend",
      "remotion-renderer",
      "--window-id",
      browser.id,
      "--tab-id",
      targetId,
      "--replace",
    );
    console.log("Bound isolated renderer:", browser.id, targetId);
  }
  const checkGuard = () =>
    guardScript
      ? guard("check", guardResource, "--session", guardSession)
      : undefined;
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
      await checkGuard();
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
    await checkGuard();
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
        concurrency: Math.min(2, Number(process.env.REMOTION_CONCURRENCY || 2)),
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
        await checkGuard();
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
        concurrency: Math.min(2, Number(process.env.REMOTION_CONCURRENCY || 2)),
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
