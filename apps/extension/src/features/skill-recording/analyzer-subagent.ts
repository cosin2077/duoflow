import {
  type ModelContentPart,
  type ModelMessage,
  type ModelProvider,
  runAgent,
} from "@duoflow/agent-core";
import {
  type CanonicalMessage,
  CanonicalMessageSchema,
  ConversationIdSchema,
  createId,
  domainError,
  type ProviderProfile,
  RunIdSchema,
  type ToolDefinition,
  ToolDefinitionSchema,
} from "@duoflow/contracts";
import { compactRecordingEpisode, formatEpisodeForPrompt } from "./compactor";
import {
  buildOverlaySpecForTimestamp,
  compressPointerTrace,
  findClosestDomSnapshot,
  selectSmartKeyframes,
} from "./frame-planner";
import type { ExtractedFrameResult, FrameExtractionRequestItem } from "./offscreen-messages";
import type { OpfsRecordingStore } from "./opfs-store";
import type {
  DomSetSnapshot,
  RecordingAnalysisPhase,
  RecordingAnalysisState,
  SkillRecordingFinishMode,
  SkillRecordingIntentRefinement,
  SkillRecordingSession,
} from "./types";

const MAX_ZOOM_ROUNDS = 3;
const MAX_FRAMES_PER_ZOOM = 6;
const ANALYZER_TIMEOUT_MS = 120_000;

const ANALYZER_SYSTEM_PROMPT = `你是 DuoFlow 的「视觉演示分析子代理（Demonstration Analyzer）」。
你的唯一职责：在独立上下文中分析用户录制的网页操作（带 Set-of-Mark 元素编号框与鼠标轨迹/点击/悬停标注的关键帧截图 + 增量 DOM Set + 鼠标/键盘时序事件），然后向主 Agent 吐回一份**干净、高密度、可直接执行或沉淀为 Skill 的结构化演示蓝图（Demonstration Blueprint）**。

核心分析原则：
1. **视觉与语义交叉验证**：图中的彩色框编号 \`[id]\` 与文本里的 DOM Set \`[id]\` 一一对应；红色粗框为当前操作焦点；鼠标彗星尾迹密度代表悬停/减速，圆环与角标标注了 \`L-CLICK / DBL-CLICK / R-CLICK / HOVER / DRAG\`。
2. **识别隐性意图与去噪**：
   - 自动剔除误点击、无效回退、多余晃动；
   - 仔细观察用户为什么选这个项而跳过其它项（视觉标签、状态色块、文案关键词、位置规律、hover 预览后才决定点击等）；
   - 若出现重复动作序列，提炼为清晰的循环结构。
3. **善用按需 100ms 放大镜**：
   - 如果某 1~2 秒区间内存在悬停弹出菜单、拖拽细节、动画过渡或点击目标不够清晰，调用 \`inspect_recording_frames\`（可传 \`intervalMs: 100\` 或 \`200\`，\`layout: "filmstrip"\` 或 \`"single"\`）查看高清细节；
   - 如果需要更完整的元素 selector 或某时间窗的精确鼠标轨迹，调用 \`read_recording_dom\` / \`read_recording_trace\`；
   - 若初始关键帧已足够清晰，**无需调用工具，直接输出最终蓝图**。
4. **最终输出格式（严格精炼，控制在 600~1600 字，绝不复述工具过程）**：
   请严格按以下 4 节输出 Markdown：
   - \`## 1. 真实目标与视觉判断标准\`（1~3 句说明目标、筛选/跳过条件、去噪掉的误操作）
   - \`## 2. 去噪后的标准步骤\`（编号列表：每步写清动作类型 \`click / right_click / dblclick / hover_then_click / drag / input / select / scroll / navigate\`、目标语义、稳定 selector 或视觉定位线索、输入/参数名、预期页面反馈、关键时间戳 \`t=X.Xs\`）
   - \`## 3. 循环结构与可变参数\`（如有循环写明循环体与停止条件；列出所有可变参数名/示例值，敏感字段标明运行时询问）
   - \`## 4. 注意事项与回查索引\`（潜在边界条件，如必须先 hover 等待弹窗再点击、需要滚动加载等）`;

