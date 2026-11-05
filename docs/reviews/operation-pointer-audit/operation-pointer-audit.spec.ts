import { writeFile } from "node:fs/promises";
import { expect, test } from "../../../apps/extension/e2e/fixtures/extension";

function tool(name: string, args: Record<string, unknown>) {
  return { name, args };
}

test("records real extension pointer during a browser click and input", async ({
  extension,
  providerServer,
}) => {
  const root = "../../docs/reviews/operation-pointer-audit";
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.setViewportSize({ width: 1280, height: 900 });
  await extension.page.emulateMedia({ reducedMotion: "reduce" });
  await extension.page.reload();
  await expect(extension.page.locator("#primary-button")).toBeVisible();
  await extension.page.evaluate(() => {
    document.body.style.zoom = "1.1";
    const button = document.querySelector<HTMLButtonElement>("#primary-button");
    if (!button) throw new Error("fixture button missing");
    const main = document.querySelector<HTMLElement>("main");
    if (main) {
      main.style.transform = "translate(12px, 8px) scale(1.05)";
      main.style.transformOrigin = "top left";
    }
    button.dataset.clickDetails = "";
    button.addEventListener("click", (event) => {
      button.dataset.clickDetails += `click:${event.detail};`;
    });
    button.addEventListener("dblclick", (event) => {
      button.dataset.clickDetails += `dblclick:${event.detail};`;
    });
  });
  await extension.page.screenshot({ path: `${root}/click-before.png` });
  let clickCapture: Promise<unknown> | undefined;

  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "POINTER_AUDIT_ACTIONS") return undefined;
    const toolCount = messages.filter((message) => message.role === "tool").length;
    if (toolCount === 0) return tool("page_snapshot", {});
    if (toolCount === 1) return tool("click_element", { idx: 1, clickCount: 2 });
    if (toolCount === 2) {
      clickCapture = extension.page.screenshot({ path: `${root}/click-during.png` });
      return tool("input_text", { idx: 2, text: "pointer audited" });
    }
    return { hold: true, progress: "Operation pointer audit hold" };
  };

  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("POINTER_AUDIT_ACTIONS");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  const pointer = extension.page.locator("#webassist-agent-pointer");
  await expect(pointer).toHaveAttribute("data-action", "输入");
  await expect(extension.page.locator("#primary-button")).toHaveAttribute(
    "data-click-details",
    "click:2;dblclick:2;",
  );
  await expect(extension.page.getByRole("textbox", { name: "E2E input" })).toHaveValue(
    "pointer audited",
  );
  await extension.page.screenshot({ path: `${root}/input-after.png` });
  await pointer.screenshot({ path: `${root}/input-pointer.png` });
  await clickCapture;
  const details = await pointer.evaluate((host) => {
    const shadow = host.shadowRoot;
    const cursor = shadow?.querySelector<HTMLElement>(".wa-agent-operation-pointer__cursor");
    const highlight = shadow?.querySelector<HTMLElement>(".wa-agent-operation-pointer__highlight");
    const status = shadow?.querySelector<HTMLElement>(".wa-agent-operation-pointer__status-text");
    const input = document.querySelector("input[aria-label='E2E input']");
    const button = document.querySelector("#primary-button");
    const rect = (element: Element | null) => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return { x: value.x, y: value.y, width: value.width, height: value.height };
    };
    const transform = cursor?.style.transform ?? "";
    const match = transform.match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px/u);
    return {
      action: host.getAttribute("data-action"),
      phase: host.getAttribute("data-agent-phase"),
      label: status?.textContent,
      cursor: match ? { x: Number(match[1]), y: Number(match[2]) } : null,
      target: rect(input),
      button: rect(button),
      highlightCount: highlight?.childElementCount ?? 0,
      pointerEvents: getComputedStyle(host).pointerEvents,
      rootCount: document.querySelectorAll("#webassist-agent-pointer").length,
      reducedMotion: host.getAttribute("data-reduced-motion"),
      targetCenter: input
        ? {
            x: input.getBoundingClientRect().x + input.getBoundingClientRect().width / 2,
            y: input.getBoundingClientRect().y + input.getBoundingClientRect().height / 2,
          }
        : null,
    };
  });
  await extension.page.screenshot({ path: `${root}/input-after.png` });
  await expect(pointer).toHaveAttribute("data-agent-phase", "streaming");
  expect(details.action).toBe("输入");
  expect(details.target).toBeTruthy();
  expect(details.cursor).toBeTruthy();
  expect(details.highlightCount).toBeGreaterThan(0);
  expect(details.pointerEvents).toBe("none");
  expect(details.rootCount).toBe(1);
  expect(details.reducedMotion).toBe("true");
  const cursorPoint = details.cursor;
  const targetCenter = details.targetCenter;
  if (!cursorPoint || !targetCenter) throw new Error("cursor or target center is unavailable");
  expect(Math.abs(cursorPoint.x + 5 - targetCenter.x)).toBeLessThan(1);
  expect(Math.abs(cursorPoint.y + 3 - targetCenter.y)).toBeLessThan(1);
  for (const width of [320, 400, 1280]) {
    await extension.page.setViewportSize({ width, height: 900 });
    const statusRect = await pointer.evaluate((host) => {
      const rect = host.shadowRoot
        ?.querySelector(".wa-agent-operation-pointer__status")
        ?.getBoundingClientRect();
      return rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null;
    });
    if (!statusRect) throw new Error(`status capsule missing at ${width}px`);
    expect(statusRect.x).toBeGreaterThanOrEqual(0);
    expect(statusRect.y).toBeGreaterThanOrEqual(0);
    expect(statusRect.x + statusRect.width).toBeLessThanOrEqual(width);
    expect(statusRect.y + statusRect.height).toBeLessThanOrEqual(900);
    await extension.page.screenshot({ path: `${root}/viewport-${width}.png` });
  }
  await writeFile(`${root}/state.json`, `${JSON.stringify({ details }, null, 2)}\n`);
  await extension.rpc("settings.capabilities.save", {
    settings: {
      ...(await extension.rpc<{ capabilities: Record<string, unknown> }>("settings.get", {}))
        .capabilities,
      agentOperationPointerEnabled: false,
    },
  });
  await expect(pointer).toHaveCount(0);
  const disabledState = await extension.page.evaluate(() => ({
    rootCount: document.querySelectorAll("#webassist-agent-pointer").length,
    visibleRootCount: document.querySelectorAll("#webassist-agent-pointer.is-visible").length,
  }));
  expect(disabledState).toEqual({ rootCount: 0, visibleRootCount: 0 });
  await extension.page.screenshot({ path: `${root}/disabled.png` });
  await extension.rpc("settings.capabilities.save", {
    settings: {
      ...(await extension.rpc<{ capabilities: Record<string, unknown> }>("settings.get", {}))
        .capabilities,
      agentOperationPointerEnabled: true,
    },
  });
  await expect(pointer).toHaveCount(1);
  await expect(pointer).toHaveClass(/is-visible/);
  await expect(pointer).toHaveAttribute("data-agent-phase", "streaming");
  await extension.page.screenshot({ path: `${root}/re-enabled.png` });
  const cursorBeforeRoute = await pointer.evaluate(
    (host) =>
      host.shadowRoot?.querySelector<HTMLElement>(".wa-agent-operation-pointer__cursor")?.style
        .transform ?? "",
  );
  const beforeRouteMatch = cursorBeforeRoute.match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px/u);
  const beforeRoutePosition = beforeRouteMatch
    ? { x: Number(beforeRouteMatch[1]), y: Number(beforeRouteMatch[2]) }
    : null;
  await extension.page.evaluate(() => {
    history.pushState({}, "", "#next-route");
    const main = document.querySelector("main");
    if (main) main.innerHTML = "<h1>Next SPA route</h1><p>New route content</p>";
  });
  await extension.page.waitForTimeout(1100);
  const spaState = await pointer.evaluate((host) => {
    const cursor = host.shadowRoot?.querySelector<HTMLElement>(
      ".wa-agent-operation-pointer__cursor",
    );
    const highlight = host.shadowRoot?.querySelector<HTMLElement>(
      ".wa-agent-operation-pointer__highlight",
    );
    const match = cursor?.style.transform.match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px/u);
    return {
      visible: host.classList.contains("is-visible"),
      action: host.getAttribute("data-action"),
      phase: host.getAttribute("data-agent-phase"),
      highlightCount: highlight?.childElementCount ?? 0,
      transform: cursor?.style.transform ?? "",
      parked: match ? { x: Number(match[1]), y: Number(match[2]) } : null,
    };
  });
  await extension.page.screenshot({ path: `${root}/spa-route-after.png` });
  expect(spaState).toMatchObject({
    visible: true,
    action: "待机",
    phase: "streaming",
    highlightCount: 0,
  });
  if (!spaState.parked || !beforeRoutePosition)
    throw new Error("SPA pointer position is unavailable");
  const routeMovement =
    Math.abs(spaState.parked.x - beforeRoutePosition.x) +
    Math.abs(spaState.parked.y - beforeRoutePosition.y);
  expect(routeMovement).toBeLessThan(1);
  spaState.routeMovement = routeMovement;
  await writeFile(
    `${root}/state.json`,
    `${JSON.stringify({ details, disabledState, spaState }, null, 2)}\n`,
  );
  providerServer.agentResponder = undefined;
});

