"""Run one pointer mutation in this isolated checkout, then restore and verify it.

Usage: python3 docs/reviews/operation-pointer-final/verify-mutations.py CASE
Do not run concurrently with builds/tests or other writers in this checkout.
"""
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT = pathlib.Path("/tmp/op-pointer-final-validation")
CASES = {
    "same-url": (
        "apps/extension/src/content/frame-operation-pointer.ts",
        "proxy === proxies[index] &&", "proxy === proxies[0] &&",
        "e2e", "e2e/frame-operation-pointer.spec.ts", "same URL sibling",
    ),
    "nested": (
        "apps/extension/src/content/runtime.ts", "rect: mapped,", "rect: parsed.data.rect,",
        "e2e", "e2e/frame-operation-pointer.spec.ts", "nested frames",
    ),
    "click-point": (
        "apps/extension/src/content/executor.ts",
        'this.showOperationPointer(target, "点击", true, { x: clientX, y: clientY });',
        'this.showOperationPointer(target, "点击", true);',
        "e2e", "e2e/frame-operation-pointer.spec.ts", "off-center clickAt",
    ),
    "raf": (
        "apps/extension/src/content/executor.ts",
        "await this.waitForScrollTargetStable(target);", "await Promise.resolve();",
        "unit", "src/content/executor.test.ts", "mock-rAF",
    ),
    "token": (
        "apps/extension/src/features/agent/frame-operation-pointer-broker.ts",
        "tokens.get(key(tabId, frameId, sender.documentId)) !== parsedAction.data.token", "false",
        "unit", "src/features/agent/frame-operation-pointer-broker.test.ts", "issues a private",
    ),
    "microtask": (
        "apps/extension/src/content/frame-operation-pointer.ts",
        "return frame ? consume(frame) : undefined;",
        "await Promise.resolve(); return frame ? consume(frame) : undefined;",
        "unit", "src/content/frame-operation-pointer.test.ts", "queued microtask",
    ),
}


def run(args, logfile):
    with (OUT / logfile).open("w") as log:
        return subprocess.run(
            ["rtk", "proxy", "pnpm", "--filter", "@web-assist/extension", *args],
            cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, timeout=300,
        ).returncode


def verify(case):
    filename, before, after, kind, testfile, title = CASES[case]
    path = ROOT / filename
    original = path.read_text()
    if original.count(before) != 1:
        raise RuntimeError("Mutation anchor must occur exactly once")
    mutated = original.replace(before, after)
    command = (["exec", "playwright", "test", testfile, "--grep", title] if kind == "e2e"
               else ["exec", "vitest", "run", testfile, "-t", title])
    try:
        path.write_text(mutated)
        if kind == "e2e" and run(["build"], case + "-build.log"):
            raise RuntimeError("Mutant failed to build; this does not count as a kill")
        status = run(command, case + "-mutation.log")
        output = (OUT / (case + "-mutation.log")).read_text()
        expected = "expect(received).toBeLessThan(expected)" if kind == "e2e" else "AssertionError"
        if status == 0 or expected not in output:
            raise RuntimeError("Mutant did not fail the intended behavior assertion")
        print("KILLED", case, OUT / (case + "-mutation.log"), flush=True)
    finally:
        if path.read_text() != mutated:
            raise RuntimeError("Source changed concurrently; refusing to overwrite it")
        path.write_text(original)
        if kind == "e2e" and run(["build"], case + "-restored-build.log"):
            raise RuntimeError("Restored build failed")
        if run(command, case + "-restored-test.log"):
            raise RuntimeError("Restored behavior test failed")
        print("RESTORED", case, flush=True)


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in CASES:
        raise SystemExit("Choose: " + ", ".join(CASES))
    OUT.mkdir(exist_ok=True)
    verify(sys.argv[1])