const ANALYZER_READ_CAPABILITY = {
  scope: "local" as const,
  effect: "read" as const,
  risk: "low" as const,
  executor: "background" as const,
  replay: "safe" as const,
  permissions: [] as string[],
};

const ANALYZER_RUNTIME_POLICY = {
  outputTrust: "page" as const,
  timeoutMs: 30_000,
  surfaces: ["agent" as const],
};

const ANALYZER_TOOLS: ToolDefinition[] = [
  ToolDefinitionSchema.parse({
    name: "inspect_recording_frames",
    description:
      "按需从本地 OPFS 录制视频中抽取任意时间区间 [startMs, endMs] 的 100ms/200ms 粒度 SoM+鼠标标注帧，用于看清悬停菜单、拖拽或快速连续交互细节。单次最多返回 6 帧。",
    parameters: {
      type: "object",
      properties: {
        startMs: { type: "number", description: "起始时间戳（毫秒，相对录制开始）" },
        endMs: { type: "number", description: "结束时间戳（毫秒，相对录制开始）" },
        intervalMs: {
          type: "number",
          enum: [100, 200, 250, 500],
          description: "抽帧间隔（毫秒），默认 200；微交互可用 100",
        },
        layout: {
          type: "string",
          enum: ["single", "filmstrip"],
          description:
            "single 为单张高清图；filmstrip 为 2 列拼图（省额度，适合看连续悬停/拖拽变化）",
        },
      },
      required: ["startMs", "endMs"],
      additionalProperties: false,
    },
    capability: ANALYZER_READ_CAPABILITY,
    runtime: ANALYZER_RUNTIME_POLICY,
  }),
  ToolDefinitionSchema.parse({
    name: "read_recording_dom",
    description:
      "读取录制中某时间点 atMs 附近完整的简化 DOM Set（含元素编号、角色、文案、selector 与坐标）。",
    parameters: {
      type: "object",
      properties: {
        atMs: { type: "number", description: "目标时间戳（毫秒）" },
        elementIds: {
          type: "array",
          items: { type: "number" },
          description: "可选，仅筛选指定编号 [id] 的元素详情",
        },
      },
      required: ["atMs"],
      additionalProperties: false,
    },
    capability: ANALYZER_READ_CAPABILITY,
    runtime: ANALYZER_RUNTIME_POLICY,
  }),
  ToolDefinitionSchema.parse({
    name: "read_recording_trace",
    description: "读取时间区间 [startMs, endMs] 内的鼠标位置、悬停时长、点击、滚动和按键轨迹。",
    parameters: {
      type: "object",
      properties: {
        startMs: { type: "number", description: "起始时间戳（毫秒）" },
        endMs: { type: "number", description: "结束时间戳（毫秒）" },
      },
      required: ["startMs", "endMs"],
      additionalProperties: false,
    },
    capability: ANALYZER_READ_CAPABILITY,
    runtime: ANALYZER_RUNTIME_POLICY,
  }),
];

export interface RecordingFrameExtractor {
  extractFrames(input: {
    recordingId: string;
    requests: FrameExtractionRequestItem[];
    layout?: "single" | "filmstrip";
    maxWidth?: number;
    quality?: number;
  }): Promise<ExtractedFrameResult[]>;
}

export interface DemonstrationAnalyzerDependencies {
  store: OpfsRecordingStore;
  frameExtractor: RecordingFrameExtractor;
  loadProvider(site: string): Promise<ProviderProfile>;
  createProvider(profile: ProviderProfile): ModelProvider;
  onProgress?: (state: RecordingAnalysisState) => void;
  now?: () => number;
}

export interface DemonstrationAnalysisResult {
  blueprintMarkdown: string;
  synthesisPrompt: string;
  usedVision: boolean;
  frameCount: number;
  zoomRounds: number;
}

function parseDataUrlBase64(dataUrl: string): { mediaType: string; data: string } | null {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/u.exec(dataUrl);
  if (!match?.[1] || !match[2]) return null;
  return { mediaType: match[1], data: match[2] };
}