for (const scenario of ["page", "internal", "smooth"] as const) {
  test(`scrolls an offscreen ${scenario} target and centers the operation pointer`, async ({
    extension,
    providerServer,
  }) => {
    const root = "../../docs/reviews/operation-pointer-audit";
    const prompt = `POINTER_AUDIT_SCROLL_${scenario.toUpperCase()}`;
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.page.evaluate((scenario) => {
      const main = document.querySelector("main");
      if (!main) throw new Error("fixture main missing");
      main.innerHTML =
        scenario === "page" || scenario === "smooth"
          ? '<div style="height:1400px">page scroll space</div><button aria-label="Scroll target">Target</button>'
          : '<div aria-label="Internal scroller" style="height:80px;overflow:auto"><div style="height:260px"></div><button aria-label="Scroll target">Target</button></div>';
      if (scenario === "smooth") document.documentElement.style.scrollBehavior = "smooth";
    }, scenario);
    const target = extension.page.getByRole("button", { name: "Scroll target" });
    const before = await target.boundingBox();
    expect(before).toBeTruthy();
    await extension.page.screenshot({ path: `${root}/scroll-target-${scenario}-before.png` });
    let duringCapture: Promise<unknown> | undefined;
    const calls: Array<{ count: number; lastToolResult?: unknown }> = [];
    providerServer.agentResponder = ({ prompt: incoming, messages }) => {
      if (incoming !== prompt) return undefined;
      const count = messages.filter((message) => message.role === "tool").length;
      calls.push({
        count,
        ...(count
          ? {
              lastToolResult: messages.filter((message) => message.role === "tool").at(-1)?.content,
            }
          : {}),
      });
      void writeFile(
        `${root}/scroll-target-${scenario}-calls.json`,
        `${JSON.stringify(calls, null, 2)}\n`,
      );
      if (count === 0) return tool("page_snapshot", {});
      if (count === 1) return tool("scroll", { idx: 1, direction: "down" });
      duringCapture = extension.page.screenshot({
        path: `${root}/scroll-target-${scenario}-during.png`,
      });
      return { hold: true, progress: `Target scroll complete: ${scenario}` };
    };
    await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
    await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    const pointer = extension.page.locator("#webassist-agent-pointer");
    await expect(pointer).toHaveAttribute("data-action", "滚动");
    await expect(pointer).toHaveClass(/is-visible/);
    await expect(target).toBeInViewport();
    const state = await pointer.evaluate((host) => {
      const cursor = host.shadowRoot?.querySelector<HTMLElement>(
        ".wa-agent-operation-pointer__cursor",
      );
      const highlight = host.shadowRoot?.querySelector(".wa-agent-operation-pointer__highlight");
      const target = document.querySelector("[aria-label='Scroll target']");
      const rect = target?.getBoundingClientRect();
      const match = cursor?.style.transform.match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px/u);
      return {
        action: host.getAttribute("data-action"),
        cursor: match ? { x: Number(match[1]), y: Number(match[2]) } : null,
        target: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
        pageScrollY: window.scrollY,
        innerScrollTop:
          document.querySelector<HTMLElement>("[aria-label='Internal scroller']")?.scrollTop ?? 0,
        highlightCount: highlight?.childElementCount ?? 0,
      };
    });
    if (!state.cursor || !state.target)
      throw new Error("scroll pointer or target geometry missing");
    expect(Math.abs(state.cursor.x + 5 - (state.target.x + state.target.width / 2))).toBeLessThan(
      1,
    );
    expect(Math.abs(state.cursor.y + 3 - (state.target.y + state.target.height / 2))).toBeLessThan(
      1,
    );
    expect(state.highlightCount).toBeGreaterThan(0);
    if (scenario !== "internal") expect(state.pageScrollY).toBeGreaterThan(0);
    else expect(state.innerScrollTop).toBeGreaterThan(0);
    await extension.page.screenshot({ path: `${root}/scroll-target-${scenario}-after.png` });
    await duringCapture;
    await writeFile(
      `${root}/scroll-target-${scenario}.json`,
      `${JSON.stringify({ before, ...state }, null, 2)}\n`,
    );
    await pointer.getByRole("button", { name: "暂停 Agent 并由我接管" }).click();
    await expect.poll(() => extension.runStatuses()).toContain("aborted");
    providerServer.agentResponder = undefined;
  });
}

