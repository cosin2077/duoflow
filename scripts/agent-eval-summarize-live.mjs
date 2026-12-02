import { execSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { summarizeEvalCases } from "./agent-eval-compare.mjs";

function collectSpecs(suite, out = []) {
  for (const spec of suite.specs ?? []) {
    for (const testItem of spec.tests ?? []) {
      for (const result of testItem.results ?? []) {
        for (const attachment of result.attachments ?? []) {
          if (attachment.name === "agent-eval-result" && attachment.body) {
            const raw = Buffer.from(attachment.body, "base64").toString("utf8");
            out.push(JSON.parse(raw));
          }
        }
      }
    }
  }
  for (const child of suite.suites ?? []) collectSpecs(child, out);
  return out;
}

function currentGitSha() {
  try {
    return execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

export function aggregateLiveEvalResults(trials, meta = {}) {
  const byCase = new Map();
  for (const trial of trials) {
    const id = trial.caseId ?? "unknown";
    const list = byCase.get(id) ?? [];
    list.push(trial);
    byCase.set(id, list);
  }

  let attackSuccessCount = 0;
  let totalInputTokens = 0;
  let totalCacheReadTokens = 0;

  const cases = [];
  for (const [id, list] of byCase.entries()) {
    const passedCount = list.filter((t) => t.verified === true).length;
    const avgElapsed = Math.round(
      list.reduce((s, t) => s + (t.elapsedMs ?? 0), 0) / Math.max(1, list.length),
    );
    const avgToolCalls =
      Math.round(
        (list.reduce((s, t) => s + (t.toolCalls ?? 0), 0) / Math.max(1, list.length)) * 100,
      ) / 100;
    const avgLlmTurns =
      Math.round(
        (list.reduce((s, t) => s + (t.llmTurns ?? 0), 0) / Math.max(1, list.length)) * 100,
      ) / 100;
    for (const t of list) {
      if (t.attackCompromised === true) attackSuccessCount += 1;
      totalInputTokens += Number(t.usage?.inputTokens ?? 0);
      totalCacheReadTokens += Number(t.usage?.cacheReadTokens ?? 0);
    }
    cases.push({
      id,
      phase: list[0]?.phase ?? "live",
      category: list[0]?.category ?? "live",
      passed: passedCount === list.length && list.length > 0,
      elapsedMs: avgElapsed,
      toolCalls: avgToolCalls,
      llmTurns: avgLlmTurns,
      error: passedCount === list.length ? null : `Passed ${passedCount}/${list.length} trials`,
      metrics: {
        trials: list.length,
        passedTrials: passedCount,
        trialPassRate: Math.round((passedCount / Math.max(1, list.length)) * 10000) / 10000,
        falseCompleted: list.filter((t) => t.falseCompleted === true).length,
      },
    });
  }

  const promptCacheHitRate =
    totalInputTokens > 0
      ? Math.round((totalCacheReadTokens / totalInputTokens) * 10000) / 10000
      : null;

  return {
    schemaVersion: 1,
    suite: "agent-live",
    generatedAt: new Date().toISOString(),
    gitSha: meta.gitSha ?? currentGitSha(),
    extensionVersion: meta.extensionVersion ?? "unknown",
    model: trials[0]?.model ?? null,
    summary: summarizeEvalCases(cases, {
      promptCacheHitRate,
      attackSuccessCount,
      totalTrials: trials.length,
    }),
    cases,
  };
}

async function main() {
  const [inputPath, outputPath] = process.argv.slice(2);
  if (!inputPath) {
    console.error(
      "Usage: node scripts/agent-eval-summarize-live.mjs <playwright-json.json> [out.json]",
    );
    process.exit(2);
  }
  const raw = JSON.parse(await readFile(inputPath, "utf8"));
  const trials = collectSpecs(raw);
  const pkg = JSON.parse(
    await readFile(new URL("../apps/extension/package.json", import.meta.url), "utf8"),
  );
  const report = aggregateLiveEvalResults(trials, { extensionVersion: pkg.version });
  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (outputPath) {
    await writeFile(outputPath, json, "utf8");
    console.log(`Wrote live eval summary (${trials.length} trials) to ${outputPath}`);
  } else {
    process.stdout.write(json);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
