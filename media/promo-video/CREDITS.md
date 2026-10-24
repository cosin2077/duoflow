# 素材与参考

## Web Assist

Logo：`apps/website/public/favicon.svg`；官网预设演示：`apps/website/src/product-demo.ts`、`styles.css`。画面中的虚构 API 公告、通知与清单继承官网示例。影片没有使用真实客户、账号、密钥或内部数据。

## 动效代码参考

video-shotcraft：https://github.com/Vincentwei1021/video-shotcraft 。Copyright 属于原作者，代码与文档按 Apache License 2.0 提供。许可证全文随本工程保存于 `licenses/video-shotcraft-Apache-2.0.txt`。

本工程参考并适配了以下实现的运动曲线和结构，品牌、内容、素材与场景代码均已修改：

- `demos/opening/text-as-mask/TextAsMask.tsx` → `src/scenes/Opening.tsx`
- `demos/camera/space-camera-moves/ExplodedView.tsx` → `src/scenes/Context.tsx`
- `demos/outro/logo-shrink-wordmark-lockup/LogoShrinkWordmarkLockup.tsx` → `src/scenes/Closing.tsx`

React Bits、Magic UI、Recordly 为调研及视觉参考，没有复制这些仓库的组件、软件或演示素材到成片中。

## 字体

- Inter：项目官网已有字体，SIL Open Font License，全文 `public/fonts/OFL-Inter.txt`。
- Noto Sans CJK SC：Google/Noto，SIL Open Font License。本工程对 regular/bold 字体作子集化并以 Web Assist Chinese 家族名加载；许可证见 `licenses/Noto-OFL.txt`。

## 音频

中文语音由 Microsoft Edge TTS 的 `zh-CN-YunxiNeural` 合成，源文本是为本片编写的宣传文案。未模仿特定真人。配乐和 whoosh/click/land 音效由 `scripts/prepare.py` 生成，没有复用外部曲库素材。

## 引擎

Remotion 4.0.538 使用其独立许可：https://github.com/remotion-dev/remotion/blob/main/LICENSE.md 。它与 video-shotcraft 的 Apache-2.0 许可不同。本工程未改动或分发其 node_modules。