test("follows real Agent selection, checkbox, hover, and contenteditable tools", async ({
  extension,
  providerServer,
}) => {
  const root = "../../docs/reviews/operation-pointer-audit";
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.evaluate(() => {
    const main = document.querySelector("main");
    if (!main) throw new Error("fixture main missing");
    main.innerHTML =
      '<select aria-label="Audit select"><option value="a">Alpha</option><option value="b">Beta</option></select><input type="checkbox" aria-label="Audit checkbox"><textarea aria-label="Audit textarea"></textarea><div contenteditable="true" aria-label="Audit editable"></div><div draggable="true" role="button" aria-label="Audit drag source">Source</div><div role="button" aria-label="Audit drop target">Drop</div><button aria-label="Audit context target">Context</button><button aria-label="Audit offscreen target">Offscreen</button><div style="height:60px;overflow:auto" aria-label="Audit internal scroller"><div style="height:200px"></div><button aria-label="Audit internal target">Inner target</button></div><div style="height:2400px">long page fixture</div>';
    document
      .querySelector("[aria-label='Audit textarea']")
      ?.addEventListener("keydown", (event) => {
        (event.currentTarget as HTMLTextAreaElement).dataset.lastKey = event.key;
      });
    const context = document.querySelector("[aria-label='Audit context target']");
    context?.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      context.setAttribute("data-context-menu", "opened");
    });
    const drop = document.querySelector("[aria-label='Audit drop target']");
    drop?.addEventListener("dragover", (event) => event.preventDefault());
    drop?.addEventListener("drop", () => drop.setAttribute("data-dropped", "yes"));
    document
      .querySelector("[aria-label='Audit offscreen target']")
      ?.addEventListener("click", (event) => {
        (event.currentTarget as HTMLButtonElement).dataset.clicked = "yes";
      });
    document
      .querySelector("[aria-label='Audit internal target']")
      ?.addEventListener("click", (event) => {
        (event.currentTarget as HTMLButtonElement).dataset.clicked = "yes";
      });
  });
  await extension.page.screenshot({ path: `${root}/form-before.png` });
  const actionCaptures: Promise<unknown>[] = [];
  await extension.page.evaluate(() => {
    const page = window as Window & {
      __waPointerAuditPerf?: { longTasks: number[]; maxFrameGap: number; frames: number };
      __waPointerAuditObserver?: PerformanceObserver;
      __waPointerAuditStop?: boolean;
    };
    const state = { longTasks: [] as number[], maxFrameGap: 0, frames: 0 };
    if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
      const observer = new PerformanceObserver((list) => {
        state.longTasks.push(...list.getEntries().map((entry) => entry.duration));
      });
      observer.observe({ type: "longtask", buffered: true });
      page.__waPointerAuditObserver = observer;
    }
    let previous = performance.now();
    const sample = (now: number) => {
      state.maxFrameGap = Math.max(state.maxFrameGap, now - previous);
      state.frames += 1;
      previous = now;
      if (!page.__waPointerAuditStop) requestAnimationFrame(sample);
    };
    page.__waPointerAuditPerf = state;
    requestAnimationFrame(sample);
  });
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "POINTER_AUDIT_FORM") return undefined;
    const count = messages.filter((message) => message.role === "tool").length;
    if (count === 0) return tool("page_snapshot", {});
    if (count === 1) return tool("select_option", { idx: 1, value: "b" });
    if (count === 2) {
      actionCaptures.push(extension.page.screenshot({ path: `${root}/select-during.png` }));
      return tool("check_element", { idx: 2, checked: true });
    }
    if (count === 3) {
      actionCaptures.push(extension.page.screenshot({ path: `${root}/checkbox-during.png` }));
      return tool("hover_element", { idx: 3 });
    }
    if (count === 4) {
      actionCaptures.push(extension.page.screenshot({ path: `${root}/hover-during.png` }));
      return tool("input_text", { idx: 3, text: "textarea target" });
    }
    if (count === 5) {
      actionCaptures.push(extension.page.screenshot({ path: `${root}/textarea-during.png` }));
      return tool("input_text", { idx: 4, text: "editable target" });
    }
    if (count === 6) {
      actionCaptures.push(extension.page.screenshot({ path: `${root}/editable-during.png` }));
      return tool("press_key", { idx: 3, key: "End" });
    }
    if (count === 7) {
      actionCaptures.push(extension.page.screenshot({ path: `${root}/keyboard-during.png` }));
      return tool("click_element", { idx: 7, button: "right" });
    }
    if (count === 8) {
      actionCaptures.push(extension.page.screenshot({ path: `${root}/right-click-during.png` }));
      return tool("drag_element", { from_idx: 5, to_idx: 6, mode: "html5" });
    }
    if (count === 9) {
      actionCaptures.push(extension.page.screenshot({ path: `${root}/drag-during.png` }));
      return tool("click_element", { idx: 8 });
    }
    if (count === 10) {
      actionCaptures.push(
        extension.page.screenshot({ path: `${root}/offscreen-click-during.png` }),
      );
      return tool("click_element", { idx: 9 });
    }
    if (count === 11) {
      actionCaptures.push(
        extension.page.screenshot({ path: `${root}/internal-scroll-click-during.png` }),
      );
      return tool("scroll", { direction: "down" });
    }
    if (count === 12) {
      actionCaptures.push(extension.page.screenshot({ path: `${root}/scroll-during.png` }));
      return { hold: true, progress: "Form actions complete" };
    }
    return { content: "Form actions complete" };
  };
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("POINTER_AUDIT_FORM");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  const pointer = extension.page.locator("#webassist-agent-pointer");
  await expect(extension.page.getByRole("combobox", { name: "Audit select" })).toHaveValue("b");
  await expect(extension.page.getByRole("checkbox", { name: "Audit checkbox" })).toBeChecked();
  await expect(extension.page.getByRole("textbox", { name: "Audit textarea" })).toHaveValue(
    "textarea target",
  );
  await expect(extension.page.locator("[contenteditable='true']")).toHaveText("editable target");
  await expect(extension.page.getByRole("textbox", { name: "Audit textarea" })).toHaveAttribute(
    "data-last-key",
    "End",
  );
  await expect(
    extension.page.getByRole("button", { name: "Audit context target" }),
  ).toHaveAttribute("data-context-menu", "opened");
  await expect(extension.page.getByRole("button", { name: "Audit drop target" })).toHaveAttribute(
    "data-dropped",
    "yes",
  );
  await expect(
    extension.page.getByRole("button", { name: "Audit offscreen target" }),
  ).toHaveAttribute("data-clicked", "yes");
  await expect(
    extension.page.getByRole("button", { name: "Audit internal target" }),
  ).toHaveAttribute("data-clicked", "yes");
  await expect.poll(() => extension.page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  const state = await pointer.evaluate((host) => {
    const cursor = host.shadowRoot?.querySelector<HTMLElement>(
      ".wa-agent-operation-pointer__cursor",
    );
    const highlight = host.shadowRoot?.querySelector<HTMLElement>(
      ".wa-agent-operation-pointer__highlight",
    );
    const target = document.querySelector("[aria-label='Audit internal target']");
    const rect = target?.getBoundingClientRect();
    return {
      action: host.getAttribute("data-action"),
      phase: host.getAttribute("data-agent-phase"),
      highlightCount: highlight?.childElementCount ?? 0,
      scrollY: window.scrollY,
      internalScrollTop:
        document.querySelector<HTMLElement>("[aria-label='Audit internal scroller']")?.scrollTop ??
        0,
      target: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
      cursor: cursor?.style.transform ?? "",
    };
  });
  const cursorMatch = state.cursor.match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px/u);
  const pointerTargetGap =
    cursorMatch && state.target
      ? Math.hypot(
          Number(cursorMatch[1]) + 5 - (state.target.x + state.target.width / 2),
          Number(cursorMatch[2]) + 3 - (state.target.y + state.target.height / 2),
        )
      : null;
  state.pointerTargetGap = pointerTargetGap;
  await extension.page.screenshot({ path: `${root}/form-actions-after.png` });
  await pointer.screenshot({ path: `${root}/form-pointer.png` });
  await Promise.all(actionCaptures);
  expect(state).toMatchObject({ action: "滚动", highlightCount: 0 });
  expect(["tool", "streaming", "requesting"]).toContain(state.phase);
  expect(state.scrollY).toBeGreaterThan(0);
  expect(state.internalScrollTop).toBeGreaterThan(0);
  expect(state.target).toBeTruthy();
  expect(state.cursor).toContain("translate3d(");
  const performance = await extension.page.evaluate(() => {
    const page = window as Window & {
      __waPointerAuditPerf?: { longTasks: number[]; maxFrameGap: number; frames: number };
      __waPointerAuditObserver?: PerformanceObserver;
      __waPointerAuditStop?: boolean;
    };
    page.__waPointerAuditStop = true;
    page.__waPointerAuditObserver?.disconnect();
    return page.__waPointerAuditPerf;
  });
  await writeFile(
    `${root}/form-state.json`,
    `${JSON.stringify({ ...state, performance }, null, 2)}\n`,
  );
  providerServer.agentResponder = undefined;
});

