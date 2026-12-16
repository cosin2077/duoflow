import { createReadStream } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, gzipSync } from "node:zlib";

function argument(name, fallback) {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1];
}
const host = argument("--host", "127.0.0.1");
if (host !== "127.0.0.1" && host !== "::1")
  throw new Error(
    "Website server binds to loopback only. Use the existing reverse proxy for public access.",
  );
const port = Number(argument("--port", process.env.WA_SITE_PORT ?? "8790"));
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid website port.");
const root = await realpath(
  resolve(process.env.WA_SITE_ROOT ?? fileURLToPath(new URL("../dist/", import.meta.url))),
);
const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
await stat(resolve(root, "index.html"));

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".zip": "application/zip",
};
const pages = new Set([
  "/",
  "/en/",
  "/install/",
  "/en/install/",
  "/privacy/",
  "/en/privacy/",
  "/tos/",
  "/404/",
]);
const aliases = new Map([
  ["/favicon.svg", "/duoflow-logo.svg"],
  ["/privacy.html", "/privacy/"],
  ["/tos.html", "/tos/"],
  ["/terms", "/tos/"],
  ["/terms/", "/tos/"],
  ["/index.html", "/"],
]);
const securityHeaders = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

const compressibleExts = new Set([".html", ".css", ".js", ".json", ".svg", ".txt", ".xml"]);

async function sendFile(req, res, filename, statusCode = 200) {
  const file = await realpath(resolve(root, filename));
  const withinRoot = relative(root, file);
  if (withinRoot.startsWith(`..${sep}`) || withinRoot === ".." || isAbsolute(withinRoot))
    throw new Error("Invalid static file path.");
  const metadata = await stat(file);
  if (!metadata.isFile()) throw new Error("Invalid static file.");
  const ext = extname(file);
  const acceptEncoding = String(req.headers["accept-encoding"] ?? "");
  const encoding =
    compressibleExts.has(ext) && metadata.size >= 512
      ? /\bbr\b/i.test(acceptEncoding)
        ? "br"
        : /\bgzip\b/i.test(acceptEncoding)
          ? "gzip"
          : null
      : null;
  const etag = `W/"${metadata.size}-${Math.floor(metadata.mtimeMs)}${encoding ? `-${encoding}` : ""}"`;
  const headers = {
    ...securityHeaders,
    "Content-Type": contentTypes[ext] ?? "application/octet-stream",
    "Cache-Control": filename.startsWith("assets/")
      ? "public, max-age=31536000, immutable, no-transform"
      : "no-cache, no-transform",
    ETag: etag,
  };
  if (compressibleExts.has(ext)) headers.Vary = "Accept-Encoding";
  if (statusCode === 200 && req.headers["if-none-match"] === etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  if (ext === ".zip")
    headers["Content-Disposition"] = `attachment; filename="${filename.split("/").pop()}"`;
  if (encoding) {
    const raw = await readFile(file);
    const body = encoding === "br" ? brotliCompressSync(raw) : gzipSync(raw);
    headers["Content-Encoding"] = encoding;
    res.writeHead(statusCode, { ...headers, "Content-Length": body.byteLength });
    res.end(req.method === "HEAD" ? undefined : body);
    return;
  }
  res.writeHead(statusCode, { ...headers, "Content-Length": metadata.size });
  if (req.method === "HEAD") res.end();
  else await pipeline(createReadStream(file), res);
}

const server = createServer(async (req, res) => {
  try {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, {
        ...securityHeaders,
        Allow: "GET, HEAD",
        "Content-Type": "text/plain; charset=utf-8",
      });
      res.end("Method Not Allowed");
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = url.pathname;
    if (pathname === "/health" || pathname === "/healthz") {
      const body = JSON.stringify({
        ok: true,
        name: "duoflow-site",
        status: "live",
        version: pkg.version,
      });
      res.writeHead(200, {
        ...securityHeaders,
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Length": Buffer.byteLength(body),
      });
      res.end(req.method === "HEAD" ? undefined : body);
      return;
    }
    const canonical =
      aliases.get(pathname) ??
      (!pathname.endsWith("/") && pages.has(`${pathname}/`) ? `${pathname}/` : undefined);
    if (canonical) {
      res.writeHead(308, {
        ...securityHeaders,
        Location: `${canonical}${url.search}`,
        "Cache-Control": "no-cache",
      });
      res.end();
      return;
    }
    if (pages.has(pathname)) {
      await sendFile(req, res, `${pathname.slice(1)}index.html`, pathname === "/404/" ? 404 : 200);
      return;
    }
    if (
      /^\/(assets|fonts|downloads)\/[a-zA-Z0-9._-]+\.(css|js|woff2|txt|zip|json|jpg|png|svg)$/.test(
        pathname,
      ) ||
      /^\/(favicon\.svg|duoflow-logo\.(png|svg)|og-image\.(png|svg)|robots\.txt|sitemap\.xml)$/.test(
        pathname,
      )
    ) {
      try {
        await sendFile(req, res, pathname.slice(1));
        return;
      } catch (error) {
        if (!(error instanceof Error) || error.code !== "ENOENT") throw error;
      }
    }
    await sendFile(req, res, "404/index.html", 404);
  } catch (error) {
    if (res.headersSent) {
      if (!res.destroyed) res.destroy();
      return;
    }
    console.error(
      "Website request failed:",
      error instanceof Error ? error.message : "unknown error",
    );
    res.writeHead(500, { ...securityHeaders, "Content-Type": "text/plain; charset=utf-8" });
    res.end("Internal Server Error");
  }
});
server.requestTimeout = 30_000;
server.headersTimeout = 15_000;
server.listen(port, host, () =>
  console.log(`DuoFlow website v${pkg.version}: http://${host}:${port}`),
);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
