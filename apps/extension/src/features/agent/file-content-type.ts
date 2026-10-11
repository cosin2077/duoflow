const types: Record<string, string> = {
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  json: "application/json",
  jsonl: "application/x-ndjson",
  ndjson: "application/x-ndjson",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  html: "text/html",
  htm: "text/html",
  js: "application/javascript",
  mjs: "application/javascript",
  css: "text/css",
  xml: "application/xml",
  yaml: "application/yaml",
  yml: "application/yaml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  pdf: "application/pdf",
};
export function fileContentType(path: string): string | undefined {
  return types[path.split(".").at(-1)?.toLowerCase() ?? ""];
}
export function validateFileText(content: Uint8Array, contentType: string) {
  const mime = contentType.split(";")[0]?.trim().toLowerCase();
  if (!["application/json", "application/x-ndjson", "application/jsonl"].includes(mime ?? ""))
    return;
  const text = new TextDecoder("utf-8", { fatal: true }).decode(content);
  if (mime === "application/json") JSON.parse(text);
  else {
    for (const line of text.split(/\r?\n/u)) {
      if (!line.trim()) continue;
      JSON.parse(line);
    }
  }
}