test("draws the operation pointer in the target iframe document", async ({
  extension,
  providerServer,
}) => {
  const settings = await extension.rpc<{ capabilities: Record<string, unknown> }>(
    "settings.get",
    {},
  );
  await extension.rpc("settings.capabilities.save", {
    settings: { ...settings.capabilities, agentOperationPointerEnabled: true },
  });
  await expect
    .poll(
      async () =>
        (await extension.rpc<{ capabilities: Record<string, unknown> }>("settings.get", {}))
          .capabilities.agentOperationPointerEnabled,
    )
    .toBe(true);
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.bringToFront();
  const frame = extension.page.frameLocator("iframe");
  const frameButton = frame.locator("#frame-button");
  await expect(frameButton).toBeVisible();
  await frameButton.evaluate((button) => {
    button.setAttribute("data-click-count", "0");
    button.addEventListener("click", () => button.setAttribute("data-click-count", "1"));
  });
  await extension.page.locator("iframe").evaluate((iframe) => {
    iframe.style.transform = "translate(10px, 6px) scale(1.35)";
    iframe.style.transformOrigin = "top left";
  });
  await extension.page.screenshot({
    path: "../../docs/reviews/operation-pointer-audit/iframe-before.png",
  });
  const frameUrl = await frame.locator("body").evaluate((body) => body.ownerDocument.location.href);
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "POINTER_AUDIT_IFRAME") return undefined;
    const count = messages.filter((message) => message.role === "tool").length;
    if (count === 0) return tool("page_snapshot", {});
    if (count === 1) return tool("click_element", { idx: 1 });
    return { hold: true, progress: "Iframe pointer audit hold" };
  };
  const runId = await extension.worker().then((worker) =>
    worker.evaluate(
      async ({ frameUrl, prompt }) => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        if (tab?.id === undefined) throw new Error("active fixture tab unavailable");
        const frames = await chrome.scripting.executeScript({
          target: { tabId: tab.id, allFrames: true },
          func: () => location.href,
        });
        const targetFrame = frames.find(({ result }) => result === frameUrl);
        if (targetFrame?.frameId === undefined) throw new Error("fixture iframe not found");
        const [started] = await chrome.scripting.executeScript({
          target: { tabId: tab.id, frameIds: [targetFrame.frameId] },
          world: "ISOLATED",
          func: async (prompt) =>
            chrome.runtime.sendMessage({
              version: 1,
              id: `request_${crypto.randomUUID()}`,
              method: "agent.start",
              params: { prompt },
            }),
          args: [prompt],
        });
        const result = started?.result as {
          ok: boolean;
          value?: { run: { id: string } };
          error?: { message?: string };
        };
        if (!result.ok || !result.value)
          throw new Error(result.error?.message ?? "iframe run failed");
        return result.value.run.id;
      },
      { frameUrl, prompt: "POINTER_AUDIT_IFRAME" },
    ),
  );
  const pointer = frame.locator("#webassist-agent-pointer");
  await expect(frameButton).toHaveAttribute("data-click-count", "1");
  const iframePointerCount = await pointer.count();
  const topPointer = extension.page.locator("#webassist-agent-pointer");
  const topPointerCount = await topPointer.count();
  const topPointerState = topPointerCount
    ? await topPointer.evaluate((host) => ({
        action: host.getAttribute("data-action"),
        phase: host.getAttribute("data-agent-phase"),
        cursor:
          host.shadowRoot?.querySelector<HTMLElement>(".wa-agent-operation-pointer__cursor")?.style
            .transform ?? "",
        highlightCount:
          host.shadowRoot?.querySelector(".wa-agent-operation-pointer__highlight")
            ?.childElementCount ?? 0,
      }))
    : null;
  const frameTarget = await frameButton.boundingBox();
  const childTargetRect = await frameButton.evaluate((button) => {
    const rect = button.getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  });
  const childViewport = await frame.locator("body").evaluate((body) => ({
    width: body.ownerDocument.defaultView?.innerWidth ?? 0,
    height: body.ownerDocument.defaultView?.innerHeight ?? 0,
  }));
  const iframeMetrics = await extension.page.locator("iframe").evaluate((frame) => {
    const rect = frame.getBoundingClientRect();
    return {
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      offsetWidth: frame.offsetWidth,
      offsetHeight: frame.offsetHeight,
      clientLeft: frame.clientLeft,
      clientTop: frame.clientTop,
      clientWidth: frame.clientWidth,
      clientHeight: frame.clientHeight,
      bodyZoom: getComputedStyle(document.body).zoom,
    };
  });
  await extension.page.screenshot({
    path: "../../docs/reviews/operation-pointer-audit/iframe-after.png",
  });
  await extension.page.screenshot({
    path: "../../docs/reviews/operation-pointer-audit/iframe-full-page.png",
  });
  await writeFile(
    "../../docs/reviews/operation-pointer-audit/iframe-state.json",
    `${JSON.stringify({ url: extension.page.url(), frameUrl, iframePointerCount, topPointerCount, topPointerState, frameTarget, childTargetRect, childViewport, iframeMetrics, clickCount: await frameButton.getAttribute("data-click-count") }, null, 2)}\n`,
  );
  expect(iframePointerCount).toBe(0);
  expect(topPointerState).toMatchObject({ action: "点击", highlightCount: 1 });
  expect(topPointerState?.cursor).toContain("translate3d(");
  const cursorMatch = topPointerState?.cursor.match(/translate3d\(([-\d.]+)px,\s*([-\d.]+)px/u);
  if (!frameTarget || !cursorMatch) throw new Error("iframe pointer geometry is unavailable");
  const frameScaleX = iframeMetrics.rect.width / iframeMetrics.offsetWidth;
  const frameScaleY = iframeMetrics.rect.height / iframeMetrics.offsetHeight;
  const contentScaleX = (iframeMetrics.clientWidth * frameScaleX) / childViewport.width;
  const contentScaleY = (iframeMetrics.clientHeight * frameScaleY) / childViewport.height;
  const expectedCenterX =
    iframeMetrics.rect.x +
    iframeMetrics.clientLeft * frameScaleX +
    (childTargetRect.x + childTargetRect.width / 2) * contentScaleX;
  const expectedCenterY =
    iframeMetrics.rect.y +
    iframeMetrics.clientTop * frameScaleY +
    (childTargetRect.y + childTargetRect.height / 2) * contentScaleY;
  expect(Math.abs(Number(cursorMatch[1]) + 5 - expectedCenterX)).toBeLessThan(1);
  expect(Math.abs(Number(cursorMatch[2]) + 3 - expectedCenterY)).toBeLessThan(1);
  expect(runId).toBeTruthy();
  providerServer.agentResponder = undefined;
});

