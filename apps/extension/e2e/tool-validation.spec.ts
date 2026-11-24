import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { regionAcceptanceBackend, reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test.beforeEach(async ({ extension }) => {
  const check = await reserveRegionAcceptanceRunner(extension, regionAcceptanceBackend());
  await check();
});

for (const kind of ["script", "tool"] as const) {
  test(`rejects invalid ${kind} create before any approval and keeps source unevaluated`, async ({
    extension,
    providerServer,
  }) => {
    await extension.configureProvider(providerServer.primaryUrl);
    const name = kind === "script" ? "manage_scripts" : "manage_tools";
    const args =
      kind === "script"
        ? {
            action: "create",
            hook: {
              name: "Invalid script",
              scope: "global",
              triggers: ["dom_ready"],
              source: "(()=>{document.body.dataset.invalidSourceRan='yes';return ()=>1})()",
            },
          }
        : {
            action: "create",
            scope: "global",
            tool: {
              name: "invalid_schema_fixture",
              description: "Fixture",
              implementation: "async()=>1",
              parameters: { type: "object", properties: { value: { format: "email" } } },
            },
          };
    providerServer.agentResponder = ({ prompt, messages }) => {
      if (prompt !== "VALIDATION_PREFLIGHT") return undefined;
      return messages.some(({ role }) => role === "tool")
        ? { content: "Input rejected" }
        : { name, args };
    };
    try {
      await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
      await extension.page
        .getByRole("combobox", { name: "给 Agent 的指令" })
        .fill("VALIDATION_PREFLIGHT");
      await extension.page.getByRole("button", { name: "发送指令" }).click();
      await expect.poll(async () => (await extension.toolCalls(name))[0]?.status).toBe("failed");
      const call = (await extension.toolCalls(name))[0];
      expect(call?.approvalGrantId).toBeUndefined();
      expect(call?.observation).toContain(
        kind === "script" ? "invalid_function_expression" : "invalid_schema",
      );
      await expect(extension.page.getByRole("heading", { name: "Agent 请求权限" })).toHaveCount(0);
      await expect(extension.page.locator("body")).not.toHaveAttribute(
        "data-invalid-source-ran",
        /.+/u,
      );
      const stored = await extension.rpc<{ extensions: { globalToolsRaw: string } }>(
        "settings.get",
        {},
      );
      expect(stored.extensions.globalToolsRaw).not.toContain("invalid_schema_fixture");
      const hooks = await extension.rpc<unknown[]>("settings.lifecycle-hooks.load", {});
      expect(hooks).toHaveLength(0);
    } finally {
      delete providerServer.agentResponder;
    }
  });
}

test("creates number/nullable callable and refuses invalid arguments before approval, then executes valid input once", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  await extension.configureProvider(providerServer.primaryUrl);
  const hookId = "hook_parameter_fixture";
  const hook = {
    id: hookId,
    type: "callable",
    name: "Parameter fixture",
    scope: "global",
    description: "Fixture",
    executionWorld: "USER_SCRIPT",
    parameters: {
      type: "object",
      properties: {
        ratio: { type: "number", minimum: 0, multipleOf: 0.1 },
        label: { type: ["string", "null"], pattern: "^[a-z]+$" },
      },
      required: ["ratio", "label"],
      additionalProperties: false,
    },
    source:
      "/* before */ (async(args)=>{document.body.dataset.callableParameterRuns=String(Number(document.body.dataset.callableParameterRuns||0)+1);document.body.dataset.callableParameterResult=JSON.stringify(args);return args;}) // trailing comment",
  };
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (!prompt.startsWith("PARAMETER_CALLABLE_")) return undefined;
    const index = messages.findLastIndex((m) => m.role === "user" && m.content === prompt);
    if (messages.slice(index + 1).some((m) => m.role === "tool"))
      return { content: "Callable response stored" };
    if (prompt.endsWith("CREATE"))
      return { name: "manage_scripts", args: { action: "create", hook } };
    return {
      name: "call_script",
      args: {
        id: hookId,
        expectedRevision: 1,
        args: { ratio: prompt.endsWith("INVALID") ? -0.1 : 0.3, label: null },
      },
    };
  };
  const submit = async (prompt: string) => {
    await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
    await extension.page.getByRole("button", { name: "发送指令" }).click();
  };
  try {
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await submit("PARAMETER_CALLABLE_CREATE");
    await expect(extension.page.getByRole("button", { name: "批准并继续" })).toBeVisible();
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    await expect
      .poll(async () => (await extension.toolCalls("manage_scripts"))[0]?.status)
      .toBe("committed");
    await expect
      .poll(async () => (await extension.runStatuses()).every((s) => s === "completed"))
      .toBe(true);
    await submit("PARAMETER_CALLABLE_INVALID");
    await expect
      .poll(async () => (await extension.toolCalls("call_script"))[0]?.status)
      .toBe("failed");
    expect((await extension.toolCalls("call_script"))[0]?.approvalGrantId).toBeUndefined();
    await expect(extension.page.getByRole("heading", { name: "Agent 请求权限" })).toHaveCount(0);
    await expect(extension.page.locator("body")).not.toHaveAttribute(
      "data-callable-parameter-runs",
      /.+/u,
    );
    await expect
      .poll(async () => (await extension.runStatuses()).every((s) => s === "completed"))
      .toBe(true);
    const previousCalls = new Set((await extension.toolCalls("call_script")).map(({ id }) => id));
    await submit("PARAMETER_CALLABLE_VALID");
    await expect(extension.page.getByRole("button", { name: "批准并继续" })).toBeVisible();
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    await expect
      .poll(
        async () =>
          (await extension.toolCalls("call_script")).find(({ id }) => !previousCalls.has(id))
            ?.status,
      )
      .toBe("committed");
    await expect(extension.page.locator("body")).toHaveAttribute(
      "data-callable-parameter-runs",
      "1",
    );
    expect(
      JSON.parse(
        (await extension.page.locator("body").getAttribute("data-callable-parameter-result")) ??
          "null",
      ),
    ).toEqual({ ratio: 0.3, label: null });
  } finally {
    delete providerServer.agentResponder;
  }
});