function looksLikeVisionUnsupportedError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  return /image|vision|multimodal|unsupported.+content|does not support image|invalid.+image_url/iu.test(
    msg,
  );
}

/**
 * Formats the clean, low-token handoff prompt that enters the main conversation.
 * All heavy video frames, SoM overlays, and multi-turn zoom inspections stay strictly
 * inside the isolated sub-agent and NEVER bloat main-conversation context.
 */
export function buildMainConversationBlueprintPrompt(input: {
  session: SkillRecordingSession;
  mode: SkillRecordingFinishMode;
  refinement?: SkillRecordingIntentRefinement | undefined;
  blueprintMarkdown: string;
  usedVision: boolean;
  frameCount: number;
  zoomRounds: number;
  bundlePath?: string | undefined;
}): string {
  const { session, mode, refinement, blueprintMarkdown } = input;
  const goalText =
    refinement?.goal?.trim() ||
    session.goal.trim() ||
    (() => {
      try {
        const host = session.origin ? new URL(session.origin).hostname : "";
        return host ? `${host} 页面操作流程` : "网页操作流程";
      } catch {
        return "网页操作流程";
      }
    })();

  const recordedHost = (() => {
    try {
      return session.origin ? new URL(session.origin).hostname : "";
    } catch {
      return "";
    }
  })();

  const scopeInstruction = recordedHost
    ? `\`scope: "site", site: "${recordedHost}"\``
    : '`scope: "global"`';

  const durationSec = Math.max(
    1,
    Math.round(((session.stoppedAt ?? Date.now()) - session.startedAt) / 1000),
  );
  const analysisBadge = input.usedVision
    ? `视觉子代理已独立分析 ${input.frameCount} 张 SoM+鼠标标注帧${input.zoomRounds > 0 ? `（含 ${input.zoomRounds} 轮局部 100ms 精查）` : ""}`
    : "独立分析子代理已基于鼠标轨迹与简化 DOM Set 完成解析";

  const lines: string[] = [
    mode === "continue"
      ? `我已完成网页演示教学（目标：${goalText}，时长 ${durationSec}s），请照此蓝图接管当前页面继续完成剩余项。`
      : `我已完成网页演示教学（目标：${goalText}，时长 ${durationSec}s），请将以下分析蓝图沉淀为可复用技能。`,
    "",
    `> **演示分析摘要**：${analysisBadge}。原始录制包保留在本地 OPFS（\`recordingId: ${session.id}\`${input.bundlePath ? ` · ${input.bundlePath}` : ""}），主对话已保持轻量无图片负担。`,
  ];

  if (refinement?.criteria?.trim() || refinement?.loopLimit || refinement?.extraGuidance?.trim()) {
    lines.push("", "### 用户补充的意图约束（最高优先级）");
    if (refinement.criteria?.trim()) lines.push(`- 筛选/判断标准：${refinement.criteria.trim()}`);
    if (refinement.loopLimit) lines.push(`- 目标处理数量上限：${refinement.loopLimit}`);
    if (refinement.extraGuidance?.trim()) {
      lines.push(`- 额外要求：${refinement.extraGuidance.trim()}`);
    }
  }

  lines.push("", "### 结构化演示蓝图（由独立视觉子代理提炼）", "", blueprintMarkdown.trim());

  if (mode === "continue") {
    lines.push(
      "",
      "### 执行指令（AI 学徒接管模式）",
      "请直接基于上述结构化蓝图接管当前网页继续把剩下的做完：",
      "1. **先简要确认策略**：用 2 句话说明你理解的筛选标准与剩余执行计划；",
      "2. **混合执行**：结合当前页面实时状态（必要时调用 `page_snapshot`），按蓝图中的动作类型与判断标准处理剩余项；",
      `   - 若蓝图含循环，默认先处理 ${refinement?.loopLimit ? `最多 ${refinement.loopLimit} 项` : "剩余前 5 项（或用户指定数量）"}，避免无限循环；`,
      "   - 遵循当前会话权限模式，涉及提交/关注/发送/写入等高风险动作时按权限确认。",
      "3. **汇报结果**：完成后汇总实际处理了哪些项、跳过了哪些项及原因。",
    );
  } else {
    lines.push(
      "",
      "### 合成指令（固定流程沉淀模式）",
      "蓝图已经由独立视觉子代理完成去噪、意图提炼与元素对齐，请直接执行以下 2 步：",
      `1. **提交待确认技能方案**：直接调用 \`manage_skills\`（\`action: "create"\`，顶层传入 ${scopeInstruction}），在 \`skill.content\` 中编写简洁、稳健的 Markdown Playbook，并填好 \`name, description, steps, preconditions, successCriteria, parameters\`（敏感输入标明运行时询问）。该工具会弹出确认卡片等待用户确认、微调或取消。`,
      "2. **确认后汇报**：待用户确认保存成功后，简洁汇总核心步骤与参数；若用户取消则简短确认并结束。",
    );
  }

  return lines.join("\n");
}

