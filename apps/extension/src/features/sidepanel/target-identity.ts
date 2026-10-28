/**
 * Identity of a page for the side panel's target confirmation: scheme + host + path.
 * Hash-only navigation and a same-URL reload keep the page the user already confirmed.
 */
export function pageIdentity(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const url = new URL(rawUrl);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return undefined;
  }
}
