import fastifySwagger from "@fastify/swagger";
import scalarApiReference from "@scalar/fastify-api-reference";
import type { FastifyInstance } from "fastify";
import { jsonSchemaTransform } from "fastify-type-provider-zod";
import { WEB_ASSIST_LOGO_DATA_URL } from "../branding/logo.js";
import { SERVER_VERSION } from "../version.js";

export async function registerOpenApiGenerator(app: FastifyInstance): Promise<void> {
  await app.register(fastifySwagger, {
    mode: "dynamic",
    transform: jsonSchemaTransform,
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "Web Assist Server",
        description: "Web Assist 同步、工具与 Remote Control 服务",
        version: SERVER_VERSION,
      },
      components: {
        securitySchemes: {
          bearerAuth: { type: "http", scheme: "bearer" },
          basicAuth: { type: "http", scheme: "basic" },
        },
      },
      security: [{ bearerAuth: [] }, { basicAuth: [] }],
    },
  });
}

export async function registerOpenApiRoutes(app: FastifyInstance, apiMount: string): Promise<void> {
  app.get(`${apiMount}/openapi.json`, { schema: { hide: true } }, async () => app.swagger());
  const routePrefix = `${apiMount}/docs` as `/${string}`;
  app.addHook("onSend", async (request, _reply, payload) => {
    if (
      request.routeOptions.url !== `${routePrefix}/` ||
      typeof payload !== "string" ||
      !payload.startsWith("<!doctype html>")
    )
      return payload;
    return payload
      .replace(
        "</head>",
        `<link rel="icon" type="image/png" href="${WEB_ASSIST_LOGO_DATA_URL}"></head>`,
      )
      .replace(
        "<body>",
        `<body><header class="wa-server-brand"><img src="${WEB_ASSIST_LOGO_DATA_URL}" alt="" width="40" height="40"><strong>Web Assist Server</strong></header>`,
      );
  });
  await app.register(scalarApiReference, {
    routePrefix,
    configuration: {
      title: "Web Assist Server",
      pageTitle: "Web Assist Server · API 文档",
      favicon: WEB_ASSIST_LOGO_DATA_URL,
      customCss:
        ".wa-server-brand{height:64px;box-sizing:border-box;display:flex;align-items:center;gap:12px;padding:12px 24px;font:16px system-ui,sans-serif;border-bottom:1px solid var(--scalar-border-color,#e2e4ee);background:var(--scalar-background-1,#fdfdff);color:var(--scalar-color-1,#202439)}.wa-server-brand img{display:block;object-fit:contain;border-radius:10px}.dark-mode .wa-server-brand{background:var(--scalar-background-1,#222534);color:var(--scalar-color-1,#f1f2f7);border-color:var(--scalar-border-color,#393d4f)}@media(prefers-color-scheme:dark){body:not(.light-mode) .wa-server-brand{background:var(--scalar-background-1,#222534);color:var(--scalar-color-1,#f1f2f7);border-color:var(--scalar-border-color,#393d4f)}}",
      url: `${apiMount}/openapi.json`,
    },
    logLevel: "silent",
  });
}
