import {
  domainError,
  type PageSourceKind,
  type PageSourceOrigin,
  type PageSourceOriginalLocation,
  type PageSourceReadRequest,
  type PageSourceReadResult,
  type PageSourceResource,
  PageSourceResourceSchema,
  type PageSourceSearchHit,
  type PageSourceSearchQuery,
  PageSourceSearchQuerySchema,
} from "@web-assist/contracts";
import type { WebAssistDatabase } from "../../platform/storage/database";
import type { ArtifactService } from "../artifacts/service";
import {
  embeddedSourceMapSources,
  resolveOriginalSourceLocation,
  sourceMapReferences,
} from "./source-map";

const DEFAULT_ARTIFACT_THRESHOLD = 128 * 1024;
const DEFAULT_INDEX_LIMIT = 2_000_000;
const SNIPPET_LIMIT = 2_048;
/** Upper bound on the pattern text itself; nothing legitimate needs a longer expression. */
const MAX_PATTERN_LENGTH = 512;
/** Wall-clock budget for one regex search, checked between lines so a slow pattern cannot hang. */
const REGEX_BUDGET_MS = 2_000;
/**
 * Reject nested quantifiers such as (a+)+ or (a|a)* — the shapes that backtrack catastrophically
 * on a minified 2 MB bundle. This is a cheap syntactic guard, not a full ReDoS analysis, so the
 * time budget below is what actually bounds the worst case.
 */