for (const discovered of [false, true]) {
  test(`checks direct and discovered custom Tool arguments before approval (discovered=${discovered})`, async ({
    extension,
    providerServer,
  }) => {
    await extension.enableUserScripts();
    await extension.enableEnhancedControl();
    await extension.configureProvider(providerServer.primaryUrl);
    const snapshot = await extension.rpc<{ extensions: Record<string, unknown> }>(
      "settings.get",
      {},
    );
    const name = "parameter_tool_fixture";
    await extension.rpc("settings.extensions.save", {
      settings: {
        ...snapshot.extensions,
        globalToolsRaw: JSON.stringify([
          {
            name,
            description: "Parameter tool fixture",
            runtime: "page",
            parameters: {
              type: "object",
              properties: { value: { $ref: "#/$defs/value" } },
              required: ["value"],
              additionalProperties: false,
              $defs: { value: { type: "string", pattern: "^[a-z]+$", minLength: 1, maxLength: 3 } },
            },
            implementation:
              "function(args){document.body.dataset.parameterToolRuns=String(Number(document.body.dataset.parameterToolRuns||0)+1);document.body.dataset.parameterToolResult=args.value;return args;}",
          },
        ]),
      },
    });
    providerServer.agentResponder = ({ prompt, messages }) => {
      if (!prompt.startsWith("PARAMETER_CUSTOM_")) return undefined;
      const index = messages.findLastIndex((m) => m.role === "user" && m.content === prompt);
      const results = messages.slice(index + 1).filter((m) => m.role === "tool");
      if (discovered && results.length === 0)
        return { name: "search_tools", args: { query: name } };
      if (results.length > (discovered ? 1 : 0)) return { content: "Custom response stored" };
      const args = { value: prompt.endsWith("INVALID") ? "1" : "abc" };
      return discovered ? { name: "call_tool", args: { name, arguments: args } } : { name, args };
    };
    const submit = async (prompt: string) => {
      await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
      await extension.page.getByRole("button", { name: "发送指令" }).click();
    };
    try {
      await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
      await submit("PARAMETER_CUSTOM_INVALID");
      await expect.poll(async () => (await extension.toolCalls(name))[0]?.status).toBe("failed");
      expect((await extension.toolCalls(name))[0]?.observation).toContain("invalid_arguments");
      expect((await extension.toolCalls(name))[0]?.approvalGrantId).toBeUndefined();
      await expect(extension.page.getByRole("heading", { name: "Agent 请求权限" })).toHaveCount(0);
      await expect(extension.page.locator("body")).not.toHaveAttribute(
        "data-parameter-tool-runs",
        /.+/u,
      );
      await expect
        .poll(async () => (await extension.runStatuses()).every((s) => s === "completed"))
        .toBe(true);
      const previousCalls = new Set((await extension.toolCalls(name)).map(({ id }) => id));
      await submit("PARAMETER_CUSTOM_VALID");
      await expect(extension.page.getByRole("button", { name: "批准并继续" })).toBeVisible();
      await extension.page.getByRole("button", { name: "批准并继续" }).click();
      await expect
        .poll(
          async () =>
            (await extension.toolCalls(name)).find(({ id }) => !previousCalls.has(id))?.status,
        )
        .toBe("committed");
      await expect(extension.page.locator("body")).toHaveAttribute("data-parameter-tool-runs", "1");
      await expect(extension.page.locator("body")).toHaveAttribute(
        "data-parameter-tool-result",
        "abc",
      );
    } finally {
      delete providerServer.agentResponder;
    }
  });
}