test("ignores page-forged operation pointer messages from srcdoc and same-origin frames", async ({
  extension,
  providerServer,
}) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.evaluate(() => {
    const attack = `window.parent.postMessage({type:"web-assist.operation-pointer.frame-action",action:"伪造点击",rect:{left:12,top:14,width:40,height:24},viewportWidth:1280,viewportHeight:900},"*")`;
    const srcdoc = document.createElement("iframe");
    srcdoc.srcdoc = `<script>${attack}</script>`;
    document.body.append(srcdoc);
    const sameOrigin = document.createElement("iframe");
    sameOrigin.src = `${location.origin}/basic`;
    document.body.append(sameOrigin);
    sameOrigin.addEventListener(
      "load",
      () => {
        sameOrigin.contentWindow?.postMessage(
          {
            type: "web-assist.operation-pointer.frame-action",
            action: "伪造点击",
            rect: { left: 12, top: 14, width: 40, height: 24 },
            viewportWidth: 1280,
            viewportHeight: 900,
          },
          "*",
        );
      },
      { once: true },
    );
    window.postMessage(
      {
        type: "web-assist.operation-pointer.frame-action",
        action: "伪造点击",
        rect: { left: 12, top: 14, width: 40, height: 24 },
        viewportWidth: 1280,
        viewportHeight: 900,
      },
      "*",
    );
  });
  const pointer = extension.page.locator("#webassist-agent-pointer");
  await expect(pointer).toHaveCount(1);
  await expect(pointer).not.toHaveClass(/is-visible/);
  await expect(pointer).not.toHaveAttribute("data-action", "伪造点击");
});

