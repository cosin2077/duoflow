import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { defineConfig } from "vite";

const directory = fileURLToPath(new URL(".", import.meta.url));
const execute = promisify(execFile);

export default defineConfig({
  root: resolve(directory, ".pages"),
  publicDir: resolve(directory, "public"),
  plugins: [
    {
      name: "website-pages",
      configureServer(server) {
        const source = resolve(directory, "src");
        server.watcher.add(source);
        let generation = Promise.resolve();
        server.watcher.on("change", (filename) => {
          if (!filename.startsWith(`${source}/`)) return;
          generation = generation
            .then(async () => {
              await execute(process.execPath, [
                "--experimental-strip-types",
                resolve(source, "generate.ts"),
              ]);
              server.ws.send({ type: "full-reload" });
            })
            .catch((error: unknown) => {
              server.config.logger.error(
                error instanceof Error ? error.message : "Page generation failed",
              );
            });
        });
      },
    },
  ],
  server: { port: 4321, strictPort: true },
  preview: { port: 4321, strictPort: true },
  build: {
    outDir: resolve(directory, "dist"),
    emptyOutDir: true,
    rollupOptions: {
      input: Object.fromEntries(
        ["", "en", "install", "en/install", "privacy", "en/privacy", "tos", "404"].map((page) => [
          page || "home",
          resolve(directory, ".pages", page, "index.html"),
        ]),
      ),
    },
  },
});
