# Web Assist 宣传片

50 秒 · 1920×1080 · 30fps · 中文旁白与字幕。

## 成片

- `out/web-assist-promo.mp4`：旁白、字幕、原创配乐与音效。
- `out/web-assist-promo-no-music.mp4`：同一画面、旁白、字幕及音效，去掉配乐。
- `out/web-assist-style-12s.mp4`：前 12 秒风格小样。
- `out/qa/`：关键帧与质量检查。
- `public/captions.zh-CN.srt`：外置中文字幕。

片中使用本仓库官网当前「网页旁对话」预设演示与独立概念组件，持续标注「产品交互示意」。这些素材没有实际调用模型、执行业务写入，也不构成原生扩展的功能验收记录。`src/website-demo.json`、`src/capture-website.css` 是官网演示源码与完整样式（含 `demo.css`）的冻结快照，高清纹理保存在 `public/textures/`。官方标志是 `PageAgentFab.tsx` idle 图形导出的蓝色取景框与黄色圆心；`public/logo.svg` 和 `public/web-assist-logo.svg` 均为真正向量，PNG 是同一 SVG 的栅格副本。

无配乐版的音轨由同一 Remotion 时间轴以 `bgm:false` 单独渲染，再与配乐版的视频流封装，保证画面逐帧一致；不从混合音轨中分离或消除音乐。请先渲染配乐版再生成无配乐版。

## 编辑与重新渲染

需要 Node.js 22+、pnpm 9、Chrome/Chromium。首次执行：

```bash
pnpm install --frozen-lockfile
pnpm dev
```

Studio 监听 `http://127.0.0.1:4370`；可查看全片与七个独立镜头。`src/timeline.ts` 是唯一时间表；各段实现在 `src/scenes/`；片尾口号在 `Closing.tsx`；模型、权限文案在 `Control.tsx`；旁白时长与字幕来自 `src/voice-data.json`。

```bash
pnpm lint
pnpm stills
pnpm sample
pnpm render
pnpm render:no-music
```

脚本默认使用 `/usr/bin/chromium`；其他系统通过 `REMOTION_BROWSER_EXECUTABLE` 设置浏览器路径。每次运行只启动本次渲染的无头浏览器，完成或失败均会关闭，不连接用户现有桌面或浏览器 profile。

渲染并发最多为 2（可通过 `REMOTION_CONCURRENCY=1` 进一步降低）。共享主机可设置 `REMOTION_GUARD_SCRIPT`、`REMOTION_GUARD_RESOURCE` 与 `REMOTION_GUARD_SESSION`，将隔离浏览器绑定到已申请的协作资源；脚本在每次渲染前检查登记，不会接管持久浏览器。

工程已经包含渲染所需的字体、图片、音频，正常渲染不依赖相邻的 Web Assist 应用或任何模型凭据。若要更新官网素材，放在原仓库内运行 `node scripts/snapshot-website.mjs` 再执行 `pnpm capture`；从另一个已核对的仓库副本取素材时可设置 `WEB_ASSIST_SOURCE_ROOT`。字幕文案变化后需重新合成对应语音，不能只改显示字幕。

## 重新生成音频与字体

`scripts/prepare.py` 使用 Python 3.11、numpy、fonttools、brotli、edge-tts。字体重建读取 Linux 的 Noto Sans CJK 系统字体和本仓库官网文案；中文字体是经过子集化的本地 WOFF2。已有字体和音频可直接复用。

```bash
python3 scripts/prepare.py fonts
python3 scripts/prepare.py voice
python3 scripts/prepare.py music
```

旁白：Edge TTS `zh-CN-YunxiNeural`；文本与时点见 `src/timeline.ts`。配乐与物件音效由固定种子脚本生成。代码生成的原始噪声、和声与节拍不包含外部音乐样本。

镜头与品牌决策见 [DESIGN.md](DESIGN.md)，来源和许可证见 [CREDITS.md](CREDITS.md)。`src/workbench.ts` 提供由同一时间表生成的编辑清单；可通过 Studio 编辑和预览，外部工作台未做验收。

2026-10-24 素材同步验证：`lint`、`capture`、15 张关键静帧、12 秒小样、两版完整渲染与 `python3 scripts/finalize.py` 均通过。两版全片均为 1920×1080、30fps、1500 帧，视频流 SHA-256 一致；峰值分别为 -1.8 / -1.9 dBFS，未检测到黑帧段。机器检查记录在 `out/qa/verification.json`，分镜图与可编辑工程包也生成于 `out/`。这些结果验证成片与离线素材，不替代真实扩展或登录态验收。
