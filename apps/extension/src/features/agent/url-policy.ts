import { domainError } from "@duoflow/contracts";

function parseIpv4(hostname: string): number[] | undefined {
  const parts = hostname.split(".");
  if (parts.length !== 4) return undefined;
  const octets = parts.map(Number);
  return octets.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)
    ? octets
    : undefined;
}

function isSpecialIpv4([first = -1, second = -1, third = -1]: number[]): boolean {
  return (
    first === 0 ||
    first === 10 ||
    (first === 100 && second >= 64 && second <= 127) ||
    first === 127 ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 0 && third === 0) ||
    (first === 192 && second === 0 && third === 2) ||
    (first === 192 && second === 88 && third === 99) ||
    (first === 192 && second === 168) ||
    (first === 198 && (second === 18 || second === 19)) ||
    (first === 198 && second === 51 && third === 100) ||
    (first === 203 && second === 0 && third === 113) ||
    first >= 224
  );
}

function parseIpv6(hostname: string): number[] | undefined {
  const input = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!input.includes(":")) return undefined;
  const halves = input.split("::");
  if (halves.length > 2) return undefined;
  const parseHalf = (half: string) => {
    if (!half) return [];
    const groups = half.split(":");
    if (groups.some((group) => !/^[\da-f]{1,4}$/u.test(group))) return undefined;
    return groups.map((group) => Number.parseInt(group, 16));
  };
  const left = parseHalf(halves[0] ?? "");
  const right = parseHalf(halves[1] ?? "");
  if (!left || !right) return undefined;
  if (halves.length === 1) return left.length === 8 ? left : undefined;
  const omitted = 8 - left.length - right.length;
  return omitted >= 1 ? [...left, ...Array<number>(omitted).fill(0), ...right] : undefined;
}

function isSpecialIpv6(parts: number[]): boolean {
  const first = parts.at(0) ?? -1;
  const second = parts.at(1) ?? -1;
  const firstSixAreZero = parts.slice(0, 6).every((part) => part === 0);
  const ipv4Mapped = parts.slice(0, 5).every((part) => part === 0) && parts[5] === 0xffff;
  return (
    firstSixAreZero ||
    ipv4Mapped ||
    (first === 0x64 && second === 0xff9b) ||
    (first === 0x100 && second === 0) ||
    (first === 0x2001 && (second & 0xfe00) === 0) ||
    first === 0x2002 ||
    (first === 0x3fff && (second & 0xf000) === 0) ||
    (first & 0xfe00) === 0xfc00 ||
    (first & 0xffc0) === 0xfe80 ||
    (first & 0xffc0) === 0xfec0 ||
    (first & 0xff00) === 0xff00
  );
}

export function assertHttpUrl(input: string): URL {
  const url = new URL(input);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw domainError(
      "PERMISSION_DENIED",
      "Only HTTP(S) URLs without embedded credentials are allowed",
    );
  }
  return url;
}

export function isPrivateOrLocalUrl(input: string | URL): boolean {
  let url: URL;
  try {
    url = input instanceof URL ? input : new URL(input);
  } catch {
    return false;
  }
  const hostname = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/u, "");
  const ipv4 = parseIpv4(hostname);
  const ipv6 = parseIpv6(hostname);
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    (ipv4 !== undefined && isSpecialIpv4(ipv4)) ||
    (ipv6 !== undefined && isSpecialIpv6(ipv6))
  );
}

export function assertPublicUrl(input: string): URL {
  const url = assertHttpUrl(input);
  if (isPrivateOrLocalUrl(url)) {
    throw domainError("PERMISSION_DENIED", "Local and private network URLs are not allowed");
  }
  return url;
}

export function assertBrowserFetchUrl(input: string, options: { allowLocal?: boolean } = {}): URL {
  return options.allowLocal === true ? assertHttpUrl(input) : assertPublicUrl(input);
}

export async function fetchPublicUrl(
  fetcher: typeof fetch,
  input: string | URL,
  init: Omit<RequestInit, "redirect"> = {},
): Promise<{ response: Response; url: URL }> {
  const url = assertPublicUrl(input.toString());
  return fetchValidatedUrl(fetcher, url, init, false);
}

export async function fetchBrowserPublicUrl(
  fetcher: typeof fetch,
  input: string | URL,
  init: Omit<RequestInit, "redirect"> = {},
  options: { allowLocal?: boolean } = {},
): Promise<{ response: Response; url: URL }> {
  const allowLocal = options.allowLocal === true;
  const url = assertBrowserFetchUrl(input.toString(), { allowLocal });
  return fetchValidatedUrl(fetcher, url, init, allowLocal);
}

async function fetchValidatedUrl(
  fetcher: typeof fetch,
  url: URL,
  init: Omit<RequestInit, "redirect">,
  allowLocal: boolean,
): Promise<{ response: Response; url: URL }> {
  const response = await fetcher(url, { ...init, redirect: "follow" });
  if (response.url) {
    try {
      const finalUrl = allowLocal ? assertHttpUrl(response.url) : assertPublicUrl(response.url);
      return { response, url: finalUrl };
    } catch (error) {
      void response.body?.cancel().catch(() => undefined);
      throw error;
    }
  }
  return { response, url };
}