test("retains legacy Tool schemas and rejects cyclic validation without blocking the next request", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  await extension.configureProvider(providerServer.primaryUrl);
  const snapshot = await extension.rpc<{ extensions: Record<string, unknown> }>("settings.get", {});
  await extension.rpc("settings.extensions.save", {
    settings: {
      ...snapshot.extensions,
      globalToolsRaw: JSON.stringify([
        {
          name: "legacy_schema_fixture",
          description: "Legacy",
          parameters: {
            properties: { value: { type: "number" } },
            required: ["value"],
            additionalProperties: false,
          },
          implementation:
            "async(args)=>{document.body.dataset.legacySchemaResult=String(args.value);return args;}",
        },
        {
          name: "cyclic_schema_fixture",
          description: "Cyclic",
          parameters: {
            type: "object",
            properties: { value: { $ref: "#/$defs/node" } },
            $defs: { node: { anyOf: [{ $ref: "#/$defs/node" }, { $ref: "#/$defs/node" }] } },
          },
          implementation: "async()=>{document.body.dataset.invalidCyclicRan='yes';return 1;}",
        },
        {
          name: "bad_schema_fixture",
          description: "Bad",
          parameters: { type: "object", properties: { value: { format: "email" } } },
          implementation: "async()=>1",
        },
      ]),
    },
  });
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (!prompt.startsWith("BOUNDED_SCHEMA_")) return undefined;
    const user = messages.findLastIndex((m) => m.role === "user" && m.content === prompt);
    if (messages.slice(user + 1).some((m) => m.role === "tool"))
      return { content: "Schema response stored" };
    return prompt.endsWith("CYCLE")
      ? { name: "cyclic_schema_fixture", args: { value: 1 } }
      : { name: "legacy_schema_fixture", args: { value: 0.3 } };
  };
  const submit = async (prompt: string) => {
    await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
    await extension.page.getByRole("button", { name: "发送指令" }).click();
  };
  try {
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await submit("BOUNDED_SCHEMA_CYCLE");
    await expect
      .poll(async () => (await extension.toolCalls("cyclic_schema_fixture"))[0]?.status)
      .toBe("failed");
    expect(
      (await extension.toolCalls("cyclic_schema_fixture"))[0]?.approvalGrantId,
    ).toBeUndefined();
    await expect(extension.page.getByRole("heading", { name: "Agent 请求权限" })).toHaveCount(0);
    await expect
      .poll(async () => (await extension.runStatuses()).every((s) => s === "completed"))
      .toBe(true);
    await submit("BOUNDED_SCHEMA_LEGACY");
    await expect(extension.page.getByRole("button", { name: "批准并继续" })).toBeVisible();
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    await expect
      .poll(async () => (await extension.toolCalls("legacy_schema_fixture"))[0]?.status)
      .toBe("committed");
    await expect(extension.page.locator("body")).toHaveAttribute(
      "data-legacy-schema-result",
      "0.3",
    );
    await expect(extension.page.locator("body")).not.toHaveAttribute(
      "data-invalid-cyclic-ran",
      /.+/u,
    );
  } finally {
    delete providerServer.agentResponder;
  }
});