test("shows the approval phase while a real tool awaits permission", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.evaluate(() => {
    const main = document.querySelector("main");
    if (!main) throw new Error("fixture main missing");
    main.innerHTML =
      '<form><button type="submit" aria-label="Audit commit action">Commit</button></form>';
    main.querySelector("form")?.addEventListener("submit", (event) => {
      event.preventDefault();
      main.dataset.approvalProbe = "executed";
    });
  });
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "POINTER_AUDIT_APPROVAL") return undefined;
    const count = messages.filter((message) => message.role === "tool").length;
    if (count === 0) return tool("page_snapshot", {});
    if (count === 1) return tool("click_element", { idx: 1 });
    return { hold: true, progress: "Waiting for commit approval" };
  };
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("POINTER_AUDIT_APPROVAL");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  const pointer = extension.page.locator("#webassist-agent-pointer");
  await expect(pointer).toHaveAttribute("data-agent-phase", "approval");
  const capsule = pointer.locator(".wa-agent-operation-pointer__status-text");
  await expect(capsule).toContainText("等待授权");
  await extension.page.screenshot({
    path: "../../docs/reviews/operation-pointer-audit/approval-wait.png",
  });
  expect(await extension.page.locator("main").getAttribute("data-approval-probe")).toBeNull();
  const runId = await pointer.getAttribute("data-run-id");
  expect(runId).toBeTruthy();
  await extension.rpc("agent.approval.resolve", { runId, decision: "reject" });
  providerServer.agentResponder = undefined;
});

