const MAX_SOURCE_MAP_BYTES = 16 * 1024 * 1024;

export type SourceMapFetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export async function fetchSameOriginSourceMap(
  mapUrl: string,
  sourceUrl: string,
  signal: AbortSignal | undefined,
  fetcher: SourceMapFetcher = fetch,
): Promise<string> {
  const map = new URL(mapUrl);
  const source = new URL(sourceUrl);
  if (
    !["http:", "https:"].includes(map.protocol) ||
    !["http:", "https:"].includes(source.protocol) ||
    map.username !== "" ||
    map.password !== "" ||
    map.origin !== source.origin
  ) {
    throw new Error("source_map_not_same_origin");
  }

  const response = await fetcher(map.href, {
    cache: "no-store",
    credentials: "omit",
    mode: "cors",
    redirect: "error",
    referrer: "",
    referrerPolicy: "no-referrer",
    ...(signal === undefined ? {} : { signal }),
  });
  if (!response.ok) throw new Error(`source_map_http_${response.status}`);
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_SOURCE_MAP_BYTES) {
    await response.body?.cancel();
    throw new Error("resource_too_large");
  }

  if (response.body === null) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > MAX_SOURCE_MAP_BYTES) {
      throw new Error("resource_too_large");
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_SOURCE_MAP_BYTES) {
        await reader.cancel();
        throw new Error("resource_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}
