import { MessageIdSchema } from "@web-assist/contracts";

import type { FileSystemService } from "./file-system";

const MAX_INDEX_CHARS = 512_000;
const MAX_TOTAL_SOURCE_CHARS = 2_500_000;
const MAX_SOURCES = 100;
const MAX_CLAIMS = 200;
const MAX_QUOTE_CHARS = 500;
const MAX_READ_PAGES = 16;
const READ_PAGE_CHARS = 32_000;
const DEADLINE_MS = 20_000;

export interface ResearchVerificationContext {
  workspaceId: string;
  taskCycleId: string;
  signal?: AbortSignal;
}

export interface ResearchVerificationResult {
  ok: boolean;
  verification: "verified" | "inconclusive";
  structuralOnly: true;
  sources?: number;
  claims?: number;
  issues?: string[];
  code?: string;
  error?: string;
  note: string;
}

const NOTE = "仅核验本地来源、引文与报告引用；不证明来源真实性或结论正确性";

function issueResult(error: string): ResearchVerificationResult {
  return {
    ok: false,
    verification: "inconclusive",
    structuralOnly: true,
    code: "research_artifacts_incomplete",
    error,
    note: NOTE,
  };
}

function objectRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function parseJsonLines(value: string): Record<string, unknown>[] {
  return value
    .split(/\r?\n/u)
    .filter((line) => line.trim())
    .map((line) => {
      const parsed = objectRecord(JSON.parse(line));
      if (!parsed) throw new Error("JSONL 每行都必须是对象");
      return parsed;
    });
}

async function readText(
  service: FileSystemService,
  pathOrRef: { path: string } | { fileRef: string },
  context: ResearchVerificationContext,
  deadline: number,
  maxChars = MAX_INDEX_CHARS,
): Promise<{ text: string; complete: boolean }> {
  let cursor: string | undefined;
  let text = "";
  for (let page = 0; page < MAX_READ_PAGES; page += 1) {
    context.signal?.throwIfAborted();
    if (Date.now() >= deadline) throw new Error("研究核验时间预算已用完");
    const result = (await service.execute(
      {
        action: "read",
        ...pathOrRef,
        ...(cursor ? { cursor } : {}),
        maxChars: READ_PAGE_CHARS,
        maxBytes: READ_PAGE_CHARS * 4,
      },
      {
        workspaceId: context.workspaceId,
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      },
    )) as { content?: unknown; complete?: unknown; nextCursor?: unknown };
    if (typeof result.content !== "string") throw new Error("研究索引或来源正文不是 UTF-8 文本");
    text += result.content;
    if (text.length > maxChars) throw new Error("研究文件超过核验容量");
    if (result.complete === true) return { text, complete: true };
    if (typeof result.nextCursor !== "string" || !result.nextCursor) break;
    cursor = result.nextCursor;
  }
  return { text, complete: false };
}

function parseSourceUrl(value: unknown): boolean {
  try {
    const url = new URL(String(value ?? ""));
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.username.length === 0 &&
      url.password.length === 0
    );
  } catch {
    return false;
  }
}

