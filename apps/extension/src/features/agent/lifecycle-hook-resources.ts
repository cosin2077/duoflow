const RESOURCE_MAX_BYTES = 512 * 1024;

export const LIFECYCLE_HOOK_STATIC_RESOURCES = Object.freeze({
  html2canvasPro: Object.freeze({
    path: "vendor/html2canvas-pro-2.3.9.min.js",
    sha256: "4a66f576c0f7da700f7d31f10cb7f7a75bf3513ada7f1b6dfbad017950ec0819",
  }),
});

export type LifecycleHookStaticResourceName = keyof typeof LIFECYCLE_HOOK_STATIC_RESOURCES;
export type LifecycleHookStaticResources = Partial<Record<LifecycleHookStaticResourceName, string>>;

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function loadLifecycleHookStaticResources(options: {
  getURL: (path: string) => string;
  fetchResource?: typeof fetch;
}): Promise<LifecycleHookStaticResources> {
  const resource = LIFECYCLE_HOOK_STATIC_RESOURCES.html2canvasPro;
  const fetchResource = options.fetchResource ?? fetch;
  const response = await fetchResource(options.getURL(resource.path));
  if (!response.ok) {
    throw new Error(`无法读取扩展内置资源 ${resource.path}: HTTP ${response.status}`);
  }
  const source = await response.text();
  const bytes = new TextEncoder().encode(source);
  if (bytes.byteLength < 1_000 || bytes.byteLength > RESOURCE_MAX_BYTES) {
    throw new Error(`扩展内置资源 ${resource.path} 大小异常`);
  }
  const digest = toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
  if (digest !== resource.sha256) {
    throw new Error(`扩展内置资源 ${resource.path} SHA-256 校验失败`);
  }
  return { html2canvasPro: source };
}