export async function runDemonstrationAnalyzerSubAgent(
  deps: DemonstrationAnalyzerDependencies,
  input: {
    session: SkillRecordingSession;
    mode: SkillRecordingFinishMode;
    refinement?: SkillRecordingIntentRefinement | undefined;
    signal?: AbortSignal | undefined;
  },
): Promise<DemonstrationAnalysisResult> {
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const { session, mode, refinement } = input;
  const recordingId = session.id;
  let frameCount = 0;
  let zoomRounds = 0;
  const hasVideo = session.videoMode === "tab_capture" || session.videoMode === "fallback_frames";

  const emitProgress = (phase: RecordingAnalysisPhase, detail: string, error?: string) => {
    deps.onProgress?.({
      recordingId,
      conversationId: session.conversationId,
      mode,
      phase,
      detail,
      frameCount,
      zoomRounds,
      hasVideo,
      startedAt,
      updatedAt: now(),
      ...(error ? { error } : {}),
    });
  };

  const executionSignal = input.signal
    ? AbortSignal.any([input.signal, AbortSignal.timeout(ANALYZER_TIMEOUT_MS)])
    : AbortSignal.timeout(ANALYZER_TIMEOUT_MS);

  emitProgress("extracting_frames", "正在读取轨迹与简化 DOM Set 并筛选智能关键帧…");

  const [trace, domSnapshots] = await Promise.all([
    deps.store.readPointerTrace(recordingId),
    deps.store.readDomSnapshots(recordingId),
  ]);

  const durationMs = Math.max(
    0,
    (session.stoppedAt ?? now()) - session.startedAt,
    trace.at(-1)?.t ?? 0,
  );
  const episode = compactRecordingEpisode(session);
  const plan = selectSmartKeyframes({
    trace,
    domSnapshots,
    steps: session.steps,
    startedAt: session.startedAt,
    durationMs,
    minFrames: 8,
    maxFrames: 20,
  });

  // Extract annotated SoM + cursor frames via Offscreen Document
  let extractedFrames: ExtractedFrameResult[] = [];
  if (hasVideo && plan.extractionRequests.length > 0) {
    emitProgress(
      "extracting_frames",
      `正在离屏渲染 ${plan.extractionRequests.length} 张 SoM + 鼠标标注关键帧…`,
    );
    try {
      extractedFrames = await deps.frameExtractor.extractFrames({
        recordingId,
        requests: plan.extractionRequests,
        layout: "single",
        maxWidth: 1280,
        quality: 0.78,
      });
    } catch {
      extractedFrames = [];
    }
  }
  frameCount = extractedFrames.length;
  executionSignal.throwIfAborted();

  const buildInitialContentParts = (includeImages: boolean): ModelContentPart[] => {
    const parts: ModelContentPart[] = [];
    const introLines = [
      `录制 ID: ${recordingId}`,
      `起始页面: ${session.pageUrl}`,
      `总时长: ${(durationMs / 1000).toFixed(1)}s`,
      `用户预期目标: ${refinement?.goal?.trim() || session.goal.trim() || "(未提前填写，请从画面与操作中归纳)"}`,
      `目标模式: ${mode === "continue" ? "学徒接管继续做完剩余项" : "沉淀为可复用技能 Skill"}`,
    ];
    if (refinement?.criteria?.trim())
      introLines.push(`用户筛选标准: ${refinement.criteria.trim()}`);
    if (refinement?.loopLimit) introLines.push(`目标数量上限: ${refinement.loopLimit}`);
    if (refinement?.extraGuidance?.trim()) {
      introLines.push(`用户补充说明: ${refinement.extraGuidance.trim()}`);
    }
    introLines.push(
      "",
      "--- 语义事件先验摘要（供交叉参考，请以画面和实际鼠标轨迹为准）---",
      formatEpisodeForPrompt(episode),
    );
    parts.push({ type: "text", text: introLines.join("\n") });

    const frameByLabel = new Map(extractedFrames.map((frame) => [frame.frameLabel, frame]));
    for (const block of plan.frameTextBlocks) {
      const frameImg = includeImages ? frameByLabel.get(block.frameLabel) : undefined;
      const parsedImg = frameImg ? parseDataUrlBase64(frameImg.dataUrl) : null;
      parts.push({
        type: "text",
        text: [
          `=== ${block.header} ===`,
          "鼠标与交互轨迹:",
          block.traceSegmentText,
          "简化 DOM Set (编号对应图中框号):",
          block.domDeltaText,
        ].join("\n"),
      });
      if (parsedImg) {
        parts.push({
          type: "image",
          mediaType: parsedImg.mediaType,
          data: parsedImg.data,
        });
      }
    }

    if (!includeImages && plan.frameTextBlocks.length === 0) {
      parts.push({
        type: "text",
        text: `完整鼠标轨迹摘要:\n${plan.compressedTraceText}`,
      });
    }

    return parts;
  };

  const runIsolatedAgent = async (includeImages: boolean): Promise<string> => {
    const profile = await deps.loadProvider(session.pageUrl || session.origin);
    const provider = deps.createProvider(profile);
    const subConversationId = ConversationIdSchema.parse(createId("conversation"));
    const subSessionId = createId("session");
    const subRunId = RunIdSchema.parse(createId("run"));
    const initParts = buildInitialContentParts(includeImages);
    const userMessageId = createId("message");

    // Transient in-memory image payloads keyed by tool-result CanonicalMessage ID.
    // Automatically garbage-collected when this function returns (never persisted to main chat).
    const toolResultImages = new Map<
      string,
      Array<{ label: string; mediaType: string; data: string }>
    >();

    const createdNow = now();
    const initialMessages: CanonicalMessage[] = [
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId: subConversationId,
        role: "system",
        content: ANALYZER_SYSTEM_PROMPT,
        createdAt: createdNow,
        updatedAt: createdNow,
      }),
      CanonicalMessageSchema.parse({
        id: userMessageId,
        conversationId: subConversationId,
        role: "user",
        content: includeImages
          ? `[Demonstration Visual Analysis: ${frameCount} annotated SoM keyframes + DOM Sets + mouse trace]`
          : "[Demonstration Analysis: DOM Sets + mouse trace + episode summary]",
        createdAt: createdNow + 1,
        updatedAt: createdNow + 1,
      }),
    ];

    emitProgress(
      "analyzing",
      includeImages
        ? `独立视觉子代理正在分析 ${frameCount} 张标注帧与鼠标轨迹…`
        : "独立子代理正在基于 DOM Set 与鼠标轨迹分析操作意图…",
    );

    let pendingZoomImages: Array<{ label: string; mediaType: string; data: string }> = [];

    const result = await runAgent({
      runId: subRunId,
      sessionId: subSessionId,
      messages: initialMessages,
      tools: includeImages
        ? ANALYZER_TOOLS
        : ANALYZER_TOOLS.filter((tool) => tool.name !== "inspect_recording_frames"),
      provider,
      maxTurns: 6,
      maxToolCalls: 10,
      maxOutputLimitRecoveries: 0,
      signal: executionSignal,
      prepareMessages: async (messages): Promise<ModelMessage[]> => {
        const out: ModelMessage[] = [];
        for (const msg of messages) {
          if (msg.id === userMessageId) {
            out.push({
              role: "user",
              content: initParts,
              sourceMessageId: msg.id,
            });
            continue;
          }
          out.push({
            role: msg.role,
            content: msg.content,
            ...(msg.reasoning ? { reasoning: msg.reasoning } : {}),
            ...(msg.toolCalls ? { toolCalls: msg.toolCalls } : {}),
            ...(msg.toolResult ? { toolResult: msg.toolResult } : {}),
            sourceMessageId: msg.id,
          });
          // Inject zoom-in images as a follow-up user message so OpenAI, Anthropic, and Gemini all accept them.
          const attached = toolResultImages.get(msg.id);
          if (attached && attached.length > 0) {
            const parts: ModelContentPart[] = [
              {
                type: "text",
                text: `以下是刚抽取的局部高清标注帧（${attached.map((a) => a.label).join(", ")}），请结合前文继续分析：`,
              },
            ];
            for (const img of attached) {
              parts.push({ type: "image", mediaType: img.mediaType, data: img.data });
            }
            out.push({ role: "user", content: parts });
          }
        }
        return out;
      },
      dispatcher: {
        async dispatch(call) {
          const args =
            call.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments)
              ? (call.arguments as Record<string, unknown>)
              : {};

          if (call.name === "inspect_recording_frames") {
            if (zoomRounds >= MAX_ZOOM_ROUNDS) {
              return {
                ok: false,
                error: domainError(
                  "INVALID_CONFIGURATION",
                  `局部放大回看已达上限（${MAX_ZOOM_ROUNDS} 轮），请基于已有帧完成蓝图总结。`,
                ),
              };
            }
            const rawStart = Number(args.startMs ?? 0);
            const rawEnd = Number(args.endMs ?? rawStart + 1000);
            const startMs = Math.max(0, Math.min(durationMs, Math.round(rawStart)));
            const endMs = Math.max(startMs, Math.min(durationMs, Math.round(rawEnd)));
            const intervalMs = [100, 200, 250, 500].includes(Number(args.intervalMs))
              ? Number(args.intervalMs)
              : 200;
            const layout = args.layout === "filmstrip" ? "filmstrip" : "single";

            const timestamps: number[] = [];
            for (
              let t = startMs;
              t <= endMs && timestamps.length < MAX_FRAMES_PER_ZOOM;
              t += intervalMs
            ) {
              timestamps.push(t);
            }
            if (timestamps.length === 0) timestamps.push(startMs);

            zoomRounds += 1;
            emitProgress(
              "zooming_in",
              `正在按 ${intervalMs}ms 精度放大核对 ${(startMs / 1000).toFixed(2)}s~${(endMs / 1000).toFixed(2)}s…`,
            );

            const requests: FrameExtractionRequestItem[] = timestamps.map((t, idx) => {
              const label = `Z${zoomRounds}-${idx + 1}`;
              const built = buildOverlaySpecForTimestamp({
                timestampMs: t,
                frameLabel: label,
                trace,
                domSnapshots,
              });
              return { timestampMs: t, overlay: built.overlay };
            });

            const frames = await deps.frameExtractor.extractFrames({
              recordingId,
              requests,
              layout,
              maxWidth: layout === "filmstrip" ? 1280 : 1120,
              quality: 0.78,
            });

            if (frames.length === 0) {
              return {
                ok: true,
                observation: `未能从 ${(startMs / 1000).toFixed(2)}s~${(endMs / 1000).toFixed(2)}s 抽取到视频帧，可改用 read_recording_dom / read_recording_trace。`,
              };
            }

            frameCount += frames.length;
            pendingZoomImages = frames
              .map((frame) => {
                const parsed = parseDataUrlBase64(frame.dataUrl);
                if (!parsed) return null;
                return { label: frame.frameLabel, ...parsed };
              })
              .filter(
                (item): item is { label: string; mediaType: string; data: string } => item !== null,
              );

            const traceSummary = compressPointerTrace(trace, startMs, endMs);
            return {
              ok: true,
              observation: [
                `已抽取 ${frames.length} 张局部标注图（interval=${intervalMs}ms, layout=${layout}，图片已附在紧随其后的消息中）。`,
                "该区间鼠标/交互轨迹：",
                traceSummary,
              ].join("\n"),
            };
          }

          if (call.name === "read_recording_dom") {
            const atMs = Math.max(0, Math.round(Number(args.atMs ?? 0)));
            const snap: DomSetSnapshot | undefined = findClosestDomSnapshot(domSnapshots, atMs);
            if (!snap) {
              return { ok: true, observation: "未找到该时间点附近的简化 DOM Set 快照。" };
            }
            const filterIds = Array.isArray(args.elementIds)
              ? new Set(args.elementIds.map((v) => Number(v)))
              : null;
            const elements = filterIds
              ? snap.elements.filter((el) => filterIds.has(el.id))
              : snap.elements;
            return {
              ok: true,
              observation: JSON.stringify(
                {
                  t: snap.t,
                  url: snap.url,
                  title: snap.title,
                  viewport: snap.viewport,
                  scroll: snap.scroll,
                  elements: elements.map((el) =>
                    el.sensitive ? { id: el.id, tag: el.tag, sensitive: true } : el,
                  ),
                },
                null,
                2,
              ).slice(0, 12_000),
            };
          }

          if (call.name === "read_recording_trace") {
            const startMs = Math.max(0, Math.round(Number(args.startMs ?? 0)));
            const endMs = Math.max(startMs, Math.round(Number(args.endMs ?? startMs + 2000)));
            return {
              ok: true,
              observation: compressPointerTrace(trace, startMs, endMs),
            };
          }

          return {
            ok: false,
            error: domainError("NOT_FOUND", `未知分析工具：${call.name}`),
          };
        },
      },
      checkpoint: async (checkpoint) => {
        if (checkpoint.type === "tool-result" && pendingZoomImages.length > 0) {
          toolResultImages.set(checkpoint.message.id, pendingZoomImages);
          pendingZoomImages = [];
        }
      },
    });

    const finalText =
      [...result.messages]
        .reverse()
        .find((message) => message.role === "assistant" && message.content.trim())?.content ?? "";
    if (!finalText.trim()) {
      throw domainError("PROVIDER_ERROR", "视觉分析子代理未返回有效蓝图", true);
    }
    return finalText.trim();
  };

  let usedVision = extractedFrames.length > 0;
  let blueprintMarkdown: string;

  try {
    blueprintMarkdown = await runIsolatedAgent(usedVision);
  } catch (error) {
    if (executionSignal.aborted) {
      emitProgress("cancelled", "已取消演示分析");
      throw error;
    }
    if (usedVision && looksLikeVisionUnsupportedError(error)) {
      // Automatic seamless fallback to DOM + pointer trace mode when model does not support images.
      usedVision = false;
      emitProgress("analyzing", "当前模型不支持图片输入，已自动切换为轨迹 + DOM Set 分析…");
      blueprintMarkdown = await runIsolatedAgent(false);
    } else {
      emitProgress(
        "failed",
        "演示分析失败",
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    }
  }

  await deps.store
    .writeBlueprint(recordingId, {
      recordingId,
      mode,
      createdAt: now(),
      usedVision,
      frameCount,
      zoomRounds,
      blueprintMarkdown,
    })
    .catch(() => undefined);

  const synthesisPrompt = buildMainConversationBlueprintPrompt({
    session,
    mode,
    refinement,
    blueprintMarkdown,
    usedVision,
    frameCount,
    zoomRounds,
    bundlePath: deps.store.bundlePath(recordingId),
  });

  emitProgress("completed", "演示蓝图已生成，正在交付主对话…");

  return {
    blueprintMarkdown,
    synthesisPrompt,
    usedVision,
    frameCount,
    zoomRounds,
  };
}