export async function verifyResearchArtifacts(
  service: FileSystemService,
  context: ResearchVerificationContext,
): Promise<ResearchVerificationResult> {
  let taskCycleId: string;
  try {
    taskCycleId = MessageIdSchema.parse(context.taskCycleId);
  } catch {
    return issueResult("当前研究任务没有有效的任务周期标识");
  }
  const deadline = Date.now() + DEADLINE_MS;
  const root = `research/${taskCycleId}`;
  const issues: string[] = [];
  const addIssue = (value: string) => {
    if (issues.length < 30) issues.push(value);
  };

  try {
    const [stateRead, sourcesRead, claimsRead, reportRead] = await Promise.all([
      readText(service, { path: `${root}/state.json` }, context, deadline),
      readText(service, { path: `${root}/sources.jsonl` }, context, deadline),
      readText(service, { path: `${root}/claims.jsonl` }, context, deadline),
      readText(service, { path: `${root}/report.md` }, context, deadline),
    ]);
    if (![stateRead, sourcesRead, claimsRead, reportRead].every(({ complete }) => complete)) {
      return issueResult("研究索引或报告未能在分页预算内完整读取");
    }
    const state = objectRecord(JSON.parse(stateRead.text));
    const sources = parseJsonLines(sourcesRead.text);
    const claims = parseJsonLines(claimsRead.text);
    const report = reportRead.text;
    if (!state || !sources.length || !claims.length || !report.trim()) {
      return issueResult("研究状态、来源、主张或报告为空或格式无效");
    }
    if (state.taskCycleId !== undefined && state.taskCycleId !== taskCycleId) {
      return issueResult("研究状态中的任务周期与当前任务不匹配");
    }
    if (sources.length > MAX_SOURCES || claims.length > MAX_CLAIMS) {
      return issueResult("研究索引超过单次核验上限");
    }

    const sourceById = new Map<string, Record<string, unknown>>();
    const sourceBodyById = new Map<string, string>();
    let totalSourceChars = 0;
    for (const source of sources) {
      context.signal?.throwIfAborted();
      if (Date.now() >= deadline) {
        addIssue("研究核验时间预算已用完");
        break;
      }
      const id = typeof source.sourceId === "string" ? source.sourceId.trim() : "";
      if (!id || sourceById.has(id)) {
        addIssue(`来源 ID 缺失或重复：${id}`);
        continue;
      }
      sourceById.set(id, source);
      if (!parseSourceUrl(source.url)) addIssue(`来源 ${id} 缺少有效 HTTP(S) URL`);
      const capture = objectRecord(source.capture);
      if (capture?.complete !== true) addIssue(`来源 ${id} 的捕获完整性未确认`);
      const fileRef = typeof source.fileRef === "string" ? source.fileRef.trim() : "";
      if (!fileRef) {
        addIssue(`来源 ${id} 缺少正文 fileRef`);
        continue;
      }
      const remaining = MAX_TOTAL_SOURCE_CHARS - totalSourceChars;
      if (remaining <= 0) {
        addIssue("研究来源正文超过总核验容量");
        break;
      }
      try {
        const body = await readText(
          service,
          { fileRef },
          context,
          deadline,
          Math.min(MAX_INDEX_CHARS, remaining),
        );
        totalSourceChars += body.text.length;
        if (!body.complete) addIssue(`来源 ${id} 正文过长，未能完整核验`);
        else sourceBodyById.set(id, body.text);
      } catch {
        addIssue(`来源 ${id} 的正文不可读`);
      }
    }

    const claimIds = new Set<string>();
    for (const claim of claims) {
      context.signal?.throwIfAborted();
      if (Date.now() >= deadline) {
        addIssue("研究核验时间预算已用完");
        break;
      }
      const claimId = typeof claim.claimId === "string" ? claim.claimId.trim() : "";
      if (!claimId || claimIds.has(claimId)) addIssue(`主张 ID 缺失或重复：${claimId}`);
      if (claimId) claimIds.add(claimId);
      const sourceId = typeof claim.sourceId === "string" ? claim.sourceId.trim() : "";
      if (!sourceById.has(sourceId)) {
        addIssue(`主张 ${claimId} 引用了不存在的来源 ${sourceId}`);
        continue;
      }
      const quote = typeof claim.quote === "string" ? claim.quote.trim() : "";
      if (!quote) {
        addIssue(`主张 ${claimId} 缺少原文片段`);
        continue;
      }
      if (quote.length > MAX_QUOTE_CHARS) {
        addIssue(`主张 ${claimId} 的引文超过 ${MAX_QUOTE_CHARS} 字符`);
        continue;
      }
      const sourceBody = sourceBodyById.get(sourceId);
      if (sourceBody === undefined || !sourceBody.includes(quote)) {
        addIssue(`主张 ${claimId} 的引文未能在来源定位`);
      }
      if (!report.includes(`[source:${sourceId}]`)) {
        addIssue(`报告缺少 [source:${sourceId}] 引用`);
      }
    }

    return {
      ok: issues.length === 0,
      verification: issues.length === 0 ? "verified" : "inconclusive",
      structuralOnly: true,
      sources: sources.length,
      claims: claims.length,
      issues,
      note: NOTE,
    };
  } catch (error) {
    if (context.signal?.aborted) throw error;
    return issueResult(error instanceof Error ? error.message : String(error));
  }
}