test("keeps operation pointer ownership isolated across tabs", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = ({ prompt }) =>
    prompt === "POINTER_AUDIT_TAB" ? { hold: true, progress: "Tab A run held" } : undefined;
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("POINTER_AUDIT_TAB");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  const pointerA = extension.page.locator("#webassist-agent-pointer");
  await expect(pointerA).toHaveAttribute("data-agent-phase", /^(streaming|requesting)$/u);
  await expect(pointerA).toHaveClass(/is-visible/);
  const pageB = await extension.context.newPage();
  await pageB.goto(`${providerServer.primaryUrl}/basic`);
  const pointerB = pageB.locator("#webassist-agent-pointer");
  await expect(pointerB).not.toHaveClass(/is-visible/);
  await pageB.screenshot({ path: "../../docs/reviews/operation-pointer-audit/tab-b-idle.png" });
  await extension.page.bringToFront();
  await expect(pointerA).toHaveClass(/is-visible/);
  await extension.page.screenshot({
    path: "../../docs/reviews/operation-pointer-audit/tab-a-active.png",
  });
  await pointerA.getByRole("button", { name: "暂停 Agent 并由我接管" }).click();
  await expect.poll(() => extension.runStatuses()).toContain("aborted");
  await pageB.close();
  providerServer.agentResponder = undefined;
});

