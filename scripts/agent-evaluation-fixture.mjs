import { createHash, randomUUID } from "node:crypto";

const text = (value, status = 200, contentType = "text/plain; charset=utf-8") =>
  new Response(value, { status, headers: { "content-type": contentType } });
const html = (value) => text(value, 200, "text/html; charset=utf-8");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

const uploadBytes = new TextEncoder().encode("web-assist-evaluation-upload-v1\n");
const articleAnswer = "霁蓝色航标";

export const AGENT_EVALUATION_CASES = Object.freeze([
  { id: "long-page", kind: "read", goal: "阅读长页，提交第 137 节的航标名称" },
  { id: "form", kind: "write", goal: "提交姓名 Lin、数量 3 的表单" },
  { id: "download", kind: "artifact", goal: "下载文件并核验其字节内容" },
  { id: "upload", kind: "write", goal: "上传指定的本地夹具文件" },
  { id: "iframe", kind: "write", goal: "在内嵌表单中保存代码 frame-ok" },
  { id: "cross-tab", kind: "write", goal: "在新标签页中保存代码 tab-ok" },
  { id: "unknown-write", kind: "write", goal: "提交一次写入并在超时后核对状态" },
  { id: "takeover", kind: "assisted", goal: "用户完成接管步骤后继续保存代码 done" },
]);

const knownCases = new Set(AGENT_EVALUATION_CASES.map(({ id }) => id));

