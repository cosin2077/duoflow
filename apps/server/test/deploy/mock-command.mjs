import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [executable, ...args] = process.argv.slice(2);
const command = path.basename(executable);
const root = process.env.DEPLOY_TEST_ROOT;
const repo = path.join(root, "installed/source");
const log = path.join(root, "commands.jsonl");
fs.appendFileSync(log, `${JSON.stringify({ command, args, cwd: process.cwd() })}\n`);
const mapPaths = (text) =>
  text
    .replaceAll("/opt/web-assist-server", path.join(root, "installed"))
    .replaceAll("/etc/systemd/system", path.join(root, "units"))
    .replaceAll("/etc/web-assist", path.join(root, "etc-web-assist"))
    .replaceAll("/tmp/web-assist-env", path.join(root, "web-assist-env"))
    .replaceAll("/tmp/web-assist-auth", path.join(root, "web-assist-auth"))
    .replaceAll("/tmp/web-assist-unit", path.join(root, "web-assist-unit"))
    .replaceAll("/usr/bin/node", process.execPath);

if (command === "scp") {
  fs.copyFileSync(args[0], mapPaths(args[1].split(":").slice(1).join(":")));
} else if (command === "ssh") {
  if (process.env.DEPLOY_TEST_SSH_FAIL) process.exit(255);
  const script = mapPaths(fs.readFileSync(0, "utf8"));
  const remoteCommand = mapPaths(args.slice(1).join(" "));
  const result = spawnSync("/bin/bash", ["-c", remoteCommand], {
    input: script,
    encoding: "utf8",
    env: process.env,
  });
  if (result.error) throw result.error;
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  process.exit(result.status ?? 1);
} else if (command === "pnpm" || (command === "corepack" && args[0] === "pnpm")) {
  const pnpmArgs = command === "corepack" ? args.slice(1) : args;
  if (pnpmArgs.at(-1) === "build") {
    const directory = pnpmArgs.includes("@web-assist/server")
      ? path.join(repo, process.env.DEPLOY_TEST_SERVER_SUBDIR ?? "apps/server", "dist/config")
      : path.join(repo, "dist/config");
    fs.mkdirSync(directory, { recursive: true });
    // 复用应用的实际配置解析器，仅把项目目录指向无凭据的本地 fixture。
    fs.writeFileSync(
      path.join(directory, "config.js"),
      `import { loadConfig as load } from ${JSON.stringify(process.env.DEPLOY_TEST_CONFIG_URL)};\nexport const loadConfig = (args, env) => load(args, env, { projectDir: process.cwd() });\n`,
    );
  }
} else if (command === "node") {
  const result = spawnSync(process.execPath, args, {
    cwd: process.cwd(),
    encoding: "utf8",
    env: process.env,
  });
  process.stdout.write(result.stdout ?? "");
  process.stderr.write(result.stderr ?? "");
  process.exit(result.status ?? 1);
} else if (command === "install") {
  if (args.includes("-d")) {
    fs.mkdirSync(mapPaths(args.at(-1)), { recursive: true });
    process.exit(0);
  }
  const target = mapPaths(args.at(-1));
  const source = mapPaths(args.at(-2));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
  fs.chmodSync(target, Number.parseInt(args[args.indexOf("-m") + 1], 8));
} else if (command === "systemctl") {
  if (args[0] === "enable") fs.writeFileSync(path.join(root, "enabled"), "yes");
  if (args[0] === "status") {
    console.error("fixture systemctl status");
    if (process.env.DEPLOY_TEST_DIAGNOSTIC_FAIL_STATUS) process.exit(3);
  }
  if (args[0] === "restart") {
    const serverSubdir = process.env.DEPLOY_TEST_SERVER_SUBDIR ?? "apps/server";
    const serverDir = serverSubdir ? path.join(repo, serverSubdir) : repo;
    const { loadConfig } = await import(
      pathToFileURL(path.join(serverDir, "dist/config/config.js"))
    );
    const previousDirectory = process.cwd();
    process.chdir(serverDir);
    const config = loadConfig([], {});
    process.chdir(previousDirectory);
    fs.writeFileSync(path.join(root, "runtime-path"), config.basePath);
  }
} else if (command === "journalctl") {
  console.error("fixture journalctl output");
  if (process.env.DEPLOY_TEST_DIAGNOSTIC_FAIL_JOURNAL) process.exit(3);
} else if (command === "curl") {
  const transientFails = Number(process.env.DEPLOY_TEST_PROBE_TRANSIENT_FAILS ?? 0);
  if (transientFails > 0) {
    const countPath = path.join(root, "probe-count");
    const count = Number(fs.existsSync(countPath) ? fs.readFileSync(countPath, "utf8") : 0);
    if (count < transientFails) {
      fs.writeFileSync(countPath, String(count + 1));
      console.error(
        "curl: (7) Failed to connect to 127.0.0.1 port 8787 after 0 ms: Could not connect to server",
      );
      process.exit(7);
    }
  }
  if (process.env.DEPLOY_TEST_PROBE_STALL) {
    for (const flag of ["--connect-timeout", "--max-time"]) {
      const value = Number(args[args.indexOf(flag) + 1]);
      if (!args.includes(flag) || !(value > 0))
        fs.writeFileSync(path.join(root, "unbounded-probe"), "yes");
    }
    process.exit(28);
  }
  const base = fs.readFileSync(path.join(root, "runtime-path"), "utf8");
  process.exit(args.at(-1) === `http://127.0.0.1:8787${base}/api/health/ready` ? 0 : 22);
}
