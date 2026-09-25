export interface EmbeddedSourceMapSource {
  url: string;
  text: string;
}

export interface SourceMapReference {
  url: string;
  kind: "source" | "map";
}

export interface OriginalSourceLocation {
  url: string;
  line: number;
  column: number;
}

const MAX_SOURCES = 200;
const MAX_SOURCE_URL_LENGTH = 4_000;
const MAX_SECTION_DEPTH = 8;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function resolveSourceUrl(source: string, sourceRoot: string, mapUrl: string): string | undefined {
  if (source.length > MAX_SOURCE_URL_LENGTH) return undefined;
  try {
    const root = sourceRoot
      ? new URL(sourceRoot.endsWith("/") ? sourceRoot : `${sourceRoot}/`, mapUrl)
      : mapUrl;
    const resolved = new URL(source, root);
    if (resolved.username !== "" || resolved.password !== "") return undefined;
    if (
      !["http:", "https:", "webpack:", "webpack-internal:", "vite:", "rollup:", "parcel:"].includes(
        resolved.protocol,
      )
    ) {
      return undefined;
    }
    return resolved.href.length <= MAX_SOURCE_URL_LENGTH ? resolved.href : undefined;
  } catch {
    return undefined;
  }
}

function resolveHttpUrl(reference: string, baseUrl: string): string | undefined {
  try {
    const url = new URL(reference, baseUrl);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function collectSources(
  value: unknown,
  mapUrl: string,
  depth: number,
  output: EmbeddedSourceMapSource[],
): void {
  if (output.length >= MAX_SOURCES || depth > MAX_SECTION_DEPTH) return;
  const map = record(value);
  if (map?.version !== 3) return;

  if (Array.isArray(map.sections)) {
    for (const sectionValue of map.sections) {
      if (output.length >= MAX_SOURCES) break;
      const section = record(sectionValue);
      if (section?.url !== undefined) continue;
      collectSources(section?.map, mapUrl, depth + 1, output);
    }
    return;
  }

  if (!Array.isArray(map.sources) || !Array.isArray(map.sourcesContent)) return;
  const sourceRoot = typeof map.sourceRoot === "string" ? map.sourceRoot : "";
  for (let index = 0; index < map.sources.length && output.length < MAX_SOURCES; index += 1) {
    const source = map.sources[index];
    const text = map.sourcesContent[index];
    if (typeof source !== "string" || typeof text !== "string") continue;
    const url = resolveSourceUrl(source, sourceRoot, mapUrl);
    if (url !== undefined) output.push({ url, text });
  }
}

export function embeddedSourceMapSources(text: string, mapUrl: string): EmbeddedSourceMapSource[] {
  try {
    const parsed: unknown = JSON.parse(text);
    const output: EmbeddedSourceMapSource[] = [];
    collectSources(parsed, mapUrl, 0, output);
    return output;
  } catch {
    return [];
  }
}

export function sourceMapReferences(text: string, mapUrl: string): SourceMapReference[] {
  try {
    const parsed: unknown = JSON.parse(text);
    const references: SourceMapReference[] = [];
    const visit = (value: unknown, currentMapUrl: string, depth: number) => {
      if (references.length >= MAX_SOURCES || depth > MAX_SECTION_DEPTH) return;
      const map = record(value);
      if (map?.version !== 3) return;
      if (Array.isArray(map.sections)) {
        for (const sectionValue of map.sections) {
          if (references.length >= MAX_SOURCES) break;
          const section = record(sectionValue);
          if (typeof section?.url === "string") {
            const url = resolveHttpUrl(section.url, currentMapUrl);
            if (url !== undefined) references.push({ url, kind: "map" });
          } else if (section?.map !== undefined) {
            visit(section.map, currentMapUrl, depth + 1);
          }
        }
        return;
      }

      if (!Array.isArray(map.sources)) return;
      const contents = Array.isArray(map.sourcesContent) ? map.sourcesContent : [];
      const sourceRoot = typeof map.sourceRoot === "string" ? map.sourceRoot : "";
      for (
        let index = 0;
        index < map.sources.length && references.length < MAX_SOURCES;
        index += 1
      ) {
        if (typeof contents[index] === "string") continue;
        const source = map.sources[index];
        if (typeof source !== "string") continue;
        const url = resolveSourceUrl(source, sourceRoot, currentMapUrl);
        if (url !== undefined && /^https?:/iu.test(url)) references.push({ url, kind: "source" });
      }
    };
    visit(parsed, mapUrl, 0);
    return references;
  } catch {
    return [];
  }
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

interface IndexedSectionSelection {
  section: Record<string, unknown>;
  line: number;
  column: number;
}

function selectIndexedSection(
  map: Record<string, unknown>,
  line: number,
  column: number,
): IndexedSectionSelection | undefined {
  if (!Array.isArray(map.sections)) return undefined;
  const sections = map.sections
    .map((value) => record(value))
    .filter((value): value is Record<string, unknown> => value !== undefined)
    .sort((left, right) => {
      const leftOffset = record(left.offset);
      const rightOffset = record(right.offset);
      return (
        Number(leftOffset?.line ?? 0) - Number(rightOffset?.line ?? 0) ||
        Number(leftOffset?.column ?? 0) - Number(rightOffset?.column ?? 0)
      );
    });
  let selected: IndexedSectionSelection | undefined;
  for (const section of sections) {
    const offset = record(section.offset);
    const offsetLine = Number(offset?.line);
    const offsetColumn = Number(offset?.column);
    if (!Number.isInteger(offsetLine) || !Number.isInteger(offsetColumn)) continue;
    if (offsetLine > line || (offsetLine === line && offsetColumn > column)) break;
    selected = {
      section,
      line: line - offsetLine,
      column: line === offsetLine ? column - offsetColumn : column,
    };
  }
  return selected;
}

function decodeVlq(value: string, cursor: { index: number }): number | undefined {
  let decoded = 0;
  let shift = 0;
  let continuation = true;
  while (continuation) {
    const digit = BASE64.indexOf(value[cursor.index++] ?? "");
    if (digit < 0) return undefined;
    continuation = (digit & 32) !== 0;
    decoded += (digit & 31) * 2 ** shift;
    shift += 5;
    if (shift > 30) return undefined;
  }
  const negative = (decoded & 1) === 1;
  const magnitude = Math.floor(decoded / 2);
  return negative ? -magnitude : magnitude;
}

function mappingAt(
  map: Record<string, unknown>,
  line: number,
  column: number,
  mapUrl: string,
): OriginalSourceLocation | undefined {
  if (Array.isArray(map.sections)) {
    const selected = selectIndexedSection(map, line, column);
    const sectionMap = selected === undefined ? undefined : record(selected.section.map);
    return selected === undefined || sectionMap === undefined
      ? undefined
      : mappingAt(sectionMap, selected.line, selected.column, mapUrl);
  }

  if (
    map.version !== 3 ||
    !Array.isArray(map.sources) ||
    typeof map.mappings !== "string" ||
    line < 0 ||
    column < 0
  ) {
    return undefined;
  }
  const sourceRoot = typeof map.sourceRoot === "string" ? map.sourceRoot : "";
  const lines = map.mappings.split(";");
  if (line >= lines.length) return undefined;
  let sourceIndex = 0;
  let originalLine = 0;
  let originalColumn = 0;
  let match:
    | { generatedColumn: number; sourceIndex: number; line: number; column: number }
    | undefined;
  for (let generatedLine = 0; generatedLine <= line; generatedLine += 1) {
    let generatedColumn = 0;
    const segments = (lines[generatedLine] ?? "").split(",");
    for (const segment of segments) {
      if (segment === "") continue;
      const cursor = { index: 0 };
      const fields: number[] = [];
      while (cursor.index < segment.length && fields.length < 5) {
        const field = decodeVlq(segment, cursor);
        if (field === undefined) return undefined;
        fields.push(field);
      }
      if (cursor.index !== segment.length || (fields.length !== 1 && fields.length < 4)) {
        return undefined;
      }
      generatedColumn += fields[0] ?? 0;
      if (fields.length === 1) continue;
      sourceIndex += fields[1] ?? 0;
      originalLine += fields[2] ?? 0;
      originalColumn += fields[3] ?? 0;
      if (generatedLine !== line || generatedColumn > column) continue;
      match = { generatedColumn, sourceIndex, line: originalLine, column: originalColumn };
    }
  }
  if (match === undefined) return undefined;
  const source = map.sources[match.sourceIndex];
  if (typeof source !== "string") return undefined;
  const url = resolveSourceUrl(source, sourceRoot, mapUrl);
  return url === undefined ? undefined : { url, line: match.line + 1, column: match.column + 1 };
}

export function originalSourceLocation(
  text: string,
  mapUrl: string,
  generatedLine: number,
  generatedColumn: number,
): OriginalSourceLocation | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    const map = record(parsed);
    if (map === undefined) return undefined;
    return mappingAt(map, generatedLine - 1, generatedColumn - 1, mapUrl);
  } catch {
    return undefined;
  }
}

export async function resolveOriginalSourceLocation(
  text: string,
  mapUrl: string,
  generatedLine: number,
  generatedColumn: number,
  readMap: (url: string) => Promise<string | undefined>,
): Promise<OriginalSourceLocation | undefined> {
  const visited = new Set<string>();
  const visit = async (
    sourceText: string,
    sourceMapUrl: string,
    line: number,
    column: number,
    depth: number,
    identity = sourceMapUrl,
  ): Promise<OriginalSourceLocation | undefined> => {
    if (depth > MAX_SECTION_DEPTH || visited.has(identity)) return undefined;
    visited.add(identity);
    let map: Record<string, unknown> | undefined;
    try {
      map = record(JSON.parse(sourceText));
    } catch {
      return undefined;
    }
    if (map === undefined) return undefined;
    if (!Array.isArray(map.sections)) {
      return mappingAt(map, line - 1, column - 1, sourceMapUrl);
    }

    const selected = selectIndexedSection(map, line - 1, column - 1);
    if (selected === undefined) return undefined;
    const inlineMap = record(selected.section.map);
    if (inlineMap !== undefined) {
      return visit(
        JSON.stringify(inlineMap),
        sourceMapUrl,
        selected.line + 1,
        selected.column + 1,
        depth + 1,
        `${sourceMapUrl}#inline-${depth + 1}`,
      );
    }
    const sectionUrl = selected.section.url;
    if (typeof sectionUrl !== "string") return undefined;
    const childUrl = resolveHttpUrl(sectionUrl, sourceMapUrl);
    if (childUrl === undefined) return undefined;
    const childText = await readMap(childUrl);
    if (childText === undefined) return undefined;
    return visit(childText, childUrl, selected.line + 1, selected.column + 1, depth + 1);
  };
  return visit(text, mapUrl, generatedLine, generatedColumn, 0);
}