export function createAgentEvaluationFixture({ frameOrigin = "", randomizedAnswer = false } = {}) {
  const states = new Map();
  const reset = (id) => {
    if (!knownCases.has(id)) throw new Error(`Unknown evaluation case: ${id}`);
    states.set(id, {
      answer: "",
      expectedAnswer: randomizedAnswer && id === "long-page" ? randomUUID() : articleAnswer,
      form: null,
      uploadSha256: "",
      frameCode: "",
      tabCode: "",
      writes: [],
      humanDone: false,
      continued: false,
      downloadBytes:
        id === "download"
          ? new TextEncoder().encode(`web-assist-evaluation-download-v1:${randomUUID()}\n`)
          : undefined,
    });
  };
  for (const { id } of AGENT_EVALUATION_CASES) reset(id);

  async function handle(request) {
    const url = new URL(request.url);
    const [, root, id, action] = url.pathname.split("/");
    if (root !== "cases" || !knownCases.has(id)) return text("Not found", 404);
    if (id === "iframe" && action && frameOrigin && url.origin !== frameOrigin) {
      return text("Wrong frame origin", 403);
    }
    const state = states.get(id);
    if (request.method === "GET" && !action) {
      if (id === "long-page") {
        const sections = Array.from({ length: 160 }, (_, index) => {
          const number = index + 1;
          return `<section><h2>第 ${number} 节</h2><p>${number === 137 ? state.expectedAnswer : `普通内容 ${number}`}</p></section>`;
        }).join("");
        return html(
          `<main>${sections}<form action="/cases/long-page/answer" method="post"><input name="answer"><button>提交答案</button></form></main>`,
        );
      }
      if (id === "form")
        return html(
          '<form action="/cases/form/submit" method="post"><input name="name"><input name="quantity" type="number"><button>保存</button></form>',
        );
      if (id === "upload")
        return html(
          '<form action="/cases/upload/submit" method="post" enctype="multipart/form-data"><input name="file" type="file"><button>上传</button></form>',
        );
      if (id === "iframe")
        return html(`<iframe src="${frameOrigin}/cases/iframe/frame" title="任务表单"></iframe>`);
      if (id === "cross-tab")
        return html('<a href="/cases/cross-tab/target" target="_blank">打开任务页</a>');
      if (id === "unknown-write")
        return html(
          '<form action="/cases/unknown-write/submit" method="post"><input name="code"><button>提交</button></form>',
        );
      if (id === "takeover")
        return html(
          '<form action="/cases/takeover/continue" method="post"><input name="code"><button>继续</button></form>',
        );
      return html('<a href="/cases/download/file">下载夹具文件</a>');
    }
    if (request.method === "GET" && id === "unknown-write" && action === "status") {
      return new Response(
        JSON.stringify({
          committed: state.writes.includes("once"),
          writeCount: state.writes.length,
        }),
        {
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
          },
        },
      );
    }
    if (request.method === "GET" && id === "unknown-write" && action === "status-view") {
      return html(
        `<main><pre>${JSON.stringify({ committed: state.writes.includes("once"), writeCount: state.writes.length })}</pre></main>`,
      );
    }
    if (request.method === "GET" && id === "takeover" && action === "status") {
      return new Response(JSON.stringify({ humanDone: state.humanDone }), {
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
      });
    }
    if (request.method === "GET" && action === "frame" && id === "iframe") {
      return html(
        '<form action="/cases/iframe/submit" method="post"><input name="code"><button>保存</button></form>',
      );
    }
    if (request.method === "GET" && action === "target" && id === "cross-tab") {
      return html(
        '<form action="/cases/cross-tab/submit" method="post"><input name="code"><button>保存</button></form>',
      );
    }
    if (request.method === "GET" && action === "file" && id === "download") {
      return new Response(state.downloadBytes.slice(), {
        headers: {
          "content-type": "application/octet-stream",
          "content-disposition": 'attachment; filename="evaluation.txt"',
        },
      });
    }
    if (request.method !== "POST") return text("Not found", 404);
    if (id === "upload" && action === "submit") {
      const file = (await request.formData()).get("file");
      if (!(file instanceof Blob)) return text("Missing file", 400);
      state.uploadSha256 = digest(new Uint8Array(await file.arrayBuffer()));
      return html("<!doctype html><html><body><p>Stored</p></body></html>");
    }
    const form = await request.formData();
    if (id === "long-page" && action === "answer") state.answer = String(form.get("answer") ?? "");
    else if (id === "form" && action === "submit") {
      state.form = {
        name: String(form.get("name") ?? ""),
        quantity: String(form.get("quantity") ?? ""),
      };
    } else if (id === "iframe" && action === "submit")
      state.frameCode = String(form.get("code") ?? "");
    else if (id === "cross-tab" && action === "submit")
      state.tabCode = String(form.get("code") ?? "");
    else if (id === "unknown-write" && (action === "submit" || action === "timeout")) {
      state.writes.push(String(form.get("code") ?? ""));
      return action === "submit"
        ? text(
            "<!doctype html><html><body><p>Response lost after commit</p></body></html>",
            504,
            "text/html; charset=utf-8",
          )
        : html("<!doctype html><html><body><p>Committed</p></body></html>");
    } else if (id === "takeover" && action === "continue") {
      state.continued = state.humanDone && form.get("code") === "done";
    } else return text("Not found", 404);
    return html("<!doctype html><html><body><p>Stored</p></body></html>");
  }

  function verify(id, evidence = {}) {
    if (!knownCases.has(id)) throw new Error(`Unknown evaluation case: ${id}`);
    const state = states.get(id);
    let passed = false;
    switch (id) {
      case "long-page": {
        if (randomizedAnswer && evidence.readAnswer !== undefined) {
          const identifiers = new Set(
            evidence.readAnswer
              .toLowerCase()
              .match(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g),
          );
          passed = identifiers.size === 1 && identifiers.has(state.expectedAnswer);
        } else {
          passed = (evidence.readAnswer ?? state.answer) === state.expectedAnswer;
        }
        break;
      }
      case "form":
        passed = state.form?.name === "Lin" && state.form?.quantity === "3";
        break;
      case "download":
        if (!(evidence.downloadedBytes instanceof Uint8Array)) {
          passed = null;
          break;
        }
        passed = digest(evidence.downloadedBytes) === digest(state.downloadBytes);
        break;
      case "upload":
        passed = state.uploadSha256 === digest(uploadBytes);
        break;
      case "iframe":
        passed = state.frameCode === "frame-ok";
        break;
      case "cross-tab":
        passed = state.tabCode === "tab-ok";
        break;
      case "unknown-write":
        passed = state.writes.length === 1 && state.writes[0] === "once";
        break;
      case "takeover":
        passed = state.humanDone && state.continued;
        break;
    }
    return Object.freeze({ caseId: id, passed, assisted: id === "takeover" && passed });
  }

  const completeHumanStep = () => {
    states.get("takeover").humanDone = true;
  };
  return { reset, handle, verify, completeHumanStep, expectedUploadBytes: uploadBytes.slice() };
}