const NESTED_QUANTIFIER = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)\s*[+*{]/u;

function compileSearchPattern(text: string): RegExp {
  if (text.length > MAX_PATTERN_LENGTH || NESTED_QUANTIFIER.test(text)) {
    throw domainError(
      "INVALID_MESSAGE",
      "Source search regular expression is too complex; use a literal search instead",
    );
  }
  try {
    return new RegExp(text, "iu");
  } catch {
    throw domainError("INVALID_MESSAGE", "Invalid source search regular expression");
  }
}

export interface PageSourceCandidate {
  tabId: number;
  documentId: string;
  kind: PageSourceKind;
  source: PageSourceOrigin;
  url: string;
  mimeType: string;
  text?: string;
  sourceMapUrl?: string;
  unavailableReason?: string;
  redacted: boolean;
}

interface PageSourceIndexerOptions {
  artifactThreshold?: number;
  indexLimit?: number;
  now?: () => number;
}

function bytes(value: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(value) as Uint8Array<ArrayBuffer>;
}

function clipToBytes(value: string, limit: number): string {
  const encoded = bytes(value);
  if (encoded.byteLength <= limit) return value;
  let cut = limit;
  // Walk back off continuation bytes so the slice ends on a code point boundary and never
  // decodes into a replacement character.
  while (cut > 0 && ((encoded[cut] ?? 0) & 0b1100_0000) === 0b1000_0000) cut -= 1;
  return new TextDecoder().decode(encoded.subarray(0, cut));
}

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function sourceName(url: string, kind: PageSourceKind): string {
  try {
    const name = new URL(url).pathname.split("/").filter(Boolean).at(-1);
    return (name || `${kind}.txt`).slice(0, 255);
  } catch {
    return `${kind}.txt`;
  }
}

export class PageSourceIndexer {
  private readonly artifactThreshold: number;
  private readonly indexLimit: number;
  private readonly now: () => number;

  constructor(
    private readonly database: WebAssistDatabase,
    private readonly artifacts: Pick<ArtifactService, "create" | "discard" | "get">,
    options: PageSourceIndexerOptions = {},
  ) {
    this.artifactThreshold = options.artifactThreshold ?? DEFAULT_ARTIFACT_THRESHOLD;
    this.indexLimit = options.indexLimit ?? DEFAULT_INDEX_LIMIT;
    this.now = options.now ?? Date.now;
  }

  async store(input: PageSourceCandidate, signal?: AbortSignal): Promise<PageSourceResource> {
    signal?.throwIfAborted();
    if (input.text === undefined) {
      const unavailable = PageSourceResourceSchema.parse({
        id: `source_${crypto.randomUUID()}`,
        tabId: input.tabId,
        documentId: input.documentId,
        kind: input.kind,
        source: input.source,
        url: input.url,
        mimeType: input.mimeType,
        size: 0,
        capturedAt: this.now(),
        availability: "unavailable",
        unavailableReason: input.unavailableReason ?? "content_unavailable",
        redacted: input.redacted,
        truncated: false,
      });
      return this.database.transaction("rw", this.database.pageSourceResources, async () => {
        signal?.throwIfAborted();
        await this.database.pageSourceResources.put(unavailable);
        signal?.throwIfAborted();
        return unavailable;
      });
    }

    const contentBytes = bytes(input.text);
    signal?.throwIfAborted();
    const sha256 = toHex(await crypto.subtle.digest("SHA-256", contentBytes));
    let artifact: Awaited<ReturnType<ArtifactService["create"]>> | undefined;
    try {
      artifact =
        contentBytes.byteLength > this.artifactThreshold
          ? await this.artifacts.create(
              {
                kind: "source",
                mimeType: input.mimeType,
                name: sourceName(input.url, input.kind),
                blob: new Blob([contentBytes], { type: input.mimeType }),
              },
              signal,
            )
          : undefined;
      signal?.throwIfAborted();
      const indexedText = input.text.slice(0, this.indexLimit);
      const resource = PageSourceResourceSchema.parse({
        id: `source_${crypto.randomUUID()}`,
        tabId: input.tabId,
        documentId: input.documentId,
        kind: input.kind,
        source: input.source,
        url: input.url,
        mimeType: input.mimeType,
        size: contentBytes.byteLength,
        sha256,
        ...(input.sourceMapUrl === undefined ? {} : { sourceMapUrl: input.sourceMapUrl }),
        ...(artifact === undefined ? {} : { artifactId: artifact.id }),
        capturedAt: this.now(),
        availability: "available",
        redacted: input.redacted,
        truncated: indexedText.length < input.text.length,
      });
      await this.database.transaction(
        "rw",
        this.database.pageSourceResources,
        this.database.pageSourceIndexes,
        async () => {
          signal?.throwIfAborted();
          await this.database.pageSourceResources.put(resource);
          await this.database.pageSourceIndexes.put({
            resourceId: resource.id,
            tabId: resource.tabId,
            documentId: resource.documentId,
            text: indexedText,
          });
          signal?.throwIfAborted();
        },
      );
      return resource;
    } catch (error) {
      if (artifact !== undefined) await this.artifacts.discard(artifact.id);
      throw error;
    }
  }

  async list(input: { tabId: number; documentId?: string }): Promise<PageSourceResource[]> {
    const resources = await this.database.pageSourceResources
      .where("tabId")
      .equals(input.tabId)
      .toArray();
    return resources
      .filter(({ documentId }) => input.documentId === undefined || documentId === input.documentId)
      .sort((left, right) => right.capturedAt - left.capturedAt)
      .map((resource) => PageSourceResourceSchema.parse(resource));
  }

  async search(input: PageSourceSearchQuery): Promise<PageSourceSearchHit[]> {
    const query = PageSourceSearchQuerySchema.parse(input);
    const allResources = await this.list({
      tabId: query.tabId,
      ...(query.documentId ? { documentId: query.documentId } : {}),
    });
    const resources = allResources
      .filter(({ availability }) => availability === "available")
      .filter(({ kind }) => query.kinds === undefined || query.kinds.includes(kind))
      .filter(
        ({ url }) =>
          query.url === undefined ||
          url.toLocaleLowerCase().includes(query.url.toLocaleLowerCase()),
      )
      .filter(({ size }) => query.maxSize === undefined || size <= query.maxSize);
    const matcher = query.text && query.regex ? compileSearchPattern(query.text) : undefined;
    // The budget is per search call, not per resource: one pathological line must not be able to
    // starve every later resource, and one shared deadline is what keeps the MV3 worker responsive.
    const deadline = matcher ? Date.now() + REGEX_BUDGET_MS : Number.POSITIVE_INFINITY;
    const hits: PageSourceSearchHit[] = [];
    for (const resource of resources) {
      const index = await this.database.pageSourceIndexes.get(resource.id);
      if (!index) continue;
      const lines = index.text.split("\n");
      for (let offset = 0; offset < lines.length; offset += 1) {
        const line = lines[offset] ?? "";
        // A single exec answers both "does this line match" and "where": the pattern is compiled
        // without /g or /y, so lastIndex never participates and testing twice only doubled the work.
        let matchedTextIndex = -1;
        if (query.text === undefined) {
          if (offset !== 0) continue;
        } else if (matcher) {
          if (Date.now() > deadline) {
            throw domainError(
              "INVALID_MESSAGE",
              "Source search regular expression exceeded its time budget; use a literal search",
            );
          }
          const match = matcher.exec(line);
          if (!match) continue;
          matchedTextIndex = match.index;
        } else {
          matchedTextIndex = line.toLocaleLowerCase().indexOf(query.text.toLocaleLowerCase());
          if (matchedTextIndex < 0) continue;
        }
        const generatedColumn = matchedTextIndex >= 0 ? matchedTextIndex + 1 : 1;
        const originalLocation = resource.sourceMapUrl
          ? await this.resolveSourceMapLocation({
              resourceId: resource.id,
              generatedLine: offset + 1,
              generatedColumn,
            })
          : undefined;
        hits.push({
          resourceId: resource.id,
          kind: resource.kind,
          url: resource.url,
          line: offset + 1,
          snippet: line.slice(0, SNIPPET_LIMIT),
          ...(resource.artifactId === undefined ? {} : { artifactId: resource.artifactId }),
          ...(originalLocation === undefined ? {} : { originalLocation }),
        });
        if (hits.length >= query.limit) return hits;
      }
    }
    return hits;
  }

  async read(input: PageSourceReadRequest): Promise<PageSourceReadResult> {
    const resourceInput = await this.database.pageSourceResources.get(input.resourceId);
    if (!resourceInput) throw domainError("NOT_FOUND", "Page source resource not found");
    const resource = PageSourceResourceSchema.parse(resourceInput);
    if (resource.availability !== "available") {
      throw domainError("NOT_FOUND", `Page source is unavailable: ${resource.unavailableReason}`);
    }
    let text = (await this.database.pageSourceIndexes.get(resource.id))?.text ?? "";
    if (resource.truncated && resource.artifactId) {
      const artifact = await this.artifacts.get(resource.artifactId);
      if (artifact) text = await artifact.blob.text();
    }
    const startLine = input.startLine ?? 1;
    const lineCount = input.lineCount ?? 100;
    const maxBytes = input.maxBytes ?? 16 * 1024;
    const allLines = text.split("\n");
    const selected: string[] = [];
    let used = 0;
    let truncated = false;
    for (const line of allLines.slice(startLine - 1, startLine - 1 + lineCount)) {
      const separator = selected.length === 0 ? 0 : 1;
      const addition = bytes(line).byteLength + separator;
      if (used + addition <= maxBytes) {
        selected.push(line);
        used += addition;
        continue;
      }
      // A minified bundle is one enormous line: refusing it would leave the tool with nothing to
      // return, so the first line is clipped to the budget and flagged instead of passed through.
      if (selected.length === 0) {
        selected.push(clipToBytes(line, maxBytes));
        truncated = true;
      }
      break;
    }
    const endLine = Math.max(startLine, startLine + selected.length - 1);
    return {
      resource,
      startLine,
      endLine,
      text: selected.join("\n"),
      // A clipped line still holds content the caller has not seen, so it must not look like the
      // end of the file: both signals report the window as incomplete.
      hasMore: truncated || endLine < allLines.length,
      ...(truncated ? { truncated: true } : {}),
    };
  }

  async resolveSourceMapLocation(input: {
    resourceId: string;
    generatedLine: number;
    generatedColumn: number;
  }): Promise<PageSourceOriginalLocation | undefined> {
    const generatedInput = await this.database.pageSourceResources.get(input.resourceId);
    if (!generatedInput) throw domainError("NOT_FOUND", "Page source resource not found");
    const generated = PageSourceResourceSchema.parse(generatedInput);
    if (
      generated.availability !== "available" ||
      generated.sourceMapUrl === undefined ||
      (generated.kind !== "script" && generated.kind !== "stylesheet")
    ) {
      return undefined;
    }
    const resources = await this.list({ tabId: generated.tabId, documentId: generated.documentId });
    const readMap = async (url: string) => {
      const resource = resources.find(
        (candidate) =>
          candidate.kind === "source-map" &&
          candidate.url === url &&
          candidate.availability === "available",
      );
      if (!resource) return undefined;
      return (await this.database.pageSourceIndexes.get(resource.id))?.text;
    };
    const rootMap = resources.find(
      (resource) => resource.kind === "source-map" && resource.url === generated.sourceMapUrl,
    );
    if (rootMap?.availability !== "available") return undefined;
    const rootText = await readMap(generated.sourceMapUrl);
    if (rootText === undefined) return undefined;
    const mappedSources = new Set([
      ...embeddedSourceMapSources(rootText, generated.sourceMapUrl).map(({ url }) => url),
      ...sourceMapReferences(rootText, generated.sourceMapUrl)
        .filter(({ kind }) => kind === "source")
        .map(({ url }) => url),
    ]);
    if (mappedSources.has(generated.url)) return undefined;
    return resolveOriginalSourceLocation(
      rootText,
      generated.sourceMapUrl,
      input.generatedLine,
      input.generatedColumn,
      readMap,
    );
  }
}