test("shows a terminal failure state when the provider rejects a run", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = ({ prompt }) =>
    prompt === "POINTER_AUDIT_FAIL" ? { error: "synthetic fixture provider failure" } : undefined;
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("POINTER_AUDIT_FAIL");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  const pointer = extension.page.locator("#webassist-agent-pointer");
  await expect(pointer).toHaveAttribute("data-agent-phase", "failed");
  await expect(pointer.locator(".wa-agent-operation-pointer__status-text")).toContainText(
    "执行失败",
  );
  await extension.page.screenshot({
    path: "../../docs/reviews/operation-pointer-audit/provider-failed.png",
  });
  expect(await extension.runStatuses()).toContain("failed");
  await expect(pointer).toHaveClass(/is-visible/);
  await extension.page.waitForTimeout(4_100);
  await expect(pointer).not.toHaveClass(/is-visible/);
  await extension.page.screenshot({
    path: "../../docs/reviews/operation-pointer-audit/provider-failed-faded.png",
  });
  providerServer.agentResponder = undefined;
});

for (const item of [
  { slug: "wikipedia", url: "https://en.wikipedia.org/wiki/Playwright_(software)" },
  { slug: "github", url: "https://github.com/microsoft/playwright" },
  { slug: "chrome-docs", url: "https://developer.chrome.com/docs/extensions/get-started" },
]) {
  test(`runs a read-only Agent scroll on public ${item.slug} page`, async ({
    extension,
    providerServer,
  }) => {
    test.setTimeout(60_000);
    await extension.configureProvider(providerServer.primaryUrl);
    const prompt = `POINTER_AUDIT_PUBLIC_${item.slug.toUpperCase()}`;
    await extension.page.goto(item.url, { waitUntil: "domcontentloaded", timeout: 20_000 });
    await expect(extension.page.locator("body")).toBeVisible();
    await extension.page.screenshot({
      path: `../../docs/reviews/operation-pointer-audit/${item.slug}-before.png`,
    });
    providerServer.agentResponder = ({ prompt: incoming, messages }) => {
      if (incoming !== prompt) return undefined;
      const count = messages.filter((message) => message.role === "tool").length;
      if (count === 0) return tool("page_snapshot", {});
      if (count === 1) return tool("scroll", { direction: "down" });
      return { hold: true, progress: `Scrolled public page ${item.slug}` };
    };
    await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
    await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    const pointer = extension.page.locator("#webassist-agent-pointer");
    await expect(pointer).toHaveAttribute("data-agent-phase", /^(streaming|requesting|tool)$/u);
    await expect.poll(() => extension.page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
    await expect(pointer).toHaveAttribute("data-action", "滚动");
    expect(
      await pointer.evaluate(
        (host) =>
          host.shadowRoot?.querySelector(".wa-agent-operation-pointer__highlight")
            ?.childElementCount ?? 0,
      ),
    ).toBe(0);
    const scrollY = await extension.page.evaluate(() => window.scrollY);
    const action = await pointer.getAttribute("data-action");
    await extension.page.screenshot({
      path: `../../docs/reviews/operation-pointer-audit/${item.slug}-after-scroll.png`,
    });
    await writeFile(
      `../../docs/reviews/operation-pointer-audit/${item.slug}.json`,
      `${JSON.stringify({ url: item.url, title: await extension.page.title(), scrollY, pointerAction: action }, null, 2)}\n`,
    );
    await pointer.getByRole("button", { name: "暂停 Agent 并由我接管" }).click();
    await expect.poll(() => extension.runStatuses()).toContain("aborted");
    providerServer.agentResponder = undefined;
  });
}
