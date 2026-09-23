// Frozen upstream FileSystem compatibility fixture. Update from ../web-assist-server/userscript when upstream changes.
  // ---------- FileSystem：本地、版本化、分块 IndexedDB 工作区（独立模块开始） ----------
  // FileSystem 不依赖远端 provider 或 OAuth。归档只通过下方显式的
  // exportArchive/importArchive 流接口访问它；这样测试可以单独抽取本段代码。
  const FILE_SYSTEM_CHUNK_BYTES = 256 * 1024;
  const FILE_SYSTEM_MAX_FILE_BYTES = 30 * 1024 * 1024;
  const FILE_SYSTEM_MAX_WORKSPACE_BYTES = 64 * 1024 * 1024;
  const FILE_SYSTEM_MAX_ORIGIN_BYTES = 128 * 1024 * 1024;
  const FILE_SYSTEM_DEFAULT_READ_TOKENS = 2_000;
  const FILE_SYSTEM_MAX_READ_TOKENS = 8_000;
  // 同一模型工具批次内所有 FileSystem read 共用的正文预算；单次 read 上限仍由
  // FILE_SYSTEM_MAX_READ_TOKENS 约束。预算只注入运行时 context，不修改模型原始参数记录。
  const FILE_SYSTEM_MODEL_ROUND_TOKENS = 8_000;
  const FILE_SYSTEM_MODEL_READ_MIN_TOKENS = 64;
  const FILE_SYSTEM_MAX_READ_BYTES = 32 * 1024;
  const FILE_SYSTEM_DEFAULT_SEARCH_BYTES = 8 * 1024 * 1024;
  const FILE_SYSTEM_MAX_SEARCH_MS = 1_000;
  const FILE_SYSTEM_MAX_PATH = 1_024;
  const WORKING_SET_STATUS_MAX_FILES = 8;
  const WORKING_SET_STATUS_MAX_TOKENS = 512;

  function fileSystemReadBudgetError(availableTokens, requiredTokens, metadataTokens) {
    return {
      ok: false,
      code: "file_read_budget_exceeded",
      error: `FileSystem read 超出本轮模型预算（可用 ${Math.max(0, Math.floor(Number(availableTokens) || 0))} token）`,
      availableTokens: Math.max(0, Math.floor(Number(availableTokens) || 0)),
      ...(Number.isFinite(Number(requiredTokens)) ? { requiredTokens: Math.max(0, Math.ceil(Number(requiredTokens))) } : {}),
      ...(Number.isFinite(Number(metadataTokens)) ? { metadataTokens: Math.max(0, Math.ceil(Number(metadataTokens))) } : {}),
    };
  }

  function fileSystemReadProjection(result, context = {}) {
    const descriptor = getToolDescriptor("file_system") || { name: "file_system", outputTrust: "generated-data" };
    const serialized = serializeToolResultForApi(result, descriptor, {
      ...context,
      callId: context.callId || context.invocationId || "",
    });
    return { serialized, tokens: estimateTokens(serialized) };
  }

  async function executeBudgetedFileSystemRead(filesystem, args, filesystemContext, context = {}) {
    if (context.fileReadBudget === undefined || context.fileReadBudget === null) {
      return filesystem.execute(args, filesystemContext);
    }
    const availableTokens = Math.max(0, Math.floor(Number(context.fileReadBudget) || 0));
    if (!availableTokens) return fileSystemReadBudgetError(availableTokens);
    if (availableTokens < FILE_SYSTEM_MODEL_READ_MIN_TOKENS) {
      return fileSystemReadBudgetError(availableTokens, FILE_SYSTEM_MODEL_READ_MIN_TOKENS, FILE_SYSTEM_MODEL_READ_MIN_TOKENS);
    }
    const requestedTokens = Number(args.maxOutputTokens);
    const requestedLimit = Number.isFinite(requestedTokens) && requestedTokens > 0
      ? Math.floor(requestedTokens)
      : FILE_SYSTEM_DEFAULT_READ_TOKENS;
    let maxOutputTokens = Math.min(FILE_SYSTEM_MAX_READ_TOKENS, requestedLimit, availableTokens);
    if (maxOutputTokens < 1) return fileSystemReadBudgetError(availableTokens);
    let lastProjection = null;
    for (let attempt = 0; attempt < 9; attempt += 1) {
      const result = await filesystem.execute({ ...args, maxOutputTokens }, filesystemContext);
      if (!result || result.ok === false) return result;
      const projection = fileSystemReadProjection(result, context);
      lastProjection = projection;
      if (projection.tokens <= availableTokens) {
        const budgetState = context.fileReadBudgetState;
        if (budgetState && typeof budgetState === "object") {
          const used = Math.max(0, Math.ceil(projection.tokens));
          budgetState.consumed = Math.max(0, Number(budgetState.consumed) || 0) + used;
          budgetState.remaining = Math.max(0, (Number(budgetState.remaining) || 0) - used);
        }
        return result;
      }
      const bodyTokens = typeof result.content === "string" ? estimateTokens(result.content) : 0;
      const metadataTokens = Math.max(0, projection.tokens - bodyTokens);
      if (!bodyTokens || metadataTokens >= availableTokens || maxOutputTokens <= 1) {
        return fileSystemReadBudgetError(availableTokens, projection.tokens, metadataTokens);
      }
      const bodyBudget = Math.max(1, availableTokens - metadataTokens);
      const nextMax = Math.min(maxOutputTokens - 1, Math.floor(maxOutputTokens * bodyBudget / bodyTokens));
      if (nextMax < 1 || nextMax >= maxOutputTokens) {
        return fileSystemReadBudgetError(availableTokens, projection.tokens, metadataTokens);
      }
      maxOutputTokens = nextMax;
    }
    return fileSystemReadBudgetError(availableTokens, lastProjection?.tokens, undefined);
  }

  function createFileSystemModelReadBudget() {
    return { remaining: FILE_SYSTEM_MODEL_ROUND_TOKENS, consumed: 0 };
  }

  function resolveFileSystemModelReadBudget(conversation, messages, toolsSnapshot, configSnapshot, sharedBudget) {
    const budget = sharedBudget && typeof sharedBudget === "object"
      ? sharedBudget
      : createFileSystemModelReadBudget();
    const calibrationFactor = Math.max(1, resolveContextCalibrationFactor(conversation, configSnapshot || chatSettings));
    const contextWindow = resolveContextWindow(
      configSnapshot && Object.prototype.hasOwnProperty.call(configSnapshot, "contextWindow")
        ? configSnapshot.contextWindow
        : chatSettings.contextWindow,
      configSnapshot || chatSettings,
    );
    let remainingContext = 0;
    try {
      remainingContext = Math.max(
        0,
        resolveContextInputLimit(contextWindow) - estimateRequestTokens(
          conversation,
          messages,
          toolsSnapshot,
          configSnapshot || chatSettings,
        ),
      );
    } catch (error) {
      remainingContext = 0;
    }
    const contextBudget = Math.max(0, Math.floor(remainingContext / calibrationFactor));
    return Math.max(0, Math.min(
      Math.max(0, Math.floor(Number(budget.remaining) || 0)),
      contextBudget,
    ));
  }

  function fileSystemError(code, message, details = {}) {
    const error = new Error(message);
    error.code = code;
    Object.assign(error, details);
    return error;
  }

  async function fileSystemReadCompleteTextRange(readPage, firstPage) {
    let page = firstPage;
    const firstRange = page?.range;
    let text = page?.content || "";
    while (!page?.complete) {
      if (!page?.nextCursor) throw fileSystemError("version_unavailable", "范围读取未返回继续游标");
      const next = await readPage(page.nextCursor);
      const previousEnd = Number(page.range?.end);
      const nextEnd = Number(next?.range?.end);
      if (!Number.isSafeInteger(previousEnd) || !Number.isSafeInteger(nextEnd) || nextEnd <= previousEnd) {
        throw fileSystemError("version_unavailable", "范围读取游标未推进");
      }
      text += next?.content || "";
      page = next;
    }
    return { text, firstRange, page };
  }

  function fileSystemNormalizeError(error) {
    if (error?.name === "QuotaExceededError" || Number(error?.code) === 22) {
      return fileSystemError("storage_quota_exceeded", "FileSystem 配额不足", { cause: error });
    }
    if (error?.code) return error;
    return error;
  }

  function fileSystemClone(value) {
    if (typeof structuredClone === "function") return structuredClone(value);
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function fileSystemNow(deps) {
    const value = typeof deps.now === "function" ? deps.now() : Date.now();
    return Number.isFinite(Number(value)) ? Number(value) : Date.now();
  }

  function fileSystemAbortError(signal) {
    if (!signal?.aborted) return null;
    const reason = signal.reason;
    const error = new Error(reason instanceof Error ? reason.message : String(reason || "FileSystem 操作已取消"));
    error.name = "AbortError";
    error.code = "cancelled";
    return error;
  }

  function fileSystemAssertSignal(signal) {
    const error = fileSystemAbortError(signal);
    if (error) throw error;
  }

  function fileSystemValidatePath(value, { directory = false } = {}) {
    if (typeof value !== "string" || value.length > FILE_SYSTEM_MAX_PATH || value.includes("\\") || value.includes("\u0000") ||
        Array.from(value).some((character) => { const code = character.charCodeAt(0); return code <= 31 || code === 127; })) {
      throw fileSystemError("file_path_invalid", "FileSystem path 必须是安全的相对路径");
    }
    const normalized = directory ? value.replace(/\/+$/, "") : value;
    if (!normalized) {
      if (directory) return "";
      throw fileSystemError("file_path_invalid", "文件 path 不能为空");
    }
    if (normalized.startsWith("/") || normalized.split("/").some((segment) => !segment || segment === "." || segment === "..")) {
      throw fileSystemError("file_path_invalid", "FileSystem path 必须是安全的相对路径");
    }
    return normalized;
  }

  function fileSystemContext(deps, input = {}) {
    const rawWorkspaceId = input.workspaceId;
    const workspaceId = rawWorkspaceId == null || rawWorkspaceId === "" ? "" : String(rawWorkspaceId);
    if (!workspaceId || workspaceId.length > 512 || (workspaceId === "*" && input.privileged !== true)) throw fileSystemError("file_scope_denied", "必须由宿主提供受限 workspaceId");
    const allowed = input.allowedFileRefs == null ? null : new Set(
      (Array.isArray(input.allowedFileRefs) || input.allowedFileRefs instanceof Set)
        ? [...input.allowedFileRefs].map((value) => String(value))
        : [],
    );
    return {
      ...input,
      workspaceId,
      ownerConvId: input.ownerConvId == null ? (input.convId == null ? null : String(input.convId)) : String(input.ownerConvId),
      convId: input.convId == null ? null : String(input.convId),
      generation: input.generation == null ? null : String(input.generation),
      allowedFileRefs: allowed,
      signal: input.signal || null,
    };
  }

  function fileSystemAllowedRef(ctx, fileRef) {
    return !ctx.allowedFileRefs || ctx.allowedFileRefs.has(String(fileRef));
  }

  function fileSystemAssertAllowed(ctx, fileRef) {
    if (!fileSystemAllowedRef(ctx, fileRef)) throw fileSystemError("file_scope_denied", "文件引用不在当前调用授权范围内");
  }

  function fileSystemAssertWritable(deps, ctx) {
    fileSystemAssertSignal(ctx.signal);
    if (typeof deps.assertWritable === "function") return deps.assertWritable(ctx);
    return undefined;
  }

  function fileSystemRequest(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(fileSystemNormalizeError(request.error || new Error("IndexedDB request failed")));
    });
  }

  function fileSystemTransactionDone(transaction) {
    return new Promise((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error("IndexedDB transaction failed"));
      transaction.onabort = () => reject(transaction.error || new Error("IndexedDB transaction aborted"));
    });
  }

  async function fileSystemTransaction(db, stores, mode, callback) {
    let transaction;
    try {
      transaction = db.transaction(stores, mode);
    } catch (error) {
      const normalized = fileSystemNormalizeError(error);
      if (normalized?.code) throw normalized;
      throw fileSystemError("storage_unavailable", `FileSystem 数据库不可用：${error?.message || String(error)}`);
    }
    const done = fileSystemTransactionDone(transaction);
    try {
      const result = await callback(transaction);
      await done;
      return result;
    } catch (error) {
      try { transaction.abort(); } catch (abortError) {}
      await done.catch(() => {});
      throw fileSystemNormalizeError(error);
    }
  }

  function fileSystemHex(bytes) {
    return [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
  }

  async function fileSystemHash(deps, bytes) {
    const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    if (typeof deps.hash === "function") {
      const value = await deps.hash(input);
      if (typeof value === "string" && value) return value.toLowerCase();
      if (value instanceof ArrayBuffer) return fileSystemHex(new Uint8Array(value));
      if (ArrayBuffer.isView(value)) return fileSystemHex(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    }
    const cryptoObject = typeof globalThis !== "undefined" ? globalThis.crypto : null;
    if (cryptoObject?.subtle?.digest) {
      const digest = await cryptoObject.subtle.digest("SHA-256", input);
      return fileSystemHex(new Uint8Array(digest));
    }
    // 某些浏览器隔离上下文没有 WebCrypto，仍使用标准 SHA-256，不能用弱 hash 冒充内容校验。
    const constants = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    const paddedLength = Math.ceil((input.length + 9) / 64) * 64;
    const padded = new Uint8Array(paddedLength);
    padded.set(input);
    padded[input.length] = 0x80;
    const view = new DataView(padded.buffer);
    const bitLength = input.length * 8;
    view.setUint32(paddedLength - 4, bitLength >>> 0);
    view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000) >>> 0);
    let h0 = 0x6a09e667; let h1 = 0xbb67ae85; let h2 = 0x3c6ef372; let h3 = 0xa54ff53a;
    let h4 = 0x510e527f; let h5 = 0x9b05688c; let h6 = 0x1f83d9ab; let h7 = 0x5be0cd19;
    const schedule = new Uint32Array(64);
    for (let offset = 0; offset < padded.length; offset += 64) {
      for (let index = 0; index < 16; index += 1) schedule[index] = view.getUint32(offset + index * 4);
      for (let index = 16; index < 64; index += 1) {
        const value = schedule[index - 15];
        const gamma0 = ((value >>> 7) | (value << 25)) ^ ((value >>> 18) | (value << 14)) ^ (value >>> 3);
        const prior = schedule[index - 2];
        const gamma1 = ((prior >>> 17) | (prior << 15)) ^ ((prior >>> 19) | (prior << 13)) ^ (prior >>> 10);
        schedule[index] = (schedule[index - 16] + gamma0 + schedule[index - 7] + gamma1) >>> 0;
      }
      let a = h0; let b = h1; let c = h2; let d = h3; let e = h4; let f = h5; let g = h6; let h = h7;
      for (let index = 0; index < 64; index += 1) {
        const sigma1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const choice = (e & f) ^ (~e & g);
        const temp1 = (h + sigma1 + choice + constants[index] + schedule[index]) >>> 0;
        const sigma0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const majority = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (sigma0 + majority) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0; d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map((value) => value.toString(16).padStart(8, "0")).join("");
  }

  function fileSystemStable(value) {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(fileSystemStable);
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, fileSystemStable(value[key])]));
  }

  function fileSystemRowsEqual(left, right) {
    const normalize = (rows) => (Array.isArray(rows) ? rows : [])
      .map((row) => JSON.stringify(fileSystemStable(row)))
      .sort();
    return JSON.stringify(normalize(left)) === JSON.stringify(normalize(right));
  }

  async function fileSystemFingerprint(deps, value) {
    return fileSystemHash(deps, new TextEncoder().encode(JSON.stringify(fileSystemStable(value))));
  }

  function fileSystemMakeId(deps, prefix) {
    const supplied = typeof deps.makeId === "function" ? deps.makeId(prefix) : null;
    if (supplied != null && String(supplied)) return `${prefix}_${String(supplied).replace(/[^A-Za-z0-9_-]/g, "")}`;
    const bytes = new Uint8Array(16);
    const cryptoObject = typeof globalThis !== "undefined" ? globalThis.crypto : null;
    if (cryptoObject?.getRandomValues) cryptoObject.getRandomValues(bytes);
    else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
    return `${prefix}_${fileSystemHex(bytes)}_${Date.now().toString(36)}`;
  }

  async function fileSystemBytes(value) {
    if (value instanceof Uint8Array) return new Uint8Array(value);
    if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
    if (typeof Blob !== "undefined" && value instanceof Blob) return new Uint8Array(await value.arrayBuffer());
    // File/Blob 可能来自 iframe 或测试 realm，不能依赖本 realm 的 instanceof。
    if (value && typeof value.arrayBuffer === "function" && (typeof value.size === "number" || typeof value.type === "string")) {
      return new Uint8Array(await value.arrayBuffer());
    }
    if (typeof value === "string") return new TextEncoder().encode(value);
    throw fileSystemError("file_source_invalid", "FileSystem 输入必须是文本、Blob 或字节数组");
  }

  function fileSystemIsTextType(contentType, encoding) {
    if (encoding && encoding.toLowerCase() !== "utf-8" && encoding.toLowerCase() !== "utf8") return false;
    return /^(text\/|application\/(json|javascript|xml|x-ndjson)|(?:application|text)\/.+\+json$|(?:application|text)\/.+\+xml$)/i.test(String(contentType || ""));
  }

  function fileSystemIsAllowedSourceRef(sourceRef) {
    if (!sourceRef || typeof sourceRef !== "object" || Array.isArray(sourceRef)) return false;
    const kind = String(sourceRef.kind || "").toLowerCase();
    if (!kind || /^(url|uri|remote|drive|server|http|https|shell|path:)/.test(kind)) return false;
    return new Set(["local", "local_file", "file", "file_version", "page_text", "model_result", "upload", "upload_attachment", "attachment", "text", "result", "capture", "source"]).has(kind);
  }

  function fileSystemBase64(bytes) {
    const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let output = "";
    for (let index = 0; index < input.length; index += 3) {
      const a = input[index];
      const b = index + 1 < input.length ? input[index + 1] : 0;
      const c = index + 2 < input.length ? input[index + 2] : 0;
      output += alphabet[a >> 2];
      output += alphabet[((a & 3) << 4) | (b >> 4)];
      output += index + 1 < input.length ? alphabet[((b & 15) << 2) | (c >> 6)] : "=";
      output += index + 2 < input.length ? alphabet[c & 63] : "=";
    }
    return output;
  }

  function fileSystemFromBase64(value) {
    if (typeof value !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) throw fileSystemError("archive_invalid", "归档分块 base64 无效");
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const output = new Uint8Array(Math.max(0, (value.length / 4) * 3 - (value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0)));
    let offset = 0;
    for (let index = 0; index < value.length; index += 4) {
      const a = alphabet.indexOf(value[index]);
      const b = alphabet.indexOf(value[index + 1]);
      const c = value[index + 2] === "=" ? 0 : alphabet.indexOf(value[index + 2]);
      const d = value[index + 3] === "=" ? 0 : alphabet.indexOf(value[index + 3]);
      output[offset++] = (a << 2) | (b >> 4);
      if (offset < output.length) output[offset++] = ((b & 15) << 4) | (c >> 2);
      if (offset < output.length) output[offset++] = ((c & 3) << 6) | d;
    }
    return output;
  }

  function fileSystemEncodeCursor(value) {
    return encodeURIComponent(JSON.stringify(value));
  }

  function fileSystemDecodeCursor(value) {
    if (typeof value !== "string" || !value || value.length > 64 * 1024) throw fileSystemError("cursor_invalid", "FileSystem cursor 无效");
    try {
      const decoded = JSON.parse(decodeURIComponent(value));
      if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) throw new Error("shape");
      return decoded;
    } catch (error) {
      throw fileSystemError("cursor_invalid", "FileSystem cursor 无效");
    }
  }

  function fileSystemTextStats(bytes, isText) {
    if (!isText) return { text: null, chars: null, lines: null };
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (error) {
      throw fileSystemError("file_content_invalid", "UTF-8 文件正文无效", { cause: error });
    }
    return { text, chars: text.length, lines: text ? text.split("\n").length : 0 };
  }

  async function fileSystemPreparePayload(deps, args, ctx, { requireText = false } = {}) {
    fileSystemAssertSignal(ctx.signal);
    const hasContent = Object.prototype.hasOwnProperty.call(args || {}, "content");
    const hasSource = Object.prototype.hasOwnProperty.call(args || {}, "sourceRef");
    if (hasContent && hasSource) throw fileSystemError("file_source_invalid", "content 与 sourceRef 不能同时提供");
    let source = null;
    let input = hasContent ? args.content : undefined;
    let sourceRef = hasSource ? args.sourceRef : null;
    if (hasSource) {
      if (!fileSystemIsAllowedSourceRef(sourceRef)) throw fileSystemError("file_source_denied", "sourceRef 必须由宿主解析为本地已授权内容");
      const sourceKind = String(sourceRef.kind || "").toLowerCase();
      const localSource = new Set(["local", "local_file", "file", "file_version"]).has(sourceKind) && (sourceRef.fileRef != null || sourceRef.ref != null || sourceRef.path != null);
      if (localSource) {
        if (typeof deps.resolveLocalSource !== "function") throw fileSystemError("file_source_denied", "本地 sourceRef 必须由 FileSystem 宿主解析");
        source = await deps.resolveLocalSource(fileSystemClone(sourceRef), ctx);
      }
      else {
        if (typeof deps.resolveSource !== "function") throw fileSystemError("file_source_denied", "sourceRef 必须由宿主解析为本地已授权内容");
        source = await deps.resolveSource(fileSystemClone(sourceRef), ctx);
      }
      fileSystemAssertSignal(ctx.signal);
      if (source && typeof source === "object" && !Array.isArray(source) && !(source instanceof Uint8Array) && !(source instanceof ArrayBuffer) && !(typeof Blob !== "undefined" && source instanceof Blob)) {
        if (Object.prototype.hasOwnProperty.call(source, "contentType") && args.contentType == null) args = { ...args, contentType: source.contentType };
        if (Object.prototype.hasOwnProperty.call(source, "encoding") && args.encoding == null) args = { ...args, encoding: source.encoding };
        if (Object.prototype.hasOwnProperty.call(source, "capture")) args = { ...args, capture: source.capture };
        if (Object.prototype.hasOwnProperty.call(source, "source")) args = { ...args, source: source.source };
        input = Object.prototype.hasOwnProperty.call(source, "data") ? source.data : source.content;
      } else {
        input = source;
      }
    }
    if (input === undefined) throw fileSystemError("file_source_invalid", "必须提供 content 或 sourceRef");
    const contentType = String(args.contentType || (typeof input === "string" ? "text/plain" : "application/octet-stream"));
    const encoding = args.encoding == null ? (fileSystemIsTextType(contentType) ? "utf-8" : undefined) : String(args.encoding);
    const declaredBytes = input && typeof Blob !== "undefined" && input instanceof Blob
      ? input.size
      : input instanceof ArrayBuffer
        ? input.byteLength
        : ArrayBuffer.isView(input)
          ? input.byteLength
          : null;
    if (declaredBytes != null && declaredBytes > FILE_SYSTEM_MAX_FILE_BYTES) throw fileSystemError("file_too_large", "单文件不能超过 30 MiB");
    const bytes = await fileSystemBytes(input);
    fileSystemAssertSignal(ctx.signal);
    if (bytes.byteLength > FILE_SYSTEM_MAX_FILE_BYTES) throw fileSystemError("file_too_large", "单文件不能超过 30 MiB");
    const isText = fileSystemIsTextType(contentType, encoding);
    if (requireText && !isText) throw fileSystemError("file_not_text", "该操作只支持 UTF-8 文本文件");
    const stats = fileSystemTextStats(bytes, isText);
    const normalizedContentType = contentType.toLowerCase();
    if ((normalizedContentType === "application/json" || normalizedContentType.endsWith("+json")) && stats.text != null) {
      try { JSON.parse(stats.text); } catch (error) { throw fileSystemError("file_content_invalid", "JSON 文件正文无效"); }
    }
    const contentHash = await fileSystemHash(deps, bytes);
    const chunks = [];
    for (let offset = 0, index = 0; offset < bytes.byteLength; offset += FILE_SYSTEM_CHUNK_BYTES, index += 1) {
      fileSystemAssertSignal(ctx.signal);
      const data = bytes.slice(offset, Math.min(bytes.byteLength, offset + FILE_SYSTEM_CHUNK_BYTES));
      chunks.push({ chunkIndex: index, bytes: data.byteLength, hash: await fileSystemHash(deps, data), data });
    }
    return {
      bytes,
      chunks,
      bytesLength: bytes.byteLength,
      contentHash,
      contentType,
      encoding: isText ? "utf-8" : undefined,
      isText,
      chars: stats.chars,
      lines: stats.lines,
      source: args.source || (sourceRef ? { kind: String(sourceRef.kind), ref: sourceRef.ref || sourceRef.id || null } : { kind: "local" }),
      capture: args.capture && typeof args.capture === "object" ? fileSystemClone(args.capture) : { complete: true },
    };
  }

  function fileSystemPublicInfo(version, entry = null) {
    if (!version) throw fileSystemError("version_unavailable", "文件版本不可用");
    return {
      fileRef: String(version.fileRef),
      scope: "local-origin",
      storageKind: "browser-indexeddb",
      path: String(version.path),
      revision: String(version.revision),
      contentHash: version.contentHash,
      contentType: String(version.contentType || "application/octet-stream"),
      ...(version.encoding ? { encoding: version.encoding } : {}),
      bytes: Number(version.bytes) || 0,
      updatedAt: Number(version.updatedAt) || 0,
      retention: version.retention || "referenced",
      durability: "persistent",
      source: fileSystemClone(version.source || { kind: "local" }),
      capture: fileSystemClone(version.capture || { complete: true }),
      ...(Number.isSafeInteger(version.chars) ? { chars: version.chars } : {}),
      ...(Number.isSafeInteger(version.lines) ? { lines: version.lines } : {}),
      ...(entry?.deletedAt ? { removedAt: entry.deletedAt } : {}),
    };
  }

  function fileSystemVersionRecord({ ctx, path, fileId, versionId, revision, fileRef, payload, now, generation, staged = false }) {
    return {
      workspaceId: ctx.workspaceId,
      path,
      fileId,
      versionId,
      revision,
      fileRef,
      bytes: payload.bytesLength,
      contentHash: payload.contentHash,
      contentType: payload.contentType,
      ...(payload.encoding ? { encoding: payload.encoding } : {}),
      isText: payload.isText,
      chars: payload.chars,
      lines: payload.lines,
      chunks: payload.chunks.map(({ chunkIndex, bytes, hash }) => ({ chunkIndex, bytes, hash })),
      chunkCount: payload.chunks.length,
      createdAt: now,
      updatedAt: now,
      generation: generation == null ? null : String(generation),
      source: fileSystemClone(payload.source),
      capture: fileSystemClone(payload.capture),
      retention: "referenced",
      staged: staged === true,
    };
  }

  /**
   * Browser IndexedDB adapter implementation. The public FileSystem factory
   * below only accepts the semantic adapter surface returned here.
   */
  function createBrowserIndexedDBFileSystemAdapter(options = {}) {
    if (!options || typeof options.getDatabase !== "function") {
      throw fileSystemError("storage_unavailable", "Browser IndexedDB adapter 必须提供 getDatabase");
    }
    const deps = options;
    let dbPromise = null;
    const stores = ["fileEntries", "fileVersions", "fileChunks", "fileOperations", "fileReferences"];
    const exportLockId = "__export_lock__";
    const recoveryLockId = "__recovery_lock__";
    const leaseMs = 5 * 60 * 1000;
    const changed = (event) => {
      try { deps.onChange?.(fileSystemClone(event)); } catch (error) {}
    };
    const getDb = async () => {
      if (!dbPromise) {
        dbPromise = Promise.resolve().then(() => deps.getDatabase()).then((db) => {
          if (!db || typeof db.transaction !== "function") throw fileSystemError("storage_unavailable", "共享 IndexedDB 连接无效");
          for (const name of stores) if (!db.objectStoreNames?.contains?.(name)) throw fileSystemError("storage_unavailable", `共享数据库缺少 FileSystem store：${name}`);
          return db;
        }).catch((error) => {
          dbPromise = null;
          const normalized = fileSystemNormalizeError(error);
          if (normalized?.code) throw normalized;
          throw fileSystemError("storage_unavailable", `FileSystem 数据库不可用：${error?.message || String(error)}`);
        });
      }
      return dbPromise;
    };
    const lockKey = (workspaceId, operationId) => [String(workspaceId), String(operationId)];
    const activeExportLock = (row) => row?.status === "exporting" && Number(row.expiresAt) > fileSystemNow(deps);
    const exportReservations = async (operations, workspaceId) => {
      if (String(workspaceId) === "*") {
        const rows = await fileSystemRequest(operations.index("workspaceId").getAll());
        return rows.filter((row) => row?.operationId === exportLockId);
      }
      return [
        await fileSystemRequest(operations.get(lockKey(workspaceId, exportLockId))),
        await fileSystemRequest(operations.get(lockKey("*", exportLockId))),
      ].filter(Boolean);
    };
    const clearExpiredExportReservations = (operations, rows) => {
      for (const row of rows) {
        if (!activeExportLock(row)) operations.delete(lockKey(row.workspaceId, exportLockId));
      }
    };
    const assertNoExportReservation = async (tx, workspaceId) => {
      const operations = tx.objectStore("fileOperations");
      const rows = await exportReservations(operations, workspaceId);
      if (rows.some(activeExportLock)) throw fileSystemError("workspace_busy", "FileSystem 正在导出，暂不能清理或 finalize");
      clearExpiredExportReservations(operations, rows);
    };
    const acquireExportReservation = async (db, ctx) => {
      const token = fileSystemMakeId(deps, "export");
      const now = fileSystemNow(deps);
      const result = await fileSystemTransaction(db, ["fileOperations"], "readwrite", async (tx) => {
        const operations = tx.objectStore("fileOperations");
        const rows = await exportReservations(operations, ctx.workspaceId);
        if (rows.some(activeExportLock)) throw fileSystemError("workspace_busy", "FileSystem 已有导出正在进行");
        clearExpiredExportReservations(operations, rows);
        operations.put({ workspaceId: ctx.workspaceId, operationId: exportLockId, status: "exporting", token, expiresAt: now + leaseMs, updatedAt: now });
        return { token };
      });
      return result.token;
    };
    const renewExportReservation = async (db, ctx, token) => fileSystemTransaction(db, ["fileOperations"], "readwrite", async (tx) => {
      const operations = tx.objectStore("fileOperations");
      const key = lockKey(ctx.workspaceId, exportLockId);
      const row = await fileSystemRequest(operations.get(key));
      if (!row || row.token !== token || row.status !== "exporting") throw fileSystemError("workspace_busy", "FileSystem 导出租约已失效，请重试");
      const now = fileSystemNow(deps);
      operations.put({ ...row, expiresAt: now + leaseMs, updatedAt: now });
      return true;
    });
    const releaseExportReservation = async (db, ctx, token) => fileSystemTransaction(db, ["fileOperations"], "readwrite", async (tx) => {
      const operations = tx.objectStore("fileOperations");
      const key = lockKey(ctx.workspaceId, exportLockId);
      const row = await fileSystemRequest(operations.get(key));
      if (row?.token === token) operations.delete(key);
      return true;
    });
    const activeRecoveryLock = (row) => row?.status === "recovering" && Number(row.expiresAt) > fileSystemNow(deps);
    const acquireRecoveryLock = async (tx, ctx, token, operationId) => {
      const operations = tx.objectStore("fileOperations");
      const key = lockKey(ctx.workspaceId, recoveryLockId);
      const row = await fileSystemRequest(operations.get(key));
      if (activeRecoveryLock(row) && row.token !== token) throw fileSystemError("workspace_busy", "FileSystem 恢复操作正在其他标签页执行");
      operations.put({ workspaceId: ctx.workspaceId, operationId: recoveryLockId, status: "recovering", token, targetOperationId: operationId, expiresAt: fileSystemNow(deps) + leaseMs, updatedAt: fileSystemNow(deps) });
    };
    const releaseRecoveryLock = (tx, ctx, token) => {
      const operations = tx.objectStore("fileOperations");
      const key = lockKey(ctx.workspaceId, recoveryLockId);
      operations.delete(key);
    };
    const deleteImportedVersions = async (versionsStore, chunksStore, ctx, localVersions) => {
      for (const local of Object.values(localVersions || {})) {
        const versionId = String(local?.versionId || "");
        if (!versionId) continue;
        const version = await fileSystemRequest(versionsStore.get([ctx.workspaceId, versionId]));
        for (const chunk of version?.chunks || []) chunksStore.delete([ctx.workspaceId, versionId, chunk.chunkIndex]);
        versionsStore.delete([ctx.workspaceId, versionId]);
      }
    };
    const rollbackImportOperation = async (db, ctx, operationId) => fileSystemTransaction(
      db,
      ["fileEntries", "fileVersions", "fileChunks", "fileReferences", "fileOperations"],
      "readwrite",
      async (tx) => {
        const operations = tx.objectStore("fileOperations");
        const stage = await fileSystemRequest(operations.get([ctx.workspaceId, operationId]));
        if (!stage || stage.status === "finalized") {
          return { ok: true, rolledBack: false, committed: stage?.status === "finalized" || stage?.status === "committed", finalized: stage?.status === "finalized" };
        }
        if (stage.status !== "staged" && stage.status !== "committed") return { ok: true, rolledBack: false, committed: false };
        const token = fileSystemMakeId(deps, "recover");
        await acquireRecoveryLock(tx, ctx, token, operationId);
        const versions = tx.objectStore("fileVersions");
        const chunks = tx.objectStore("fileChunks");
        if (stage.status === "staged") {
          await deleteImportedVersions(versions, chunks, ctx, stage.stage?.localVersions);
          releaseRecoveryLock(tx, ctx, token);
          operations.delete([ctx.workspaceId, operationId]);
          return { ok: true, rolledBack: true, committed: false, generation: stage.stage?.previousGeneration ?? null };
        }

        await assertNoExportReservation(tx, ctx.workspaceId);
        const publishedEntries = stage.stage?.publishedEntries;
        const publishedReferences = stage.stage?.publishedReferences;
        if (!Array.isArray(publishedEntries) || !Array.isArray(publishedReferences)) {
          throw fileSystemError("recovery_state_unavailable", "已提交恢复缺少发布快照，无法安全回滚");
        }
        const entriesStore = tx.objectStore("fileEntries");
        const referencesStore = tx.objectStore("fileReferences");
        const currentEntries = await fileSystemRequest(entriesStore.index("workspaceId").getAll(ctx.workspaceId));
        if (!fileSystemRowsEqual(currentEntries, publishedEntries)) {
          throw fileSystemError("file_conflict", "已提交归档期间工作区发生写入，拒绝覆盖并发修改");
        }
        const currentReferences = await fileSystemRequest(referencesStore.index("workspaceId").getAll(ctx.workspaceId));
        if (!fileSystemRowsEqual(currentReferences, publishedReferences)) {
          throw fileSystemError("file_conflict", "已提交归档期间文件引用发生变化，拒绝覆盖并发修改");
        }
        const generationRow = await fileSystemRequest(operations.get([ctx.workspaceId, "__generation__"]));
        const currentGeneration = generationRow?.value == null ? null : String(generationRow.value);
        const publishedGeneration = stage.stage.publishedGeneration == null ? null : String(stage.stage.publishedGeneration);
        if (currentGeneration !== publishedGeneration) {
          throw fileSystemError("generation_conflict", "已提交归档期间 generation 发生变化，拒绝回滚", { currentGeneration, expectedGeneration: publishedGeneration });
        }
        for (const entry of currentEntries) entriesStore.delete([ctx.workspaceId, entry.path]);
        for (const entry of stage.stage.baselineEntries || []) entriesStore.put(fileSystemClone(entry));
        for (const reference of currentReferences) referencesStore.delete([ctx.workspaceId, reference.fileRef]);
        for (const reference of stage.stage.baselineReferences || []) referencesStore.put(fileSystemClone(reference));
        const previousGeneration = stage.stage.previousGeneration == null ? null : String(stage.stage.previousGeneration);
        if (previousGeneration == null) operations.delete([ctx.workspaceId, "__generation__"]);
        else operations.put({ workspaceId: ctx.workspaceId, operationId: "__generation__", status: "generation", value: previousGeneration, updatedAt: fileSystemNow(deps) });
        await deleteImportedVersions(versions, chunks, ctx, stage.stage.localVersions);
        releaseRecoveryLock(tx, ctx, token);
        operations.delete([ctx.workspaceId, operationId]);
        return { ok: true, rolledBack: true, committed: false, restored: true, generation: previousGeneration };
      },
    );
    const context = (ctx) => fileSystemContext(deps, ctx || {});
    const verifyGeneration = (ctx, record) => {
      if (ctx.generation != null && record?.generation != null && String(ctx.generation) !== String(record.generation)) {
        throw fileSystemError("cursor_stale", "文件属于其他归档 generation");
      }
    };
    const versionKey = (ctx, versionId) => [ctx.workspaceId, String(versionId)];
    const entryKey = (ctx, path) => [ctx.workspaceId, String(path)];
    const refKey = (ctx, fileRef) => [ctx.workspaceId, String(fileRef)];
    const getEntry = async (db, ctx, path, mode = "readonly") => fileSystemTransaction(db, ["fileEntries"], mode, async (tx) => {
      const row = await fileSystemRequest(tx.objectStore("fileEntries").get(entryKey(ctx, path)));
      return row ? fileSystemClone(row) : null;
    });
    const getVersion = async (db, ctx, versionId, mode = "readonly") => fileSystemTransaction(db, ["fileVersions"], mode, async (tx) => {
      const row = await fileSystemRequest(tx.objectStore("fileVersions").get(versionKey(ctx, versionId)));
      return row ? fileSystemClone(row) : null;
    });
    const getVersionByRef = async (db, ctx, fileRef) => fileSystemTransaction(db, ["fileVersions", "fileReferences"], "readonly", async (tx) => {
      const versions = tx.objectStore("fileVersions");
      const refs = tx.objectStore("fileReferences");
      const direct = await fileSystemRequest(versions.index("workspaceIdFileRef").get([ctx.workspaceId, String(fileRef)]));
      if (direct && direct.staged !== true) return { version: fileSystemClone(direct), requestedFileRef: String(fileRef), alias: false };
      const alias = await fileSystemRequest(refs.get(refKey(ctx, fileRef)));
      if (!alias || alias.staged === true || !alias.versionId) return null;
      const target = await fileSystemRequest(versions.get(versionKey(ctx, alias.versionId)));
      if (!target || target.staged === true) return null;
      return { version: fileSystemClone(target), requestedFileRef: String(fileRef), alias: true };
    });
    const resolveTarget = async (db, ctx, args = {}, { allowDeleted = false } = {}) => {
      const hasPath = args.path !== undefined && args.path !== null;
      const hasRef = args.fileRef !== undefined && args.fileRef !== null;
      if (hasPath === hasRef) throw fileSystemError("file_target_invalid", "path 与 fileRef 必须二选一");
      if (hasPath) {
        const path = fileSystemValidatePath(String(args.path));
        const entry = await getEntry(db, ctx, path);
        if (!entry || (entry.deletedAt && !allowDeleted)) throw fileSystemError("file_not_found", `文件不存在：${path}`);
        verifyGeneration(ctx, entry);
        const version = await getVersion(db, ctx, entry.currentVersionId);
        if (!version || version.staged === true) throw fileSystemError("file_not_found", `文件不存在：${path}`);
        verifyGeneration(ctx, version);
        if (ctx.allowedFileRefs && !fileSystemAllowedRef(ctx, version.fileRef)) throw fileSystemError("file_scope_denied", "当前调用没有该路径的文件引用授权");
        return { path, entry, version, requestedFileRef: version.fileRef, alias: false };
      }
      const fileRef = String(args.fileRef || "");
      if (!fileRef || fileRef.length > 4096) throw fileSystemError("file_target_invalid", "fileRef 无效");
      fileSystemAssertAllowed(ctx, fileRef);
      const resolved = await getVersionByRef(db, ctx, fileRef);
      if (!resolved) throw fileSystemError("file_not_found", "文件引用不存在");
      verifyGeneration(ctx, resolved.version);
      const entry = await getEntry(db, ctx, resolved.version.path);
      return { path: resolved.version.path, entry, version: resolved.version, requestedFileRef: resolved.requestedFileRef, alias: resolved.alias };
    };
    const loadChunks = async (db, ctx, version, indices = null) => {
      const selected = indices == null ? version.chunks.map((chunk) => chunk.chunkIndex) : [...new Set(indices)].sort((a, b) => a - b);
      if (!selected.length) return new Uint8Array();
      return fileSystemTransaction(db, ["fileChunks"], "readonly", async (tx) => {
        const store = tx.objectStore("fileChunks");
        const chunks = [];
        for (const index of selected) {
          fileSystemAssertSignal(ctx.signal);
          const row = await fileSystemRequest(store.get([ctx.workspaceId, version.versionId, index]));
          if (!row?.data) throw fileSystemError("version_unavailable", "文件分块不可用");
          const data = row.data instanceof Uint8Array ? new Uint8Array(row.data) : new Uint8Array(row.data);
          if (Number(row.bytes) !== data.byteLength) throw fileSystemError("version_unavailable", "文件分块大小不一致");
          chunks.push({ index, data });
        }
        const total = chunks.reduce((sum, row) => sum + row.data.byteLength, 0);
        const bytes = new Uint8Array(total);
        let offset = 0;
        for (const row of chunks) { bytes.set(row.data, offset); offset += row.data.byteLength; }
        return bytes;
      });
    };
    const loadAllBytes = async (db, ctx, version) => loadChunks(db, ctx, version);
    const loadByteRange = async (db, ctx, version, offset, limit) => {
      const start = Math.min(Number(version.bytes) || 0, Math.max(0, Number(offset) || 0));
      const end = Math.min(Number(version.bytes) || 0, start + Math.max(0, Number(limit) || 0));
      if (end <= start) return new Uint8Array();
      return fileSystemTransaction(db, ["fileChunks"], "readonly", async (tx) => {
        const store = tx.objectStore("fileChunks");
        const pieces = [];
        let chunkOffset = 0;
        for (const chunk of (version.chunks || []).slice().sort((a, b) => a.chunkIndex - b.chunkIndex)) {
          const chunkStart = chunkOffset;
          const chunkEnd = chunkOffset + Number(chunk.bytes || 0);
          chunkOffset = chunkEnd;
          if (chunkEnd <= start) continue;
          if (chunkStart >= end) break;
          fileSystemAssertSignal(ctx.signal);
          const row = await fileSystemRequest(store.get([ctx.workspaceId, version.versionId, chunk.chunkIndex]));
          if (!row?.data) throw fileSystemError("version_unavailable", "文件分块不可用");
          const data = row.data instanceof Uint8Array ? new Uint8Array(row.data) : new Uint8Array(row.data);
          if (Number(row.bytes) !== data.byteLength) throw fileSystemError("version_unavailable", "文件分块大小不一致");
          const localStart = Math.max(0, start - chunkStart);
          const localEnd = Math.min(data.byteLength, end - chunkStart);
          if (localEnd > localStart) pieces.push(data.slice(localStart, localEnd));
        }
        const output = new Uint8Array(pieces.reduce((total, piece) => total + piece.byteLength, 0));
        let outputOffset = 0;
        for (const piece of pieces) { output.set(piece, outputOffset); outputOffset += piece.byteLength; }
        return output;
      });
    };
    const tokenCount = async (value) => {
      if (typeof deps.estimateTokens === "function") {
        const estimate = await deps.estimateTokens(value);
        if (Number.isFinite(Number(estimate))) return Math.max(0, Number(estimate));
      }
      return Math.ceil(String(value || "").length / 4);
    };
    const boundedText = async (text, maxTokens, maxBytes) => {
      let end = String(text || "").length;
      const capBytes = Math.min(FILE_SYSTEM_MAX_READ_BYTES, Math.max(1, Number(maxBytes) || FILE_SYSTEM_MAX_READ_BYTES));
      const capTokens = Math.min(FILE_SYSTEM_MAX_READ_TOKENS, Math.max(1, Number(maxTokens) || FILE_SYSTEM_DEFAULT_READ_TOKENS));
      while (end > 0) {
        const candidate = String(text || "").slice(0, end);
        if (new TextEncoder().encode(candidate).byteLength <= capBytes && await tokenCount(candidate) <= capTokens) break;
        end = Math.max(0, end - Math.max(1, Math.ceil(end * 0.08)));
      }
      if (end < String(text || "").length && end > 0) {
        const low = String(text)[end - 1]?.charCodeAt(0);
        const high = String(text)[end]?.charCodeAt(0);
        if (low >= 0xd800 && low <= 0xdbff && high >= 0xdc00 && high <= 0xdfff) end -= 1;
      }
      return { text: String(text || "").slice(0, end), complete: end >= String(text || "").length };
    };
    const fitTextToBudget = async (value, capBytes, capTokens) => {
      const text = String(value || "");
      const encoder = new TextEncoder();
      const fits = async (end) => {
        const candidate = text.slice(0, end);
        return encoder.encode(candidate).byteLength <= capBytes && await tokenCount(candidate) <= capTokens;
      };
      if (await fits(text.length)) return { text, complete: true };
      let low = 0;
      let high = text.length;
      let best = 0;
      while (low <= high) {
        const middle = Math.floor((low + high) / 2);
        let end = middle;
        if (end > 0 && end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff && text.charCodeAt(end) >= 0xdc00 && text.charCodeAt(end) <= 0xdfff) end -= 1;
        if (await fits(end)) {
          best = end;
          low = Math.max(end + 1, middle + 1);
        } else high = middle - 1;
      }
      // A single code point may exceed an unusually small caller budget. Consume it
      // anyway so the cursor makes progress instead of returning the same page forever.
      if (best === 0 && text.length) best = text.codePointAt(0) > 0xffff ? Math.min(2, text.length) : 1;
      return { text: text.slice(0, best), complete: false };
    };
    const fitTextToBytes = (value, capBytes) => {
      const text = String(value || "");
      const encoder = new TextEncoder();
      if (encoder.encode(text).byteLength <= capBytes) return { text, complete: true };
      let low = 0;
      let high = text.length;
      let best = 0;
      while (low <= high) {
        const middle = Math.floor((low + high) / 2);
        let end = middle;
        if (end > 0 && end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff && text.charCodeAt(end) >= 0xdc00 && text.charCodeAt(end) <= 0xdfff) end -= 1;
        if (encoder.encode(text.slice(0, end)).byteLength <= capBytes) {
          best = end;
          low = Math.max(end + 1, middle + 1);
        } else high = middle - 1;
      }
      if (best === 0 && text.length) best = text.codePointAt(0) > 0xffff ? Math.min(2, text.length) : 1;
      return { text: text.slice(0, best), complete: false };
    };
    const streamReadText = async (db, ctx, version, range, maxTokens, maxBytes) => {
      const lineMode = range?.startLine !== undefined || range?.endLine !== undefined;
      const startLine = lineMode ? Number(range?.startLine == null ? 1 : range.startLine) : 1;
      const endLine = lineMode ? Number(range?.endLine == null ? Number.POSITIVE_INFINITY : range.endLine) : Number.POSITIVE_INFINITY;
      const baseOffset = lineMode ? 0 : Number(range?.offset == null ? 0 : range.offset);
      const continuationOffset = range?.continuationOffset == null ? null : Number(range.continuationOffset);
      const requestedStart = lineMode ? (continuationOffset == null ? 0 : continuationOffset) : (continuationOffset == null ? baseOffset : continuationOffset);
      const requestedEnd = lineMode ? Number.POSITIVE_INFINITY : baseOffset + Number(range?.limit == null ? Number.MAX_SAFE_INTEGER : range.limit);
      if (lineMode && startLine > Number(version.lines || 0)) throw fileSystemError("range_invalid", "startLine 超出文件行数");
      const capBytes = Math.min(FILE_SYSTEM_MAX_READ_BYTES, Math.max(1, Number(maxBytes) || FILE_SYSTEM_MAX_READ_BYTES));
      const capTokens = Math.min(FILE_SYSTEM_MAX_READ_TOKENS, Math.max(1, Number(maxTokens) || FILE_SYSTEM_DEFAULT_READ_TOKENS));
      return fileSystemTransaction(db, ["fileChunks"], "readonly", async (tx) => {
        const store = tx.objectStore("fileChunks");
        const decoder = new TextDecoder("utf-8", { fatal: true });
        let globalOffset = 0;
        let currentLine = 1;
        let previousChar = "";
        let previousOffset = -1;
        let output = "";
        let outputPositions = [];
        let outputStart = null;
        let outputEnd = requestedStart;
        let outputStartLine = null;
        let outputEndLine = null;
        let stoppedByBudget = false;
        let reachedTarget = false;
        let pendingSurrogate = false;
        const consume = async (part) => {
          let selectedText = "";
          const positions = [];
          const positionLines = [];
          let selectedStartLine = null;
          for (let index = 0; index < part.length; index += 1) {
            const position = globalOffset;
            const character = part[index];
            const isLowSurrogate = character.charCodeAt(0) >= 0xdc00 && character.charCodeAt(0) <= 0xdfff;
            const shouldSelect = lineMode
              ? currentLine >= startLine && currentLine <= endLine && position >= requestedStart
              : position >= requestedStart && (position < requestedEnd || (pendingSurrogate && isLowSurrogate));
            if (shouldSelect) {
              const prefix = !output && !selectedText && character.charCodeAt(0) >= 0xdc00 && character.charCodeAt(0) <= 0xdfff && previousChar.charCodeAt(0) >= 0xd800 && previousChar.charCodeAt(0) <= 0xdbff ? previousChar : "";
              if (prefix) {
                selectedText += prefix;
                positions.push(previousOffset);
                positionLines.push(currentLine);
              }
              if (selectedStartLine == null) selectedStartLine = currentLine;
              selectedText += character;
              positions.push(position);
              positionLines.push(currentLine);
            }
            globalOffset += 1;
            if (character === "\n") currentLine += 1;
            previousChar = character;
            previousOffset = position;
            if (lineMode && currentLine > endLine) { reachedTarget = true; break; }
            if (!lineMode && globalOffset >= requestedEnd) {
              const isHighSurrogate = character.charCodeAt(0) >= 0xd800 && character.charCodeAt(0) <= 0xdbff;
              if (isHighSurrogate && index + 1 < part.length && part[index + 1].charCodeAt(0) >= 0xdc00 && part[index + 1].charCodeAt(0) <= 0xdfff) {
                pendingSurrogate = true;
              } else if (pendingSurrogate && isLowSurrogate) {
                pendingSurrogate = false;
                reachedTarget = true;
                break;
              } else {
                reachedTarget = true;
                break;
              }
            }
          }
          if (selectedText) {
            const priorLength = output.length;
            const bounded = await fitTextToBudget(`${output}${selectedText}`, capBytes, capTokens);
            output = bounded.text;
            const acceptedLength = Math.max(0, output.length - priorLength);
            if (outputStart == null && output.length) outputStart = positions[0] ?? requestedStart;
            if (outputStartLine == null && output.length) outputStartLine = selectedStartLine || startLine;
            if (acceptedLength > 0) {
              outputPositions.push(...positions.slice(0, acceptedLength));
              outputEndLine = positionLines[acceptedLength - 1] ?? outputEndLine ?? startLine;
              outputEnd = (outputPositions.at(-1) ?? (requestedStart - 1)) + 1;
            }
            if (!bounded.complete) stoppedByBudget = true;
          }
        };
        for (const chunk of (version.chunks || []).slice().sort((a, b) => a.chunkIndex - b.chunkIndex)) {
          fileSystemAssertSignal(ctx.signal);
          const row = await fileSystemRequest(store.get([ctx.workspaceId, version.versionId, chunk.chunkIndex]));
          if (!row?.data) throw fileSystemError("version_unavailable", "文件分块不可用");
          const data = row.data instanceof Uint8Array ? new Uint8Array(row.data) : new Uint8Array(row.data);
          let decoded;
          try { decoded = decoder.decode(data, { stream: true }); }
          catch (error) { throw fileSystemError("file_content_invalid", "UTF-8 文件正文无效", { cause: error }); }
          await consume(decoded);
          if (stoppedByBudget || reachedTarget) break;
        }
        if (!stoppedByBudget && !reachedTarget) {
          let tail;
          try { tail = decoder.decode(); }
          catch (error) { throw fileSystemError("file_content_invalid", "UTF-8 文件正文无效", { cause: error }); }
          await consume(tail);
          reachedTarget = true;
        }
        const targetReached = reachedTarget || outputEnd >= requestedEnd || (lineMode && currentLine > endLine);
        const complete = targetReached && (!stoppedByBudget || (!lineMode && outputEnd >= requestedEnd));
        return { content: output, start: outputStart == null ? requestedStart : outputStart, end: outputEnd, startLine: outputStartLine || startLine, endLine: output ? (outputEndLine || outputStartLine || startLine) : outputStartLine || startLine, complete };
      });
    };
    const makeVersionIdentity = (ctx) => {
      const suffix = fileSystemHex((() => {
        const bytes = new Uint8Array(12);
        const cryptoObject = typeof globalThis !== "undefined" ? globalThis.crypto : null;
        if (cryptoObject?.getRandomValues) cryptoObject.getRandomValues(bytes);
        else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
        return bytes;
      })());
      const versionId = `${fileSystemMakeId(deps, "ver")}_${suffix}`;
      const revision = `${fileSystemMakeId(deps, "rev")}_${suffix}`;
      const fileRef = `${fileSystemMakeId(deps, "fref")}_${suffix}`;
      return { versionId, revision, fileRef };
    };
    const currentGeneration = async (db, ctx, tx = null) => {
      if (ctx.workspaceId === "*") return null;
      const store = tx ? tx.objectStore("fileOperations") : null;
      if (store) {
        const row = await fileSystemRequest(store.get([ctx.workspaceId, "__generation__"]));
        return row?.value == null ? null : String(row.value);
      }
      return fileSystemTransaction(db, ["fileOperations"], "readonly", async (inner) => {
        const row = await fileSystemRequest(inner.objectStore("fileOperations").get([ctx.workspaceId, "__generation__"]));
        return row?.value == null ? null : String(row.value);
      });
    };
    const ensureGeneration = async (ctx, tx, incoming, { allowReplace = false } = {}) => {
      const wanted = incoming == null ? (ctx.generation == null ? null : String(ctx.generation)) : String(incoming);
      const store = tx.objectStore("fileOperations");
      const row = await fileSystemRequest(store.get([ctx.workspaceId, "__generation__"]));
      const existing = row?.value == null ? null : String(row.value);
      if (existing != null && wanted != null && existing !== wanted && !allowReplace) throw fileSystemError("generation_conflict", "归档 generation 已更新，拒绝写入旧 generation", { currentGeneration: existing, incomingGeneration: wanted });
      if (wanted != null && (existing == null || allowReplace)) store.put({ workspaceId: ctx.workspaceId, operationId: "__generation__", status: "generation", value: wanted, updatedAt: fileSystemNow(deps) });
      return wanted || existing;
    };
    const workspaceUsage = async (db, ctx, tx = null) => {
      const run = async (inner) => {
        const rows = await fileSystemRequest(inner.objectStore("fileVersions").index("workspaceId").getAll(ctx.workspaceId));
        return rows.reduce((sum, row) => sum + (Number(row.bytes) || 0), 0);
      };
      return tx ? run(tx) : fileSystemTransaction(db, ["fileVersions"], "readonly", run);
    };
    const workspaceUsageDetails = async (db, ctx) => fileSystemTransaction(db, ["fileEntries", "fileVersions"], "readonly", async (tx) => {
      const entries = await fileSystemRequest(tx.objectStore("fileEntries").index("workspaceId").getAll(ctx.workspaceId));
      const versions = await fileSystemRequest(tx.objectStore("fileVersions").index("workspaceId").getAll(ctx.workspaceId));
      const currentVersionIds = new Set(entries
        .filter((entry) => entry && !entry.deletedAt && entry.currentVersionId)
        .map((entry) => String(entry.currentVersionId)));
      let workspaceBytes = 0;
      let currentBytes = 0;
      let historyBytes = 0;
      let historyVersionCount = 0;
      for (const version of versions) {
        const bytes = Number(version.bytes) || 0;
        workspaceBytes += bytes;
        if (currentVersionIds.has(String(version.versionId))) currentBytes += bytes;
        else {
          historyBytes += bytes;
          historyVersionCount += 1;
        }
      }
      return {
        workspaceBytes,
        currentBytes,
        historyBytes,
        versionCount: versions.length,
        currentFileCount: currentVersionIds.size,
        historyVersionCount,
      };
    });
    const originUsage = async (db, ctx, tx = null) => {
      const run = async (inner) => {
        const rows = await fileSystemRequest(inner.objectStore("fileVersions").getAll());
        return rows.reduce((sum, row) => sum + (Number(row.bytes) || 0), 0);
      };
      return tx ? run(tx) : fileSystemTransaction(db, ["fileVersions"], "readonly", run);
    };
    const checkQuota = async (db, ctx, tx, bytes) => {
      const workspace = await workspaceUsage(db, ctx, tx);
      const origin = await originUsage(db, ctx, tx);
      if (workspace + bytes > FILE_SYSTEM_MAX_WORKSPACE_BYTES || origin + bytes > FILE_SYSTEM_MAX_ORIGIN_BYTES) throw fileSystemError("storage_quota_exceeded", "FileSystem 配额不足", { workspaceBytes: workspace, originBytes: origin, requestedBytes: bytes });
    };
    const operationFingerprint = async (action, args, payload, ctx) => fileSystemFingerprint(deps, {
      action,
      workspaceId: ctx.workspaceId,
      path: args.path,
      fileRef: args.fileRef,
      expectedRevision: args.expectedRevision,
      mode: args.mode,
      contentType: payload?.contentType || args.contentType,
      contentHash: payload?.contentHash,
      bytes: payload?.bytesLength,
      edits: args.edits,
    });
    const replayOperation = async (db, action, args, payload, ctx) => {
      const operationId = ctx.operationId == null ? (args.operationId == null ? null : String(args.operationId)) : String(ctx.operationId);
      if (!operationId) return null;
      const fingerprint = await operationFingerprint(action, args, payload, ctx);
      return fileSystemTransaction(db, ["fileOperations"], "readonly", async (tx) => operationResult(tx, ctx, operationId, fingerprint));
    };
    const operationResult = async (tx, ctx, operationId, fingerprint) => {
      if (!operationId) return null;
      const row = await fileSystemRequest(tx.objectStore("fileOperations").get([ctx.workspaceId, operationId]));
      if (!row) return null;
      if (row.fingerprint !== fingerprint) throw fileSystemError("idempotency_conflict", "operationId 已用于另一份输入");
      if (row.status === "committed" && row.result) return fileSystemClone(row.result);
      throw fileSystemError("outcome_unknown", "操作日志显示提交状态未知，请先核对回执");
    };
    const saveOperation = (tx, ctx, operationId, fingerprint, result) => {
      if (!operationId) return;
      tx.objectStore("fileOperations").put({ workspaceId: ctx.workspaceId, operationId, fingerprint, status: "committed", result: fileSystemClone(result), updatedAt: fileSystemNow(deps) });
    };
    const publish = async (action, args, ctx, payload, { remove = false, fingerprintArgs = args, fingerprintPayload = payload } = {}) => {
      const db = await getDb();
      const path = args.path == null ? null : fileSystemValidatePath(String(args.path));
      if (!path) throw fileSystemError("file_target_invalid", "写操作必须使用 path");
      const operationId = ctx.operationId == null ? (args.operationId == null ? null : String(args.operationId)) : String(ctx.operationId);
      const fingerprint = await operationFingerprint(action, fingerprintArgs, fingerprintPayload, ctx);
      await fileSystemAssertWritable(deps, ctx);
      fileSystemAssertSignal(ctx.signal);
      const result = await fileSystemTransaction(db, ["fileEntries", "fileVersions", "fileChunks", "fileReferences", "fileOperations"], "readwrite", async (tx) => {
        const replay = await operationResult(tx, ctx, operationId, fingerprint);
        if (replay) return replay;
        const entries = tx.objectStore("fileEntries");
        const versions = tx.objectStore("fileVersions");
        const chunks = tx.objectStore("fileChunks");
        const references = tx.objectStore("fileReferences");
        const current = await fileSystemRequest(entries.get(entryKey(ctx, path)));
        const currentVersion = current?.currentVersionId ? await fileSystemRequest(versions.get(versionKey(ctx, current.currentVersionId))) : null;
        const expected = args.expectedRevision;
        if (current?.generation != null && String(ctx.generation || "") !== String(current.generation)) throw fileSystemError("generation_conflict", "归档 generation 已更新，拒绝写入旧 generation", { currentGeneration: current.generation });
        await ensureGeneration(ctx, tx, ctx.generation);
        const activeEntries = await fileSystemRequest(entries.index("workspaceId").getAll(ctx.workspaceId));
        const pathConflict = activeEntries.find((entry) => entry && !entry.deletedAt && entry.path !== path && (entry.path.startsWith(`${path}/`) || path.startsWith(`${entry.path}/`)));
        if (pathConflict) {
          if (ctx.allowedFileRefs && !fileSystemAllowedRef(ctx, pathConflict.currentFileRef)) throw fileSystemError("file_scope_denied", "当前调用没有该路径的写入授权");
          throw fileSystemError("file_conflict", "文件路径与现有文件或目录冲突", { path: pathConflict.path });
        }
        if (action === "write" && args.mode !== "replace" && current && !current.deletedAt) throw fileSystemError("file_conflict", "文件已存在，create 模式拒绝覆盖");
        if (action !== "write" && !current && !remove) throw fileSystemError("file_not_found", `文件不存在：${path}`);
        if (action !== "write" && current?.deletedAt && !remove) throw fileSystemError("file_not_found", `文件不存在：${path}`);
        if ((["append", "edit", "remove"].includes(action) || (action === "write" && args.mode === "replace")) && (typeof expected !== "string" || !expected)) throw fileSystemError("file_conflict", "该操作必须携带 expectedRevision");
        if (expected !== undefined && String(expected) !== String(current?.revision || "")) throw fileSystemError("file_conflict", "expectedRevision 与当前版本不匹配", { actualRevision: current?.revision || null });
        if (ctx.allowedFileRefs && (!current || !fileSystemAllowedRef(ctx, current.currentFileRef))) throw fileSystemError("file_scope_denied", "当前调用没有该路径的写入授权");
        await checkQuota(db, ctx, tx, remove ? 0 : payload.bytesLength);
        fileSystemAssertSignal(ctx.signal);
        if (remove) {
          const nextEntry = { ...current, deletedAt: fileSystemNow(deps), updatedAt: fileSystemNow(deps) };
          entries.put(nextEntry);
          const receipt = { ok: true, path, deleted: true, removed: true, fileRef: current.currentFileRef, revision: current.revision, removedAt: nextEntry.deletedAt };
          saveOperation(tx, ctx, operationId, fingerprint, receipt);
          return receipt;
        }
        const identity = makeVersionIdentity(ctx);
        const now = fileSystemNow(deps);
        const version = fileSystemVersionRecord({ ctx, path, fileId: current?.fileId || fileSystemMakeId(deps, "file"), ...identity, payload, now, generation: ctx.generation });
        for (const chunk of payload.chunks) {
          fileSystemAssertSignal(ctx.signal);
          chunks.put({ workspaceId: ctx.workspaceId, versionId: version.versionId, chunkIndex: chunk.chunkIndex, bytes: chunk.bytes, hash: chunk.hash, data: chunk.data });
        }
        versions.put(version);
        const entry = {
          workspaceId: ctx.workspaceId,
          path,
          fileId: version.fileId,
          currentVersionId: version.versionId,
          currentFileRef: version.fileRef,
          revision: version.revision,
          updatedAt: now,
          bytes: payload.bytesLength,
          contentType: payload.contentType,
          ...(payload.encoding ? { encoding: payload.encoding } : {}),
          ...(current?.createdAt ? { createdAt: current.createdAt } : { createdAt: now }),
          deletedAt: null,
          generation: ctx.generation == null ? (current?.generation || null) : String(ctx.generation),
        };
        entries.put(entry);
        references.put({ workspaceId: ctx.workspaceId, fileRef: version.fileRef, versionId: version.versionId, fileId: version.fileId, path, ownerConvId: ctx.ownerConvId, convId: ctx.convId, generation: version.generation, reason: "current", createdAt: now });
        const info = fileSystemPublicInfo(version, entry);
        const receipt = { ok: true, file: info, ...(action === "edit" ? { changed: true } : {}) };
        saveOperation(tx, ctx, operationId, fingerprint, receipt);
        return receipt;
      });
      changed({ action, workspaceId: ctx.workspaceId, path, file: result.file || null, removed: result.removed === true });
      return result;
    };
    const info = async (ctxInput = {}) => {
      const ctx = context(ctxInput);
      const db = await getDb();
      const [workspace, originBytes] = await Promise.all([workspaceUsageDetails(db, ctx), originUsage(db, ctx)]);
      return { ok: true, scope: "local-origin", storageKind: "browser-indexeddb", workspaceId: ctx.workspaceId, limits: { fileBytes: FILE_SYSTEM_MAX_FILE_BYTES, workspaceBytes: FILE_SYSTEM_MAX_WORKSPACE_BYTES, originBytes: FILE_SYSTEM_MAX_ORIGIN_BYTES, chunkBytes: FILE_SYSTEM_CHUNK_BYTES }, usage: { ...workspace, originBytes } };
    };
    // 宿主 UI 专用的工作区目录：只读取 entries/versions/operations 元数据，不读取正文分块。
    // 该扩展不进入 execute，也不接受普通 FileSystem/Agent context；调用者必须同时提供
    // options.privileged 与 ctx.privileged，避免模型伪造 source=user 枚举其他会话。
    const listWorkspaces = async (options = {}, ctxInput = {}) => {
      if (options?.privileged !== true || ctxInput?.privileged !== true) {
        throw fileSystemError("file_scope_denied", "工作区枚举必须由宿主以 privileged 模式调用");
      }
      const ctx = context({ ...ctxInput, workspaceId: "*", privileged: true });
      const db = await getDb();
      const limit = options.limit == null ? 50 : Number(options.limit);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw fileSystemError("list_invalid", "workspace limit 必须为 1..100");
      let after = "";
      if (options.cursor) {
        const cursor = fileSystemDecodeCursor(options.cursor);
        if (cursor.kind !== "workspaces") throw fileSystemError("cursor_invalid", "workspace cursor 无效");
        after = String(cursor.after || "");
      }
      const snapshot = await fileSystemTransaction(db, ["fileEntries", "fileVersions", "fileReferences", "fileOperations"], "readonly", async (tx) => {
        const entries = await fileSystemRequest(tx.objectStore("fileEntries").index("workspaceId").getAll());
        const versions = await fileSystemRequest(tx.objectStore("fileVersions").index("workspaceId").getAll());
        const references = await fileSystemRequest(tx.objectStore("fileReferences").index("workspaceId").getAll());
        const operations = await fileSystemRequest(tx.objectStore("fileOperations").index("workspaceId").getAll());
        return { entries, versions, references, operations };
      });
      const rowsByWorkspace = new Map();
      const ensure = (workspaceId) => {
        const id = String(workspaceId || "");
        if (!id || id === "*") return null;
        let row = rowsByWorkspace.get(id);
        if (!row) {
          row = { workspaceId: id, versions: [], entries: [], generation: null, updatedAt: 0 };
          rowsByWorkspace.set(id, row);
        }
        return row;
      };
      for (const version of snapshot.versions) {
        if (!version || version.staged === true) continue;
        const row = ensure(version.workspaceId);
        if (!row) continue;
        row.versions.push(version);
        row.updatedAt = Math.max(row.updatedAt, Number(version.updatedAt) || Number(version.createdAt) || 0);
      }
      for (const entry of snapshot.entries) {
        if (!entry || entry.deletedAt && !entry.currentVersionId) continue;
        const row = ensure(entry.workspaceId);
        if (!row) continue;
        row.entries.push(entry);
        row.updatedAt = Math.max(row.updatedAt, Number(entry.updatedAt) || Number(entry.createdAt) || 0);
      }
      for (const reference of snapshot.references) {
        if (!reference || reference.staged === true) continue;
        const row = ensure(reference.workspaceId);
        if (!row) continue;
        row.updatedAt = Math.max(row.updatedAt, Number(reference.updatedAt) || Number(reference.createdAt) || 0);
      }
      for (const operation of snapshot.operations) {
        if (!operation || operation.operationId === "__generation__" && operation.status !== "generation") continue;
        const row = ensure(operation.workspaceId);
        if (!row) continue;
        row.updatedAt = Math.max(row.updatedAt, Number(operation.updatedAt) || Number(operation.createdAt) || 0);
        if (operation.operationId === "__generation__" && operation.value != null) row.generation = String(operation.value);
      }
      const records = [...rowsByWorkspace.values()]
        .map((row) => {
          const versions = row.versions;
          const versionsById = new Map(versions.map((version) => [String(version.versionId), version]));
          const current = row.entries.filter((entry) => !entry.deletedAt && versionsById.has(String(entry.currentVersionId)));
          const currentIds = new Set(current.map((entry) => String(entry.currentVersionId)));
          const workspaceBytes = versions.reduce((sum, version) => sum + Math.max(0, Number(version.bytes) || 0), 0);
          const currentBytes = current.reduce((sum, entry) => sum + Math.max(0, Number(versionsById.get(String(entry.currentVersionId))?.bytes) || 0), 0);
          const historyBytes = Math.max(0, workspaceBytes - currentBytes);
          return {
            workspaceId: row.workspaceId,
            ...(row.generation != null ? { generation: row.generation } : {}),
            updatedAt: row.updatedAt,
            usage: {
              workspaceBytes,
              currentBytes,
              historyBytes,
              versionCount: versions.length,
              currentFileCount: current.length,
              historyVersionCount: Math.max(0, versions.length - currentIds.size),
            },
          };
        })
        .filter((row) => row.usage.versionCount > 0)
        .sort((a, b) => String(a.workspaceId).localeCompare(String(b.workspaceId)));
      const available = records.filter((row) => String(row.workspaceId).localeCompare(after) > 0);
      const selected = available.slice(0, limit);
      const last = selected.at(-1);
      const nextCursor = selected.length < available.length && last
        ? fileSystemEncodeCursor({ kind: "workspaces", after: last.workspaceId })
        : null;
      return {
        ok: true,
        scope: "local-origin",
        storageKind: "browser-indexeddb",
        workspaces: selected,
        nextCursor,
      };
    };
    // 物理清空仅供宿主 UI 的明确确认流程使用；不接入 execute，避免 LLM 获得 purge 能力。
    const clearWorkspace = async (options = {}, ctxInput = {}) => {
      const ctx = context(ctxInput);
      if (ctx.workspaceId === "*") throw fileSystemError("file_scope_denied", "物理清空必须绑定单一 workspaceId");
      if (options?.confirmed !== true) throw fileSystemError("confirmation_required", "物理清空必须经过用户明确确认");
      await fileSystemAssertWritable(deps, ctx);
      if (typeof deps.assertPhysicalClear === "function") await deps.assertPhysicalClear(ctx);
      fileSystemAssertSignal(ctx.signal);
      const db = await getDb();
      const result = await fileSystemTransaction(db, ["fileEntries", "fileVersions", "fileChunks", "fileReferences", "fileOperations"], "readwrite", async (tx) => {
        await assertNoExportReservation(tx, ctx.workspaceId);
        const removed = { entries: 0, versions: 0, chunks: 0, references: 0, operations: 0, bytes: 0 };
        const entries = await fileSystemRequest(tx.objectStore("fileEntries").index("workspaceId").getAll(ctx.workspaceId));
        for (const row of entries) {
          tx.objectStore("fileEntries").delete([ctx.workspaceId, row.path]);
          removed.entries += 1;
        }
        const versions = await fileSystemRequest(tx.objectStore("fileVersions").index("workspaceId").getAll(ctx.workspaceId));
        for (const row of versions) {
          tx.objectStore("fileVersions").delete([ctx.workspaceId, row.versionId]);
          removed.versions += 1;
          removed.bytes += Number(row.bytes) || 0;
          for (const chunk of Array.isArray(row.chunks) ? row.chunks : []) {
            tx.objectStore("fileChunks").delete([ctx.workspaceId, row.versionId, chunk.chunkIndex]);
            removed.chunks += 1;
          }
        }
        const chunks = await fileSystemRequest(tx.objectStore("fileChunks").index("workspaceIdVersionId").getAll());
        const versionIds = new Set(versions.map((row) => String(row.versionId)));
        for (const row of chunks) {
          if (!versionIds.has(String(row.versionId))) continue;
          tx.objectStore("fileChunks").delete([ctx.workspaceId, row.versionId, row.chunkIndex]);
        }
        const references = await fileSystemRequest(tx.objectStore("fileReferences").index("workspaceId").getAll(ctx.workspaceId));
        for (const row of references) {
          tx.objectStore("fileReferences").delete([ctx.workspaceId, row.fileRef]);
          removed.references += 1;
        }
        const operations = await fileSystemRequest(tx.objectStore("fileOperations").index("workspaceId").getAll(ctx.workspaceId));
        for (const row of operations) {
          tx.objectStore("fileOperations").delete([ctx.workspaceId, row.operationId]);
          removed.operations += 1;
        }
        return removed;
      });
      changed({ action: "clear", workspaceId: ctx.workspaceId, removed: result });
      return { ok: true, workspaceId: ctx.workspaceId, cleared: true, removed: result };
    };
    const stat = async (args, ctxInput = {}) => {
      const ctx = context(ctxInput);
      const db = await getDb();
      const target = await resolveTarget(db, ctx, args);
      return { ok: true, file: fileSystemPublicInfo(target.version, target.entry) };
    };
    const list = async (args = {}, ctxInput = {}) => {
      const ctx = context(ctxInput);
      const db = await getDb();
      const path = fileSystemValidatePath(args.path == null ? "" : String(args.path), { directory: true });
      const recursive = args.recursive === true;
      const limit = args.limit == null ? 50 : Number(args.limit);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw fileSystemError("list_invalid", "list limit 必须为 1..100");
      let after = "";
      let afterType = "";
      if (args.cursor) {
        const cursor = fileSystemDecodeCursor(args.cursor);
        if (cursor.kind !== "list" || cursor.workspaceId !== ctx.workspaceId || cursor.path !== path || cursor.recursive !== recursive) throw fileSystemError("cursor_invalid", "list cursor 与当前查询不匹配");
        after = typeof cursor.after === "object" ? String(cursor.after.path || "") : String(cursor.after || "");
        afterType = typeof cursor.after === "object" ? String(cursor.after.type || "") : "";
      }
      const rows = await fileSystemTransaction(db, ["fileEntries"], "readonly", async (tx) => fileSystemRequest(tx.objectStore("fileEntries").index("workspaceId").getAll(ctx.workspaceId)));
      const prefix = path ? `${path}/` : "";
      const dirs = new Map();
      const files = [];
      for (const row of rows) {
        if (!row || row.deletedAt || !row.path.startsWith(prefix) || (ctx.allowedFileRefs && !fileSystemAllowedRef(ctx, row.currentFileRef))) continue;
        const rest = row.path.slice(prefix.length);
        if (!rest) continue;
        if (!recursive && rest.includes("/")) {
          const dir = `${prefix}${rest.split("/")[0]}`.replace(/\/$/, "");
          dirs.set(dir, { type: "directory", path: dir, updatedAt: row.updatedAt });
          continue;
        }
        if (recursive) {
          const parts = rest.split("/");
          for (let index = 1; index < parts.length; index += 1) {
            const dir = `${prefix}${parts.slice(0, index).join("/")}`.replace(/\/$/, "");
            dirs.set(dir, { type: "directory", path: dir, updatedAt: row.updatedAt });
          }
        }
        files.push(row);
      }
      const entries = [...dirs.values(), ...files.map((row) => ({
        type: "file",
        path: row.path,
        fileRef: row.currentFileRef,
        revision: row.revision,
        bytes: row.bytes || undefined,
        contentType: row.contentType || "application/octet-stream",
        ...(row.encoding ? { encoding: row.encoding } : {}),
        updatedAt: row.updatedAt,
        deleted: false,
      }))]
        .sort((a, b) => String(a.path).localeCompare(String(b.path)) || String(a.type).localeCompare(String(b.type)));
      const compareEntry = (entry, pathValue, typeValue) => String(entry.path).localeCompare(String(pathValue)) || String(entry.type).localeCompare(String(typeValue));
      const available = entries.filter((entry) => compareEntry(entry, after, afterType) > 0);
      const filtered = available.slice(0, limit);
      const last = filtered.at(-1);
      const nextCursor = filtered.length < available.length && last ? fileSystemEncodeCursor({ kind: "list", workspaceId: ctx.workspaceId, path, recursive, after: { path: last.path, type: last.type } }) : null;
      return { ok: true, path, entries: filtered, nextCursor };
    };
    const read = async (args = {}, ctxInput = {}) => {
      const ctx = context(ctxInput);
      const db = await getDb();
      const target = await resolveTarget(db, ctx, args);
      const version = target.version;
      const file = fileSystemPublicInfo(version, target.entry);
      if (!version.isText || !fileSystemIsTextType(version.contentType, version.encoding)) return { ok: true, file, content: null, range: null, nextCursor: null, complete: true };
      let requested = args.range && typeof args.range === "object" ? fileSystemClone(args.range) : null;
      if (args.cursor) {
        const cursor = fileSystemDecodeCursor(args.cursor);
        if (cursor.kind !== "read" || cursor.workspaceId !== ctx.workspaceId || cursor.fileRef !== target.requestedFileRef || cursor.revision !== version.revision) throw fileSystemError("cursor_stale", "read cursor 已失效");
        requested = cursor.range && typeof cursor.range === "object" ? fileSystemClone(cursor.range) : null;
        if (!requested) throw fileSystemError("cursor_invalid", "read cursor 缺少范围");
        if (cursor.continuationOffset !== undefined) requested.continuationOffset = Number(cursor.continuationOffset);
      }
      const requestedRange = requested || { offset: 0, limit: Number.MAX_SAFE_INTEGER };
      if (requestedRange.offset !== undefined || requestedRange.limit !== undefined) {
        const offset = requestedRange.offset == null ? 0 : Number(requestedRange.offset);
        const limit = requestedRange.limit == null ? Number.MAX_SAFE_INTEGER : Number(requestedRange.limit);
        if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1) throw fileSystemError("range_invalid", "UTF-16 范围无效");
        if (requestedRange.continuationOffset !== undefined) {
          const continuationOffset = Number(requestedRange.continuationOffset);
          if (!Number.isSafeInteger(continuationOffset) || continuationOffset < offset || continuationOffset > offset + limit) throw fileSystemError("cursor_invalid", "read cursor 超出原始范围");
        }
      }
      if (requestedRange.startLine !== undefined || requestedRange.endLine !== undefined) {
        const startLine = requestedRange.startLine == null ? 1 : Number(requestedRange.startLine);
        const endLine = requestedRange.endLine == null ? Number.POSITIVE_INFINITY : Number(requestedRange.endLine);
        if (!Number.isSafeInteger(startLine) || startLine < 1 || !(endLine === Number.POSITIVE_INFINITY || (Number.isSafeInteger(endLine) && endLine >= startLine))) throw fileSystemError("range_invalid", "行范围无效");
      }
      const bounded = await streamReadText(db, ctx, version, requestedRange, args.maxOutputTokens, args.maxBytes);
      const start = bounded.start;
      const actualEnd = bounded.end;
      const complete = bounded.complete;
      let nextCursor = null;
      if (!complete) {
        const originalRange = fileSystemClone(requestedRange);
        delete originalRange.continuationOffset;
        nextCursor = fileSystemEncodeCursor({ kind: "read", workspaceId: ctx.workspaceId, fileRef: target.requestedFileRef, revision: version.revision, range: originalRange, continuationOffset: actualEnd });
      }
      return { ok: true, file, content: bounded.content, range: { offset: start, end: actualEnd, startLine: bounded.startLine, endLine: bounded.endLine }, nextCursor, complete };
    };
    const write = async (args = {}, ctxInput = {}) => {
      const ctx = context(ctxInput);
      const payload = await preparePayload(args, ctx);
      return publish("write", args, ctx, payload);
    };
    const append = async (args = {}, ctxInput = {}) => {
      const ctx = context(ctxInput);
      const db = await getDb();
      const originalPayload = await preparePayload({ ...args, contentType: args.contentType || "text/plain" }, ctx, { requireText: true });
      const replay = await replayOperation(db, "append", args, originalPayload, ctx);
      if (replay) return replay;
      const target = await resolveTarget(db, ctx, args);
      if (!target.version.isText) throw fileSystemError("file_not_text", "binary 文件不能 append");
      const oldBytes = await loadAllBytes(db, ctx, target.version);
      const oldText = new TextDecoder("utf-8").decode(oldBytes);
      const nextText = oldText + new TextDecoder("utf-8").decode(originalPayload.bytes);
      const nextArgs = { ...args };
      delete nextArgs.sourceRef;
      return publish("append", { ...nextArgs, path: target.path, content: nextText, contentType: target.version.contentType, encoding: "utf-8" }, ctx, await preparePayload({ ...nextArgs, content: nextText, contentType: target.version.contentType, encoding: "utf-8", source: target.version.source, capture: target.version.capture }, ctx, { requireText: true }), { fingerprintArgs: args, fingerprintPayload: originalPayload });
    };
    const edit = async (args = {}, ctxInput = {}) => {
      const ctx = context(ctxInput);
      const db = await getDb();
      const editReplay = await replayOperation(db, "edit", args, null, ctx);
      if (editReplay) return editReplay;
      const target = await resolveTarget(db, ctx, args);
      if (!target.version.isText) throw fileSystemError("file_not_text", "binary 文件不能 edit");
      const bytes = await loadAllBytes(db, ctx, target.version);
      const oldText = new TextDecoder("utf-8").decode(bytes);
      const edits = Array.isArray(args.edits) ? args.edits : [];
      if (!edits.length) throw fileSystemError("edit_invalid", "edits 不能为空");
      const found = [];
      for (const item of edits) {
        const needle = String(item?.find ?? item?.oldText ?? "");
        const replacement = String(item?.replacement ?? item?.newText ?? item?.text ?? "");
        if (!needle) throw fileSystemError("edit_invalid", "edit 的 find 不能为空");
        const positions = [];
        let cursor = 0;
        while (true) {
          const index = oldText.indexOf(needle, cursor);
          if (index < 0) break;
          positions.push(index);
          cursor = index + 1;
        }
        if (positions.length !== 1) throw fileSystemError("edit_ambiguous", "edit 要求每个 find 精确匹配一次", { find: needle, matches: positions.length });
        found.push({ start: positions[0], end: positions[0] + needle.length, replacement });
      }
      found.sort((a, b) => a.start - b.start);
      for (let index = 1; index < found.length; index += 1) if (found[index].start < found[index - 1].end) throw fileSystemError("edit_ambiguous", "edit 范围不能重叠");
      let nextText = oldText;
      for (const item of [...found].reverse()) nextText = `${nextText.slice(0, item.start)}${item.replacement}${nextText.slice(item.end)}`;
      return publish("edit", { ...args, path: target.path, content: nextText, contentType: target.version.contentType, encoding: "utf-8" }, ctx, await preparePayload({ content: nextText, contentType: target.version.contentType, encoding: "utf-8", source: target.version.source, capture: target.version.capture }, ctx, { requireText: true }), { fingerprintArgs: args, fingerprintPayload: null });
    };
    const remove = async (args = {}, ctxInput = {}) => {
      const ctx = context(ctxInput);
      const db = await getDb();
      const removeReplay = await replayOperation(db, "remove", args, { bytesLength: 0 }, ctx);
      if (removeReplay) return removeReplay;
      const target = await resolveTarget(db, ctx, args);
      return publish("remove", { ...args, path: target.path }, ctx, { bytesLength: 0 }, { remove: true, fingerprintArgs: args, fingerprintPayload: { bytesLength: 0 } });
    };
    const search = async (args = {}, ctxInput = {}) => {
      const ctx = context(ctxInput);
      const db = await getDb();
      const query = String(args.query ?? "");
      if (!query) throw fileSystemError("search_invalid", "search query 不能为空");
      if (query.length > 8192) throw fileSystemError("search_invalid", "search query 过长");
      const caseSensitive = args.caseSensitive === true;
      const foldWithOffsets = (value, absoluteStart = 0) => {
        const source = String(value || "");
        const folded = caseSensitive ? source : source.toLocaleLowerCase();
        const starts = [];
        const ends = [];
        let estimatedLength = 0;
        for (let index = 0; index < source.length;) {
          const codePoint = source.codePointAt(index);
          const width = codePoint > 0xffff ? 2 : 1;
          const piece = caseSensitive ? source.slice(index, index + width) : source.slice(index, index + width).toLocaleLowerCase();
          for (let unit = 0; unit < piece.length; unit += 1) {
            starts.push(absoluteStart + index);
            ends.push(absoluteStart + index + width);
          }
          estimatedLength += piece.length;
          index += width;
        }
        // Contextual folds such as Greek final sigma keep the original length;
        // use the whole-window fold for matching and the per-code-point mapping
        // for offsets. Expansion lengths normally agree; retain a bounded
        // fallback if a browser's locale data differs between the two paths.
        if (estimatedLength !== folded.length) {
          starts.length = 0;
          ends.length = 0;
          const sourceLength = Math.max(1, source.length);
          for (let unit = 0; unit < folded.length; unit += 1) {
            const originalStart = Math.min(source.length - 1, Math.floor(unit * source.length / Math.max(1, folded.length)));
            const originalEnd = Math.min(source.length, Math.max(originalStart + 1, Math.ceil((unit + 1) * source.length / Math.max(1, folded.length))));
            starts.push(absoluteStart + originalStart);
            ends.push(absoluteStart + originalEnd);
          }
          if (!sourceLength) return { text: folded, starts, ends };
        }
        return { text: folded, starts, ends };
      };
      const foldedQuery = foldWithOffsets(query).text;
      const overlapChars = Math.max(1, Math.min(32 * 1024, Math.max(query.length, foldedQuery.length) * 4));
      const pathPrefix = args.path == null ? "" : fileSystemValidatePath(String(args.path), { directory: true });
      const requestedMaxBytes = Math.max(1, Number(args.maxBytes) || FILE_SYSTEM_DEFAULT_SEARCH_BYTES);
      // A page must be able to carry the overlap into the next page, otherwise
      // a tiny caller budget could leave the cursor at the same offset forever.
      const maxBytes = Math.min(FILE_SYSTEM_DEFAULT_SEARCH_BYTES, Math.max(requestedMaxBytes, overlapChars * 4 + 4));
      const maxMs = Math.min(FILE_SYSTEM_MAX_SEARCH_MS, Math.max(1, Number(args.maxMs) || FILE_SYSTEM_MAX_SEARCH_MS));
      const limit = Math.min(100, Math.max(1, Number(args.limit) || 20));
      const started = Date.now();
      const targetFileRef = args.fileRef == null ? "" : String(args.fileRef);
      let exactTarget = null;
      if (targetFileRef) exactTarget = await resolveTarget(db, ctx, { fileRef: targetFileRef });
      let afterPath = "";
      let afterOffset = 0;
      let skipBefore = 0;
      let snapshot = null;
      const scopeFingerprint = await fileSystemFingerprint(deps, {
        generation: ctx.generation == null ? null : String(ctx.generation),
        allowedFileRefs: ctx.allowedFileRefs ? [...ctx.allowedFileRefs].sort() : null,
      });
      if (args.cursor) {
        const cursor = fileSystemDecodeCursor(args.cursor);
        if (cursor.kind !== "search" || cursor.workspaceId !== ctx.workspaceId || cursor.pathPrefix !== pathPrefix || cursor.query !== query || cursor.caseSensitive !== caseSensitive || String(cursor.fileRef || "") !== targetFileRef || cursor.scope !== scopeFingerprint) throw fileSystemError("cursor_invalid", "search cursor 与当前查询不匹配");
        afterPath = String(cursor.afterPath || "");
        afterOffset = Number(cursor.afterOffset) || 0;
        skipBefore = Number(cursor.skipBefore) || 0;
        snapshot = cursor.snapshot || null;
      }
      const entries = await fileSystemTransaction(db, ["fileEntries"], "readonly", async (tx) => fileSystemRequest(tx.objectStore("fileEntries").index("workspaceId").getAll(ctx.workspaceId)));
      const candidates = exactTarget
        ? [{ entry: exactTarget.entry, version: exactTarget.version }]
        : entries
          .filter((entry) => entry && !entry.deletedAt && (pathPrefix ? (entry.path === pathPrefix || entry.path.startsWith(`${pathPrefix}/`)) : true) && (!ctx.allowedFileRefs || fileSystemAllowedRef(ctx, entry.currentFileRef)))
          .sort((a, b) => a.path.localeCompare(b.path))
          .map((entry) => ({ entry, version: null }));
      const currentSnapshot = candidates.map(({ entry, version }) => [entry.path, version?.revision || entry.revision]);
      const currentSnapshotFingerprint = await fileSystemFingerprint(deps, currentSnapshot);
      if (snapshot && String(snapshot) !== currentSnapshotFingerprint) throw fileSystemError("cursor_stale", "search cursor 对应的文件版本已变化");
      snapshot = currentSnapshotFingerprint;
      const matches = [];
      let scannedBytes = 0;
      let complete = true;
      const scanVersion = async (entry, version, baseOffset, skipThrough = 0) => {
        const decoder = new TextDecoder("utf-8", { fatal: true });
        const encoder = new TextEncoder();
        const needle = caseSensitive ? query : query.toLocaleLowerCase();
        let globalOffset = 0;
        let line = 1;
        let localScannedBytes = 0;
        let nextOffset = baseOffset;
        let carry = "";
        let carryStart = baseOffset;
        let carryLine = 1;
        let safeThrough = Math.max(baseOffset, skipThrough);
        const readChunk = (chunkIndex) => fileSystemTransaction(db, ["fileChunks"], "readonly", async (tx) => fileSystemRequest(tx.objectStore("fileChunks").get([ctx.workspaceId, version.versionId, chunkIndex])));
        const resumeFrom = (offset) => Math.max(baseOffset, Math.max(0, offset - overlapChars));
        const processPart = (part, partStart, partLine) => {
          if (!part) return { done: false };
          const remainingBytes = Math.max(0, maxBytes - scannedBytes - localScannedBytes);
          if (!remainingBytes) return { done: true, partial: true, nextOffset: resumeFrom(safeThrough), nextSkipThrough: safeThrough };
          const bounded = fitTextToBytes(part, remainingBytes);
          const text = bounded.text;
          const processedEnd = partStart + text.length;
          const window = `${carry}${text}`;
          const windowStart = carry ? carryStart : partStart;
          const windowLine = carry ? carryLine : partLine;
          const foldedWindow = foldWithOffsets(window, windowStart);
          const haystack = foldedWindow.text;
          let foldedOffset = 0;
          while (true) {
            const index = haystack.indexOf(needle, foldedOffset);
            if (index < 0) break;
            const endIndex = index + Math.max(1, needle.length) - 1;
            const absoluteOffset = foldedWindow.starts[index] ?? windowStart;
            const absoluteEnd = foldedWindow.ends[endIndex] ?? (absoluteOffset + query.length);
            foldedOffset = index + Math.max(1, needle.length);
            if (absoluteEnd > processedEnd) break;
            if (absoluteEnd <= skipThrough || absoluteOffset < baseOffset) continue;
            const localStart = Math.max(0, absoluteOffset - windowStart);
            const localEnd = Math.max(localStart, absoluteEnd - windowStart);
            const hitLine = windowLine + window.slice(0, localStart).split("\n").length - 1;
            matches.push({ path: entry.path, fileRef: version.fileRef, revision: version.revision, offset: absoluteOffset, line: hitLine, preview: window.slice(Math.max(0, localStart - 80), Math.min(window.length, localEnd + 80)) });
            if (matches.length >= limit) {
              safeThrough = Math.max(safeThrough, absoluteEnd);
              return { done: true, partial: true, nextOffset: resumeFrom(safeThrough), nextSkipThrough: safeThrough };
            }
          }
          localScannedBytes += encoder.encode(text).byteLength;
          safeThrough = Math.max(safeThrough, processedEnd);
          nextOffset = resumeFrom(safeThrough);
          const retained = Math.min(overlapChars, window.length);
          carry = retained ? window.slice(window.length - retained) : "";
          carryStart = processedEnd - carry.length;
          carryLine = windowLine + window.slice(0, Math.max(0, window.length - retained)).split("\n").length - 1;
          if (!bounded.complete) return { done: true, partial: true, nextOffset, nextSkipThrough: safeThrough };
          return { done: false };
        };
        for (const chunk of (version.chunks || []).slice().sort((a, b) => a.chunkIndex - b.chunkIndex)) {
          fileSystemAssertSignal(ctx.signal);
          const row = await readChunk(chunk.chunkIndex);
          if (!row?.data) throw fileSystemError("version_unavailable", "文件分块不可用");
          const data = row.data instanceof Uint8Array ? new Uint8Array(row.data) : new Uint8Array(row.data);
          let decoded;
          try { decoded = decoder.decode(data, { stream: true }); }
          catch (error) { throw fileSystemError("file_content_invalid", "UTF-8 文件正文无效", { cause: error }); }
          const partStart = globalOffset;
          const partLine = line;
          globalOffset += decoded.length;
          const skip = Math.max(0, baseOffset - partStart);
          const selected = decoded.slice(skip);
          const result = processPart(selected, partStart + skip, partLine + decoded.slice(0, skip).split("\n").length - 1);
          line += decoded.split("\n").length - 1;
          if (result.done) return { complete: false, nextOffset: result.nextOffset, nextSkipThrough: result.nextSkipThrough ?? safeThrough, scannedBytes: localScannedBytes };
          if (Date.now() - started >= maxMs) return { complete: false, nextOffset: resumeFrom(safeThrough), nextSkipThrough: safeThrough, scannedBytes: localScannedBytes };
        }
        let tail;
        try { tail = decoder.decode(); }
        catch (error) { throw fileSystemError("file_content_invalid", "UTF-8 文件正文无效", { cause: error }); }
        if (tail) {
          const tailStart = globalOffset;
          globalOffset += tail.length;
          const result = processPart(tail, tailStart, line);
          if (result.done) return { complete: false, nextOffset: result.nextOffset, nextSkipThrough: result.nextSkipThrough ?? safeThrough, scannedBytes: localScannedBytes };
        }
        return { complete: true, nextOffset: globalOffset, nextSkipThrough: safeThrough, scannedBytes: localScannedBytes };
      };
      for (const { entry, version: fixedVersion } of candidates) {
        if (entry.path.localeCompare(afterPath) < 0) continue;
        if (Date.now() - started >= maxMs || scannedBytes >= maxBytes) { complete = false; afterPath = entry.path; break; }
        const version = fixedVersion || await getVersion(db, ctx, entry.currentVersionId);
        if (!version?.isText) continue;
        const baseOffset = entry.path === afterPath ? Math.max(0, afterOffset) : 0;
        const candidateSkipThrough = entry.path === afterPath ? Math.max(0, skipBefore) : 0;
        const result = await scanVersion(entry, version, baseOffset, candidateSkipThrough);
        scannedBytes += result.scannedBytes;
        if (!result.complete) {
          complete = false;
          afterPath = entry.path;
          afterOffset = result.nextOffset;
          skipBefore = result.nextSkipThrough ?? candidateSkipThrough;
          break;
        }
        afterOffset = 0;
        skipBefore = 0;
      }
      let nextCursor = null;
      if (!complete) nextCursor = fileSystemEncodeCursor({ kind: "search", workspaceId: ctx.workspaceId, pathPrefix, query, caseSensitive, fileRef: targetFileRef, scope: scopeFingerprint, snapshot, afterPath, afterOffset, skipBefore });
      return { ok: true, query, matches, scannedBytes, complete, nextCursor };
    };
    const readSource = async (sourceRef, ctxInput = {}, { completeRange = false } = {}) => {
      const ctx = context(ctxInput);
      if (!fileSystemIsAllowedSourceRef(sourceRef)) throw fileSystemError("file_source_denied", "sourceRef 不是本地已授权引用");
      fileSystemAssertSignal(ctx.signal);

      // 本地文件引用必须由 FileSystem 自己解析。宿主 resolver 只负责页面、模型结果和附件
      // 等外部注入的本地数据，避免 resolver 为了读取 fileRef 再调用 readSource 形成递归。
      const source = sourceRef && typeof sourceRef === "object" && !Array.isArray(sourceRef) ? sourceRef : {};
      const kind = String(source.kind || "").toLowerCase();
      const localKinds = new Set(["local", "local_file", "file", "file_version"]);
      const requestedFileRef = source.fileRef ?? source.ref ?? source.id;
      const hasLocalTarget = requestedFileRef != null || source.path != null;
      if (localKinds.has(kind) && hasLocalTarget) {
        const db = await getDb();
        const target = await resolveTarget(db, ctx, source.path != null
          ? { path: String(source.path) }
          : { fileRef: String(requestedFileRef) });
        // path 本身只是定位方式；若宿主给了窄引用范围，仍需校验解析后的当前版本，
        // 防止通过路径绕过 allowedFileRefs。
        if (ctx.allowedFileRefs && !ctx.allowedFileRefs.has(String(target.version.fileRef)) &&
            !ctx.allowedFileRefs.has(String(target.requestedFileRef))) {
          throw fileSystemError("file_scope_denied", "文件引用不在当前调用授权范围内");
        }
        let bytes;
        let readMeta = {};
        if (source.range || source.cursor) {
          if (target.version.isText) {
            const readOptions = {
              fileRef: target.requestedFileRef,
              ...(source.range ? { range: source.range } : {}),
              ...(source.cursor ? { cursor: source.cursor } : {}),
              ...(completeRange ? { maxOutputTokens: FILE_SYSTEM_MAX_READ_TOKENS, maxBytes: FILE_SYSTEM_MAX_READ_BYTES } : {}),
              ...(!completeRange && source.maxOutputTokens == null ? {} : (!completeRange ? { maxOutputTokens: source.maxOutputTokens } : {})),
              ...(!completeRange && source.maxBytes == null ? {} : (!completeRange ? { maxBytes: source.maxBytes } : {})),
            };
            const page = await read(readOptions, ctx);
            const completed = completeRange
              ? await fileSystemReadCompleteTextRange(
                (cursor) => read({ fileRef: target.requestedFileRef, cursor, maxOutputTokens: FILE_SYSTEM_MAX_READ_TOKENS, maxBytes: FILE_SYSTEM_MAX_READ_BYTES }, ctx),
                page,
              )
              : { text: page.content || "", firstRange: page.range, page };
            const firstRange = completed.firstRange;
            const text = completed.text;
            const finalPage = completed.page;
            bytes = new TextEncoder().encode(text);
            readMeta = { range: firstRange && finalPage.range ? { ...finalPage.range, offset: firstRange.offset, start: firstRange.start, startLine: firstRange.startLine } : finalPage.range, nextCursor: completeRange ? null : finalPage.nextCursor, complete: completeRange ? true : finalPage.complete };
          } else {
            const db = await getDb();
            let requested = source.range && typeof source.range === "object" ? fileSystemClone(source.range) : null;
            if (source.cursor) {
              const cursor = fileSystemDecodeCursor(source.cursor);
              if (cursor.kind !== "read-binary" || cursor.workspaceId !== ctx.workspaceId || cursor.fileRef !== target.requestedFileRef || cursor.revision !== target.version.revision) {
                throw fileSystemError("cursor_stale", "binary read cursor 已失效");
              }
              requested = cursor.range && typeof cursor.range === "object" ? fileSystemClone(cursor.range) : null;
              if (!requested) throw fileSystemError("cursor_invalid", "binary read cursor 缺少范围");
              if (cursor.continuationOffset !== undefined) requested.continuationOffset = Number(cursor.continuationOffset);
            }
            requested = requested || { offset: 0, limit: Number.MAX_SAFE_INTEGER };
            if (requested.startLine !== undefined || requested.endLine !== undefined) throw fileSystemError("range_invalid", "binary sourceRef 只支持 byte offset/limit");
            const baseOffset = requested.offset == null ? 0 : Number(requested.offset);
            const offset = requested.continuationOffset == null ? baseOffset : Number(requested.continuationOffset);
            const limit = requested.limit == null ? Number.MAX_SAFE_INTEGER : Number(requested.limit);
            if (!Number.isSafeInteger(baseOffset) || baseOffset < 0 || !Number.isSafeInteger(offset) || offset < baseOffset || !Number.isSafeInteger(limit) || limit < 1 || offset > baseOffset + limit) throw fileSystemError("range_invalid", "binary byte range 无效");
            const maxBytes = completeRange ? Number.MAX_SAFE_INTEGER : Math.min(FILE_SYSTEM_MAX_READ_BYTES, Math.max(1, Number(source.maxBytes) || FILE_SYSTEM_MAX_READ_BYTES));
            const requestedEnd = Math.min(Number(target.version.bytes) || 0, baseOffset + limit);
            const actualEnd = Math.min(requestedEnd, offset + maxBytes);
            bytes = await loadByteRange(db, ctx, target.version, offset, Math.max(0, actualEnd - offset));
            const actualReadEnd = Math.min(Number(target.version.bytes) || 0, offset + bytes.byteLength);
            const complete = actualReadEnd >= requestedEnd;
            const originalRange = fileSystemClone(requested);
            delete originalRange.continuationOffset;
            const nextCursor = complete || completeRange ? null : fileSystemEncodeCursor({ kind: "read-binary", workspaceId: ctx.workspaceId, fileRef: target.requestedFileRef, revision: target.version.revision, range: originalRange, continuationOffset: actualReadEnd });
            readMeta = { range: { offset: Math.min(offset, Number(target.version.bytes) || 0), end: actualReadEnd }, nextCursor, complete: completeRange ? true : complete };
          }
        } else {
          bytes = await loadAllBytes(db, ctx, target.version);
          readMeta = { range: null, nextCursor: null, complete: true };
        }
        fileSystemAssertSignal(ctx.signal);
        if (bytes.byteLength > FILE_SYSTEM_MAX_FILE_BYTES) throw fileSystemError("file_too_large", "sourceRef 内容超过单文件上限");
        return {
          ok: true,
          sourceRef: fileSystemClone(sourceRef),
          bytes: bytes.byteLength,
          data: bytes,
          contentType: target.version.contentType || "application/octet-stream",
          ...(target.version.encoding ? { encoding: target.version.encoding } : {}),
          file: fileSystemPublicInfo(target.version, target.entry),
          ...readMeta,
          source: fileSystemClone(target.version.source || { kind: "local" }),
          capture: fileSystemClone(target.version.capture || { complete: true }),
        };
      }
      if (localKinds.has(kind)) throw fileSystemError("file_target_invalid", "本地 sourceRef 必须包含 fileRef 或 path");
      if (typeof deps.resolveSource !== "function") throw fileSystemError("file_source_denied", "宿主未提供 sourceRef 解析器");
      const resolved = await deps.resolveSource(fileSystemClone(sourceRef), ctx);
      fileSystemAssertSignal(ctx.signal);
      const data = resolved && typeof resolved === "object" && Object.prototype.hasOwnProperty.call(resolved, "data") ? resolved.data : resolved;
      const bytes = await fileSystemBytes(data);
      if (bytes.byteLength > FILE_SYSTEM_MAX_FILE_BYTES) throw fileSystemError("file_too_large", "sourceRef 内容超过单文件上限");
      return {
        ok: true,
        sourceRef: fileSystemClone(sourceRef),
        bytes: bytes.byteLength,
        data: bytes,
        contentType: resolved?.contentType || "application/octet-stream",
        ...(resolved?.encoding ? { encoding: resolved.encoding } : {}),
        ...(resolved?.source ? { source: fileSystemClone(resolved.source) } : {}),
        ...(resolved?.capture ? { capture: fileSystemClone(resolved.capture) } : {}),
      };
    };
    const preparePayload = (args, ctx, options = {}) => {
      const sourceRef = args && args.sourceRef;
      const kind = sourceRef && typeof sourceRef === "object" ? String(sourceRef.kind || "").toLowerCase() : "";
      const local = new Set(["local", "local_file", "file", "file_version"]).has(kind) && (sourceRef.fileRef != null || sourceRef.ref != null || sourceRef.path != null);
      const payloadDeps = local ? { ...deps, resolveLocalSource: (ref, sourceCtx) => readSource(ref, sourceCtx, { completeRange: true }) } : deps;
      return fileSystemPreparePayload(payloadDeps, args, ctx, options);
    };
    const exportArchive = async ({ writePart } = {}, ctxInput = {}) => {
      // Archive contract: writePart({encoding:"base64", data}, details)；details 是
      // {partId, workspaceId, path, versionId, fileRef, chunkIndex, bytes, hash}。
      // catalog 同时保存 entries、全部不可变 versions、references(alias) 和 contentParts。
      const ctx = context(ctxInput);
      if (typeof writePart !== "function") throw fileSystemError("archive_invalid", "exportArchive 必须提供 writePart");
      const db = await getDb();
      const token = await acquireExportReservation(db, ctx);
      try {
        // Read every metadata row and every content chunk in one readonly
        // transaction. The writePart callbacks run only after this snapshot is
        // closed, so an asynchronous sink cannot split the catalog across IDs.
        const snapshot = await fileSystemTransaction(db, ["fileEntries", "fileVersions", "fileReferences", "fileOperations"], "readonly", async (tx) => {
          const entriesRows = await fileSystemRequest(tx.objectStore("fileEntries").getAll());
          const versionRows = await fileSystemRequest(tx.objectStore("fileVersions").getAll());
          const referenceRows = await fileSystemRequest(tx.objectStore("fileReferences").getAll());
          const operationRows = await fileSystemRequest(tx.objectStore("fileOperations").getAll());
          const scoped = (row) => ctx.workspaceId === "*" || row?.workspaceId === ctx.workspaceId;
          const versions = versionRows.filter((row) => scoped(row) && row?.staged !== true);
          const versionKeys = new Set(versions.map((row) => `${row.workspaceId}\u0000${row.versionId}`));
          const entries = entriesRows.filter((row) => scoped(row) && row?.currentVersionId && versionKeys.has(`${row.workspaceId}\u0000${row.currentVersionId}`));
          const references = referenceRows.filter((row) => scoped(row) && row?.staged !== true && versionKeys.has(`${row.workspaceId}\u0000${row.versionId}`));
          const generationRows = operationRows.filter((row) => row?.operationId === "__generation__" && row?.workspaceId && row.workspaceId !== "*");
          const generations = Object.fromEntries(generationRows.map((row) => [String(row.workspaceId), row.value == null ? null : String(row.value)]));
          const generation = ctx.workspaceId === "*"
            ? null
            : (generations[ctx.workspaceId] == null ? null : String(generations[ctx.workspaceId]));
          return { entries, versions, references, generation, generations };
        });
        const contentParts = [];
        let totalBytes = 0;
        for (const version of snapshot.versions) {
          fileSystemAssertSignal(ctx.signal);
          for (const chunk of version.chunks || []) {
            await renewExportReservation(db, ctx, token);
            const row = await fileSystemTransaction(db, ["fileChunks"], "readonly", async (tx) => fileSystemRequest(
              tx.objectStore("fileChunks").get([version.workspaceId, version.versionId, chunk.chunkIndex]),
            ));
            if (!row?.data) throw fileSystemError("version_unavailable", "归档读取分块失败");
            const data = row.data instanceof Uint8Array ? new Uint8Array(row.data) : new Uint8Array(row.data);
            const partId = `${version.workspaceId}:${version.fileRef}:${row.chunkIndex}`;
            const details = { partId, workspaceId: version.workspaceId, path: version.path, versionId: version.versionId, fileRef: version.fileRef, chunkIndex: row.chunkIndex, bytes: data.byteLength, hash: row.hash };
            await writePart({ encoding: "base64", data: fileSystemBase64(data) }, details);
            contentParts.push(details);
            totalBytes += data.byteLength;
          }
        }
        return { ok: true, catalog: {
          schemaVersion: 1,
          scope: "local-origin",
          storageKind: "browser-indexeddb",
          workspaceId: ctx.workspaceId,
          generation: snapshot.generation,
          ...(ctx.workspaceId === "*" ? { generations: snapshot.generations || {} } : {}),
          bytes: totalBytes,
          entries: snapshot.entries.map((entry) => fileSystemClone(entry)),
          versions: snapshot.versions.map((version) => ({ ...fileSystemClone(version), chunks: (version.chunks || []).map(({ data, ...chunk }) => chunk) })),
          references: snapshot.references.map((reference) => fileSystemClone(reference)),
          contentParts,
        } };
      } finally {
        await releaseExportReservation(db, ctx, token);
      }
    };
    const archiveBytes = async (value, details) => {
      let data = value;
      if (data && typeof data === "object" && data.encoding === "base64") data = fileSystemFromBase64(data.data);
      else if (data && typeof data === "object" && Object.prototype.hasOwnProperty.call(data, "data")) data = data.data;
      const bytes = await fileSystemBytes(data);
      if (details?.bytes != null && bytes.byteLength !== Number(details.bytes)) throw fileSystemError("archive_invalid", "归档分块大小不一致");
      if (details?.hash) {
        const hash = await fileSystemHash(deps, bytes);
        if (hash !== String(details.hash).toLowerCase()) throw fileSystemError("archive_invalid", "归档分块 hash 校验失败");
      }
      return bytes;
    };
    const importPartitionedArchive = async (catalog, options) => {
      const requestedWorkspace = options.workspaceId == null ? catalog.workspaceId : String(options.workspaceId);
      if (requestedWorkspace !== "*") throw fileSystemError("archive_invalid", "全 origin 归档恢复必须使用 wildcard workspaceId");
      if (options.privileged !== true) throw fileSystemError("file_scope_denied", "全 origin 归档恢复需要宿主授权");
      const requestedWorkspaceIds = Array.isArray(options.workspaceIds)
        ? options.workspaceIds.map((value) => String(value || "").trim()).filter((value) => value && value !== "*")
        : [];
      const generationWorkspaceIds = catalog.generations && typeof catalog.generations === "object" && !Array.isArray(catalog.generations)
        ? Object.keys(catalog.generations).map((value) => String(value || "").trim()).filter((value) => value && value !== "*")
        : [];
      const workspaceIds = new Set([...requestedWorkspaceIds, ...generationWorkspaceIds]);
      for (const record of [...catalog.versions, ...catalog.entries, ...catalog.references, ...catalog.contentParts]) {
        if (!record || typeof record.workspaceId !== "string" || !record.workspaceId || record.workspaceId === "*") throw fileSystemError("archive_invalid", "全 origin 归档缺少有效 workspaceId");
        workspaceIds.add(record.workspaceId);
      }
      const groups = [...workspaceIds].map((workspaceId) => {
        const versions = catalog.versions.filter((record) => record.workspaceId === workspaceId);
        const entries = catalog.entries.filter((record) => record.workspaceId === workspaceId);
        const references = catalog.references.filter((record) => record.workspaceId === workspaceId);
        const contentParts = catalog.contentParts.filter((record) => record.workspaceId === workspaceId);
        return {
          ...fileSystemClone(catalog),
          workspaceId,
          bytes: contentParts.reduce((total, part) => total + Number(part.bytes || 0), 0),
          versions,
          entries,
          references,
          contentParts,
          generation: catalog.generations?.[workspaceId] ?? (typeof catalog.generation === "string" ? catalog.generation : null),
        };
      });
      const generationOption = (value, workspaceId) => value && typeof value === "object" && !Array.isArray(value) ? value[workspaceId] : value;
      const handles = [];
      try {
        for (const group of groups) {
          handles.push(await importArchive(group, {
            ...options,
            workspaceId: group.workspaceId,
            privileged: false,
            generation: generationOption(options.generation, group.workspaceId),
            targetGeneration: generationOption(options.targetGeneration, group.workspaceId),
            deferCommit: true,
          }));
        }
      } catch (error) {
        for (const handle of handles.reverse()) {
          try { await handle.rollback?.(); } catch (rollbackError) {}
        }
        throw error;
      }
      const rollbackAll = async () => {
        const errors = [];
        for (const handle of [...handles].reverse()) {
          try { await handle.rollback?.(); } catch (error) { errors.push(error); }
        }
        if (errors.length) throw new Error(`全 origin FileSystem 回滚未完成：${errors.map((error) => error?.message || String(error)).join("；")}`, { cause: errors[0] });
        return { ok: true, rolledBack: true };
      };
      const commitAll = async () => {
        const committed = [];
        try {
          for (const handle of handles) committed.push(await handle.commit());
        } catch (error) {
          try { await rollbackAll(); } catch (rollbackError) { throw new Error(`${error?.message || String(error)}；${rollbackError.message}`, { cause: error }); }
          throw error;
        }
        return { ok: true, generation: committed.every((item) => item.generation === committed[0]?.generation) ? committed[0]?.generation || null : null, imported: committed.reduce((total, item) => total + Number(item.imported || 0), 0) };
      };
      const finalizeAll = async () => {
        const errors = [];
        for (const handle of handles) {
          try { await handle.finalize?.(); } catch (error) { errors.push(error); }
        }
        if (errors.length) throw new Error(`全 origin FileSystem 清理未完成，可重试 finalize：${errors.map((error) => error?.message || String(error)).join("；")}`, { cause: errors[0] });
        return { ok: true, finalized: true };
      };
      const aliases = Object.assign({}, ...handles.map((handle) => handle.aliases || {}));
      const result = { ok: true, staged: true, stageId: fileSystemMakeId(deps, "import-all"), generation: null, imported: 0, aliases, commit: commitAll, finalize: finalizeAll, rollback: rollbackAll };
      if (options.deferCommit === true) return result;
      const committed = await commitAll();
      await finalizeAll();
      return { ...committed, aliases };
    };
    const importArchive = async (catalog, options = {}) => {
      // readPart(details, ctx) 返回 {encoding:"base64",data}、字节数组或 Blob；正文先在
      // IDB 发布事务外校验 bytes/hash，再原子发布 entry。deferCommit 可取得 commit/rollback。
      if (!catalog || catalog.schemaVersion !== 1 || catalog.scope !== "local-origin" || !Array.isArray(catalog.entries) || !Array.isArray(catalog.versions) || !Array.isArray(catalog.contentParts)) throw fileSystemError("archive_invalid", "FileSystem catalog 无效");
      try {
        validateFileSystemCatalog(catalog);
      } catch (error) {
        throw fileSystemError("archive_invalid", String(error?.message || error || "FileSystem catalog 无效"));
      }
      if (typeof options.readPart !== "function") throw fileSystemError("archive_invalid", "importArchive 必须提供 readPart");
      if (catalog.workspaceId === "*" || options.workspaceId === "*") return importPartitionedArchive(catalog, options);
      const sourceGeneration = catalog.generation == null ? null : String(catalog.generation);
      const targetGeneration = options.targetGeneration == null
        ? (options.generation == null ? sourceGeneration : String(options.generation))
        : String(options.targetGeneration);
      const publication = options.publication == null
        ? null
        : options.publication && typeof options.publication === "object" &&
          String(options.publication.kind || "") === "conversation" &&
          String(options.publication.id || "").trim()
          ? { kind: "conversation", id: String(options.publication.id).trim().slice(0, 200) }
          : null;
      if (options.publication != null && !publication) throw fileSystemError("archive_invalid", "FileSystem publication 依据无效");
      const ctx = context({ ...options, workspaceId: options.workspaceId || catalog.workspaceId, generation: targetGeneration });
      const db = await getDb();
      const partsById = new Map();
      for (const part of catalog.contentParts) {
        fileSystemAssertSignal(ctx.signal);
        const value = await options.readPart(fileSystemClone(part), ctx);
        partsById.set(part.partId, await archiveBytes(value, part));
      }
      const payloadByVersion = new Map();
      for (const sourceVersion of catalog.versions) {
        if (!sourceVersion || typeof sourceVersion !== "object" || !sourceVersion.versionId || !sourceVersion.fileRef || !Array.isArray(sourceVersion.chunks)) throw fileSystemError("archive_invalid", "归档版本无效");
        const chunks = [];
        for (const chunk of sourceVersion.chunks) {
          const part = catalog.contentParts.find((item) => item.versionId === sourceVersion.versionId && Number(item.chunkIndex) === Number(chunk.chunkIndex));
          if (!part) throw fileSystemError("archive_invalid", "归档缺少版本分块");
          const data = partsById.get(part.partId);
          if (!data || data.byteLength !== Number(chunk.bytes)) throw fileSystemError("archive_invalid", "归档版本分块大小不一致");
          chunks.push({ chunkIndex: Number(chunk.chunkIndex), bytes: data.byteLength, hash: String(chunk.hash), data });
        }
        const total = chunks.reduce((sum, chunk) => sum + chunk.bytes, 0);
        if (total !== Number(sourceVersion.bytes)) throw fileSystemError("archive_invalid", "归档版本总字节数不一致");
        const full = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) { full.set(chunk.data, offset); offset += chunk.data.byteLength; }
        const hash = await fileSystemHash(deps, full);
        if (hash !== String(sourceVersion.contentHash).toLowerCase()) throw fileSystemError("archive_invalid", "归档版本正文 hash 校验失败");
        payloadByVersion.set(sourceVersion.versionId, { sourceVersion, chunks, bytesLength: total, contentHash: hash });
      }
      const deferred = options.deferCommit === true;
      const stageId = fileSystemMakeId(deps, "import");
      const result = await fileSystemTransaction(db, ["fileEntries", "fileVersions", "fileChunks", "fileReferences", "fileOperations"], "readwrite", async (tx) => {
        const operationsStore = tx.objectStore("fileOperations");
        const previousGenerationRow = await fileSystemRequest(operationsStore.get([ctx.workspaceId, "__generation__"]));
        const previousGeneration = previousGenerationRow?.value == null ? null : String(previousGenerationRow.value);
        if (previousGeneration != null && sourceGeneration != null && previousGeneration !== sourceGeneration && options.replaceGeneration !== true) throw fileSystemError("generation_conflict", "归档 generation 与目标工作区不匹配", { currentGeneration: previousGeneration });
        const generation = deferred
          ? (targetGeneration == null ? previousGeneration : targetGeneration)
          : await ensureGeneration(ctx, tx, targetGeneration, { allowReplace: options.replaceGeneration === true });
        await checkQuota(db, ctx, tx, [...payloadByVersion.values()].reduce((sum, payload) => sum + payload.bytesLength, 0));
        const entriesStore = tx.objectStore("fileEntries");
        const versionsStore = tx.objectStore("fileVersions");
        const chunksStore = tx.objectStore("fileChunks");
        const referencesStore = tx.objectStore("fileReferences");
        const mapping = {};
        const importedBySourceVersion = new Map();
        const referenceKeys = new Set();
        for (const sourceVersion of catalog.versions) if (sourceVersion?.fileRef) referenceKeys.add(String(sourceVersion.fileRef));
        for (const reference of Array.isArray(catalog.references) ? catalog.references : []) if (reference?.fileRef) referenceKeys.add(String(reference.fileRef));
        const previousEntries = (await fileSystemRequest(entriesStore.index("workspaceId").getAll(ctx.workspaceId))).map(fileSystemClone);
        const baselineReferences = (await fileSystemRequest(referencesStore.index("workspaceId").getAll(ctx.workspaceId))).map(fileSystemClone);
        const previousVersions = options.replaceGeneration === true
          ? (await fileSystemRequest(versionsStore.index("workspaceId").getAll(ctx.workspaceId))).map(fileSystemClone)
          : [];
        const previousReferenceRows = options.replaceGeneration === true
          ? (await fileSystemRequest(referencesStore.index("workspaceId").getAll(ctx.workspaceId))).map(fileSystemClone)
          : [];
        const previousReferences = {};
        for (const fileRef of referenceKeys) {
          const previous = await fileSystemRequest(referencesStore.get([ctx.workspaceId, fileRef]));
          if (previous) previousReferences[fileRef] = fileSystemClone(previous);
        }
        const createdReferenceKeys = new Set();
        const referenceRows = [];
        for (const payload of payloadByVersion.values()) {
          const source = payload.sourceVersion;
          const path = fileSystemValidatePath(String(source.path));
          const identity = makeVersionIdentity(ctx);
          const now = fileSystemNow(deps);
          const version = { ...fileSystemClone(source), ...identity, workspaceId: ctx.workspaceId, path, versionId: identity.versionId, revision: identity.revision, fileRef: identity.fileRef, generation, chunks: payload.chunks.map(({ chunkIndex, bytes, hash }) => ({ chunkIndex, bytes, hash })), chunkCount: payload.chunks.length, bytes: payload.bytesLength, contentHash: payload.contentHash, staged: deferred, updatedAt: now, createdAt: now };
          delete version.data;
          versionsStore.put(version);
          for (const chunk of payload.chunks) chunksStore.put({ workspaceId: ctx.workspaceId, versionId: version.versionId, chunkIndex: chunk.chunkIndex, bytes: chunk.bytes, hash: chunk.hash, data: chunk.data });
          mapping[source.fileRef] = version.fileRef;
          createdReferenceKeys.add(String(source.fileRef));
          createdReferenceKeys.add(String(version.fileRef));
          importedBySourceVersion.set(source.versionId, version);
          const importedReferences = [
            { fileRef: source.fileRef, aliasOf: version.fileRef, reason: "archive-alias", createdAt: now },
            { fileRef: version.fileRef, reason: "current", createdAt: now },
          ];
          for (const reference of importedReferences) {
            const row = { ...reference, sourceVersionId: source.versionId };
            referenceRows.push(row);
            if (!deferred) {
              const stored = { ...row };
              delete stored.sourceVersionId;
              referencesStore.put({ ...stored, workspaceId: ctx.workspaceId, versionId: version.versionId, fileId: version.fileId, path, generation });
            }
          }
        }
        for (const reference of Array.isArray(catalog.references) ? catalog.references : []) {
          const localVersion = importedBySourceVersion.get(reference.versionId);
          if (!localVersion || typeof reference.fileRef !== "string" || !reference.fileRef) continue;
          createdReferenceKeys.add(String(reference.fileRef));
          const row = {
            ...fileSystemClone(reference),
            sourceVersionId: reference.versionId,
            fileRef: reference.fileRef,
            aliasOf: reference.fileRef === localVersion.fileRef ? reference.aliasOf : localVersion.fileRef,
          };
          referenceRows.push(row);
          if (!deferred) {
            const stored = { ...row };
            delete stored.sourceVersionId;
            referencesStore.put({
            ...stored,
            workspaceId: ctx.workspaceId,
            versionId: localVersion.versionId,
            fileId: localVersion.fileId,
            path: localVersion.path,
            generation,
            });
          }
        }
        let imported = 0;
        for (const sourceEntry of catalog.entries) {
          const localVersion = importedBySourceVersion.get(sourceEntry.currentVersionId);
          if (!localVersion) continue;
          const path = fileSystemValidatePath(String(sourceEntry.path));
          if (!deferred) {
            entriesStore.put({ ...fileSystemClone(sourceEntry), workspaceId: ctx.workspaceId, path, currentVersionId: localVersion.versionId, currentFileRef: localVersion.fileRef, revision: localVersion.revision, generation, deletedAt: sourceEntry.deletedAt || null, updatedAt: fileSystemNow(deps) });
            imported += 1;
          }
        }
        const replacePaths = new Set(catalog.entries.map((entry) => fileSystemValidatePath(String(entry.path))));
        if (options.replaceGeneration === true && !deferred) {
          for (const entry of previousEntries) if (!replacePaths.has(entry.path)) entriesStore.delete([ctx.workspaceId, entry.path]);
          const createdVersionIds = new Set([...importedBySourceVersion.values()].map((version) => version.versionId));
          for (const version of previousVersions) {
            if (createdVersionIds.has(version.versionId)) continue;
            for (const chunk of version.chunks || []) chunksStore.delete([ctx.workspaceId, version.versionId, chunk.chunkIndex]);
            versionsStore.delete([ctx.workspaceId, version.versionId]);
          }
          for (const reference of previousReferenceRows) {
            if (!createdReferenceKeys.has(String(reference.fileRef))) referencesStore.delete([ctx.workspaceId, reference.fileRef]);
          }
        }
        const localVersions = Object.fromEntries([...importedBySourceVersion.entries()].map(([sourceVersionId, version]) => [sourceVersionId, { versionId: version.versionId, fileRef: version.fileRef, path: version.path }]));
        if (deferred) operationsStore.put({ workspaceId: ctx.workspaceId, operationId: stageId, status: "staged", stage: {
          generation,
          previousGeneration,
          ...(publication ? { publication } : {}),
          mapping,
          localVersions,
          createdReferenceKeys: [...createdReferenceKeys],
          previousVersionIds: previousVersions.map((version) => version.versionId),
          previousReferenceKeys: previousReferenceRows.map((reference) => reference.fileRef),
          entryPaths: [...replacePaths],
          previousEntries,
          baselineEntries: previousEntries,
          baselineReferences,
          referenceRows,
          entryRecords: catalog.entries.map((entry) => fileSystemClone(entry)),
          replaceGeneration: options.replaceGeneration === true,
          entryCount: catalog.entries.length,
          referenceKeys: [...referenceKeys],
          previousReferences,
        }, updatedAt: fileSystemNow(deps) });
        return { generation, mapping, imported, localVersions, previousGeneration };
      });
      if (deferred) {
        const commitOperation = async (operationId, fallbackEntries = [], fallbackReplace = false) => {
          const committed = await fileSystemTransaction(db, ["fileEntries", "fileVersions", "fileReferences", "fileOperations"], "readwrite", async (tx) => {
            const operationsStore = tx.objectStore("fileOperations");
            const stage = await fileSystemRequest(operationsStore.get([ctx.workspaceId, operationId]));
            if (!stage) return { committed: false, imported: 0 };
            if (stage.status === "committed" || stage.status === "finalized") return { committed: true, generation: stage.result?.generation || stage.stage?.generation || null, imported: stage.result?.imported || 0 };
            if (stage.status !== "staged") return { committed: false, imported: 0 };
            const recoveryToken = fileSystemMakeId(deps, "recover");
            await acquireRecoveryLock(tx, ctx, recoveryToken, operationId);
            const entriesStore = tx.objectStore("fileEntries");
            const versionsStore = tx.objectStore("fileVersions");
            const referencesStore = tx.objectStore("fileReferences");
            const replaceGeneration = stage.stage.replaceGeneration === true || fallbackReplace === true;
            const sourceEntries = Array.isArray(stage.stage.entryRecords) ? stage.stage.entryRecords : fallbackEntries;
            const sameEntry = (left, right) => {
              if (!left || !right) return left == null && right == null;
              return String(left.currentVersionId || "") === String(right.currentVersionId || "") &&
                String(left.currentFileRef || "") === String(right.currentFileRef || "") &&
                String(left.revision || "") === String(right.revision || "") &&
                String(left.updatedAt || "") === String(right.updatedAt || "") &&
                String(left.deletedAt || "") === String(right.deletedAt || "");
            };
            const baselineEntries = new Map((stage.stage.baselineEntries || stage.stage.previousEntries || []).map((entry) => [String(entry.path), entry]));
            const existingEntries = await fileSystemRequest(entriesStore.index("workspaceId").getAll(ctx.workspaceId));
            const currentEntries = new Map(existingEntries.map((entry) => [String(entry.path), entry]));
            const currentReferences = await fileSystemRequest(referencesStore.index("workspaceId").getAll(ctx.workspaceId));
            if (!fileSystemRowsEqual(currentReferences, stage.stage.baselineReferences || [])) {
              throw fileSystemError("file_conflict", "暂存归档期间文件引用已发生变化，拒绝发布");
            }
            const targetPaths = new Set((stage.stage.entryPaths || []).map(String));
            const comparePaths = replaceGeneration ? new Set([...baselineEntries.keys(), ...currentEntries.keys()]) : targetPaths;
            for (const path of comparePaths) {
              if (!sameEntry(currentEntries.get(path), baselineEntries.get(path))) {
                throw fileSystemError("file_conflict", "暂存归档期间工作区已发生写入，拒绝覆盖并发修改", { path });
              }
            }
            const generationRow = await fileSystemRequest(operationsStore.get([ctx.workspaceId, "__generation__"]));
            const currentGenerationValue = generationRow?.value == null ? null : String(generationRow.value);
            const previousGeneration = stage.stage.previousGeneration == null ? null : String(stage.stage.previousGeneration);
            if (currentGenerationValue !== previousGeneration) {
              throw fileSystemError("generation_conflict", "暂存归档期间 generation 已变化，拒绝发布", { currentGeneration: currentGenerationValue, expectedGeneration: previousGeneration });
            }
            const generation = stage.stage.generation == null ? currentGenerationValue : String(stage.stage.generation);
            if (generation != null) operationsStore.put({ workspaceId: ctx.workspaceId, operationId: "__generation__", status: "generation", value: generation, updatedAt: fileSystemNow(deps) });
            if (replaceGeneration) {
              for (const entry of existingEntries) if (!targetPaths.has(entry.path)) entriesStore.delete([ctx.workspaceId, entry.path]);
            }
            let imported = 0;
            const localVersions = new Map(Object.values(stage.stage.localVersions || {}).map((value) => [String(value.versionId), value]));
            for (const localVersion of localVersions.values()) {
              const version = await fileSystemRequest(versionsStore.get([ctx.workspaceId, localVersion.versionId]));
              if (!version) throw fileSystemError("version_unavailable", "暂存归档版本不可用");
              version.staged = false;
              version.generation = generation;
              versionsStore.put(version);
            }
            for (const sourceEntry of sourceEntries) {
              const local = stage.stage.localVersions[sourceEntry.currentVersionId];
              if (!local) continue;
              const localVersion = await fileSystemRequest(versionsStore.get([ctx.workspaceId, local.versionId]));
              if (!localVersion) throw fileSystemError("version_unavailable", "暂存归档版本不可用");
              entriesStore.put({ ...fileSystemClone(sourceEntry), workspaceId: ctx.workspaceId, path: fileSystemValidatePath(String(sourceEntry.path)), currentVersionId: localVersion.versionId, currentFileRef: localVersion.fileRef, revision: localVersion.revision, generation, deletedAt: sourceEntry.deletedAt || null, updatedAt: fileSystemNow(deps) });
              localVersion.staged = false;
              localVersion.generation = generation;
              versionsStore.put(localVersion);
              imported += 1;
            }
            for (const reference of stage.stage.referenceRows || []) {
              const local = stage.stage.localVersions[reference.sourceVersionId];
              if (!local) continue;
              const localVersion = await fileSystemRequest(versionsStore.get([ctx.workspaceId, local.versionId]));
              if (!localVersion) throw fileSystemError("version_unavailable", "暂存归档引用版本不可用");
              const row = { ...fileSystemClone(reference) };
              delete row.sourceVersionId;
              referencesStore.put({ ...row, workspaceId: ctx.workspaceId, versionId: localVersion.versionId, fileId: localVersion.fileId, path: localVersion.path, generation });
            }
            const publishedEntries = await fileSystemRequest(entriesStore.index("workspaceId").getAll(ctx.workspaceId));
            const publishedReferences = await fileSystemRequest(referencesStore.index("workspaceId").getAll(ctx.workspaceId));
            const publishedStage = {
              ...stage,
              stage: {
                ...stage.stage,
                publishedEntries: publishedEntries.map(fileSystemClone),
                publishedReferences: publishedReferences.map(fileSystemClone),
                publishedGeneration: generation == null ? null : String(generation),
              },
            };
            releaseRecoveryLock(tx, ctx, recoveryToken);
            operationsStore.put({ ...publishedStage, status: "committed", result: { ok: true, generation, imported }, updatedAt: fileSystemNow(deps) });
            return { committed: true, generation, imported };
          });
          changed({ action: "import", workspaceId: ctx.workspaceId, generation: committed.generation || result.generation, imported: committed.imported || 0 });
          return { ok: true, ...committed };
        };
        const commit = () => commitOperation(stageId, catalog.entries, options.replaceGeneration === true);
        const finalize = async () => {
          const finalized = await fileSystemTransaction(db, ["fileVersions", "fileChunks", "fileReferences", "fileOperations"], "readwrite", async (tx) => {
            await assertNoExportReservation(tx, ctx.workspaceId);
            const operationsStore = tx.objectStore("fileOperations");
            const stage = await fileSystemRequest(operationsStore.get([ctx.workspaceId, stageId]));
            if (!stage || stage.status === "finalized") return { finalized: true, cleaned: false };
            if (stage.status !== "committed") return { finalized: false, cleaned: false };
            const recoveryToken = fileSystemMakeId(deps, "recover");
            await acquireRecoveryLock(tx, ctx, recoveryToken, stageId);
            const versionsStore = tx.objectStore("fileVersions");
            const chunksStore = tx.objectStore("fileChunks");
            const referencesStore = tx.objectStore("fileReferences");
            const createdVersionIds = new Set(Object.values(stage.stage.localVersions || {}).map((version) => version.versionId));
            if (stage.stage.replaceGeneration === true) {
              for (const versionId of stage.stage.previousVersionIds || []) {
                if (createdVersionIds.has(versionId)) continue;
                const previous = await fileSystemRequest(versionsStore.get([ctx.workspaceId, versionId]));
                for (const chunk of previous?.chunks || []) chunksStore.delete([ctx.workspaceId, versionId, chunk.chunkIndex]);
                versionsStore.delete([ctx.workspaceId, versionId]);
              }
              const createdReferenceKeys = new Set(stage.stage.createdReferenceKeys || []);
              for (const fileRef of stage.stage.previousReferenceKeys || []) {
                if (!createdReferenceKeys.has(String(fileRef))) referencesStore.delete([ctx.workspaceId, fileRef]);
              }
            }
            releaseRecoveryLock(tx, ctx, recoveryToken);
            operationsStore.put({ ...stage, status: "finalized", updatedAt: fileSystemNow(deps) });
            return { finalized: true, cleaned: true };
          });
          return finalized;
        };
        const rollback = async () => {
          const rolledBack = await rollbackImportOperation(db, ctx, stageId);
          if (rolledBack.rolledBack) changed({ action: "import-rollback", workspaceId: ctx.workspaceId, generation: result.previousGeneration || null });
          return rolledBack;
        };
        return { ok: true, staged: true, stageId, generation: result.generation, imported: 0, aliases: result.mapping, commit, finalize, rollback };
      }
      changed({ action: "import", workspaceId: ctx.workspaceId, generation: result.generation, imported: result.imported });
      return { ok: true, generation: result.generation, imported: result.imported, aliases: result.mapping };
    };
    const reconcile = async (options = {}, ctxInput = {}) => {
      const ctx = context(ctxInput);
      const db = await getDb();
      const action = String(options.action || "inspect").toLowerCase();
      const requestedId = options.operationId == null ? "" : String(options.operationId);
      const rows = await fileSystemTransaction(db, ["fileOperations"], "readonly", async (tx) => {
        const all = await fileSystemRequest(tx.objectStore("fileOperations").index("workspaceId").getAll(ctx.workspaceId));
        const candidates = ctx.workspaceId === "*"
          ? await fileSystemRequest(tx.objectStore("fileOperations").getAll())
          : all;
        return candidates.filter((row) => row && row.stage && ["staged", "committed", "finalized"].includes(row.status));
      });
      if (!requestedId || action === "inspect") {
        return {
          ok: true,
          pending: rows
            .filter((row) => ["staged", "committed"].includes(row.status))
            .map((row) => ({
              workspaceId: row.workspaceId,
              operationId: row.operationId,
              status: row.status,
              generation: row.stage?.generation || null,
              ...(row.stage?.publication ? { publication: fileSystemClone(row.stage.publication) } : {}),
              updatedAt: row.updatedAt || null,
              imported: row.stage?.entryCount || 0,
            })),
        };
      }
      const target = rows.find((row) => String(row.operationId) === requestedId);
      if (!target) throw fileSystemError("operation_not_found", "FileSystem 恢复日志不存在");
      const sameEntry = (left, right) => {
        if (!left || !right) return left == null && right == null;
        return String(left.currentVersionId || "") === String(right.currentVersionId || "") &&
          String(left.currentFileRef || "") === String(right.currentFileRef || "") &&
          String(left.revision || "") === String(right.revision || "") &&
          String(left.updatedAt || "") === String(right.updatedAt || "") &&
          String(left.deletedAt || "") === String(right.deletedAt || "");
      };
      if (action === "rollback") {
        const result = await rollbackImportOperation(db, ctx, requestedId);
        if (result.rolledBack) changed({ action: "import-rollback", workspaceId: ctx.workspaceId, operationId: requestedId, generation: result.generation || null });
        return result;
      }
      if (action === "commit") {
        const committed = await fileSystemTransaction(db, ["fileEntries", "fileVersions", "fileReferences", "fileOperations"], "readwrite", async (tx) => {
          const operations = tx.objectStore("fileOperations");
          const stage = await fileSystemRequest(operations.get([ctx.workspaceId, requestedId]));
          if (!stage || stage.status === "finalized") return { ok: true, committed: true, generation: stage?.result?.generation || null, imported: stage?.result?.imported || 0 };
          if (stage.status === "committed") return { ok: true, committed: true, generation: stage.result?.generation || null, imported: stage.result?.imported || 0 };
          const token = fileSystemMakeId(deps, "recover");
          await acquireRecoveryLock(tx, ctx, token, requestedId);
          const entriesStore = tx.objectStore("fileEntries");
          const versionsStore = tx.objectStore("fileVersions");
          const referencesStore = tx.objectStore("fileReferences");
          const baselineEntries = new Map((stage.stage.baselineEntries || []).map((entry) => [String(entry.path), entry]));
          const existingEntries = await fileSystemRequest(entriesStore.index("workspaceId").getAll(ctx.workspaceId));
          const currentEntries = new Map(existingEntries.map((entry) => [String(entry.path), entry]));
          const targetPaths = new Set((stage.stage.entryPaths || []).map(String));
          const comparePaths = stage.stage.replaceGeneration === true ? new Set([...baselineEntries.keys(), ...currentEntries.keys()]) : targetPaths;
          for (const path of comparePaths) if (!sameEntry(currentEntries.get(path), baselineEntries.get(path))) throw fileSystemError("file_conflict", "暂存归档期间工作区已发生写入，拒绝发布", { path });
          const currentReferences = await fileSystemRequest(referencesStore.index("workspaceId").getAll(ctx.workspaceId));
          if (!fileSystemRowsEqual(currentReferences, stage.stage.baselineReferences || [])) throw fileSystemError("file_conflict", "暂存归档期间文件引用已发生变化，拒绝发布");
          const generationRow = await fileSystemRequest(operations.get([ctx.workspaceId, "__generation__"]));
          const currentGenerationValue = generationRow?.value == null ? null : String(generationRow.value);
          const previousGeneration = stage.stage.previousGeneration == null ? null : String(stage.stage.previousGeneration);
          if (currentGenerationValue !== previousGeneration) throw fileSystemError("generation_conflict", "暂存归档期间 generation 已变化，拒绝发布", { currentGeneration: currentGenerationValue, expectedGeneration: previousGeneration });
          const generation = stage.stage.generation == null ? currentGenerationValue : String(stage.stage.generation);
          if (generation != null) operations.put({ workspaceId: ctx.workspaceId, operationId: "__generation__", status: "generation", value: generation, updatedAt: fileSystemNow(deps) });
          if (stage.stage.replaceGeneration === true) for (const entry of existingEntries) if (!targetPaths.has(entry.path)) entriesStore.delete([ctx.workspaceId, entry.path]);
          const localVersions = Object.values(stage.stage.localVersions || {});
          for (const local of localVersions) {
            const version = await fileSystemRequest(versionsStore.get([ctx.workspaceId, local.versionId]));
            if (!version) throw fileSystemError("version_unavailable", "暂存归档版本不可用");
            versionsStore.put({ ...version, staged: false, generation });
          }
          let imported = 0;
          for (const sourceEntry of stage.stage.entryRecords || []) {
            const local = stage.stage.localVersions[sourceEntry.currentVersionId];
            if (!local) continue;
            const version = await fileSystemRequest(versionsStore.get([ctx.workspaceId, local.versionId]));
            entriesStore.put({ ...fileSystemClone(sourceEntry), workspaceId: ctx.workspaceId, path: fileSystemValidatePath(String(sourceEntry.path)), currentVersionId: version.versionId, currentFileRef: version.fileRef, revision: version.revision, generation, deletedAt: sourceEntry.deletedAt || null, updatedAt: fileSystemNow(deps) });
            imported += 1;
          }
          for (const reference of stage.stage.referenceRows || []) {
            const local = stage.stage.localVersions[reference.sourceVersionId];
            if (!local) continue;
            const version = await fileSystemRequest(versionsStore.get([ctx.workspaceId, local.versionId]));
            const row = { ...fileSystemClone(reference) };
            delete row.sourceVersionId;
            referencesStore.put({ ...row, workspaceId: ctx.workspaceId, versionId: version.versionId, fileId: version.fileId, path: version.path, generation });
          }
          const publishedEntries = await fileSystemRequest(entriesStore.index("workspaceId").getAll(ctx.workspaceId));
          const publishedReferences = await fileSystemRequest(referencesStore.index("workspaceId").getAll(ctx.workspaceId));
          const publishedStage = {
            ...stage,
            stage: {
              ...stage.stage,
              publishedEntries: publishedEntries.map(fileSystemClone),
              publishedReferences: publishedReferences.map(fileSystemClone),
              publishedGeneration: generation == null ? null : String(generation),
            },
          };
          releaseRecoveryLock(tx, ctx, token);
          operations.put({ ...publishedStage, status: "committed", result: { ok: true, generation, imported }, updatedAt: fileSystemNow(deps) });
          return { ok: true, committed: true, generation, imported };
        });
        changed({ action: "import", workspaceId: ctx.workspaceId, operationId: requestedId, generation: committed.generation || null, imported: committed.imported || 0 });
        return committed;
      }
      if (action === "finalize") {
        const finalized = await fileSystemTransaction(db, ["fileVersions", "fileChunks", "fileReferences", "fileOperations"], "readwrite", async (tx) => {
          await assertNoExportReservation(tx, ctx.workspaceId);
          const operations = tx.objectStore("fileOperations");
          const stage = await fileSystemRequest(operations.get([ctx.workspaceId, requestedId]));
          if (!stage || stage.status === "finalized") return { ok: true, finalized: true, cleaned: false };
          if (stage.status !== "committed") return { ok: true, finalized: false, cleaned: false };
          const token = fileSystemMakeId(deps, "recover");
          await acquireRecoveryLock(tx, ctx, token, requestedId);
          const versions = tx.objectStore("fileVersions");
          const chunks = tx.objectStore("fileChunks");
          const references = tx.objectStore("fileReferences");
          const created = new Set(Object.values(stage.stage.localVersions || {}).map((row) => String(row.versionId)));
          if (stage.stage.replaceGeneration === true) {
            for (const versionId of stage.stage.previousVersionIds || []) {
              if (created.has(String(versionId))) continue;
              const previous = await fileSystemRequest(versions.get([ctx.workspaceId, versionId]));
              for (const chunk of previous?.chunks || []) chunks.delete([ctx.workspaceId, versionId, chunk.chunkIndex]);
              versions.delete([ctx.workspaceId, versionId]);
            }
            for (const fileRef of stage.stage.previousReferenceKeys || []) if (!stage.stage.createdReferenceKeys?.includes(String(fileRef))) references.delete([ctx.workspaceId, fileRef]);
          }
          releaseRecoveryLock(tx, ctx, token);
          operations.put({ ...stage, status: "finalized", updatedAt: fileSystemNow(deps) });
          return { ok: true, finalized: true, cleaned: true };
        });
        return finalized;
      }
      throw fileSystemError("action_invalid", "reconcile action 必须是 inspect、commit、rollback 或 finalize");
    };
    return { info, clearWorkspace, listWorkspaces, list, stat, read, write, append, edit, remove, search, readSource, exportArchive, importArchive, reconcile };
  }

  /**
   * @typedef {Object} FileSystemAdapter
   * @property {(ctx: Object) => Promise<Object>} info
   * @property {(args: Object, ctx: Object) => Promise<Object>} list
   * @property {(args: Object, ctx: Object) => Promise<Object>} stat
   * @property {(args: Object, ctx: Object) => Promise<Object>} read
   * @property {(args: Object, ctx: Object) => Promise<Object>} write
   * @property {(args: Object, ctx: Object) => Promise<Object>} append
   * @property {(args: Object, ctx: Object) => Promise<Object>} edit
   * @property {(args: Object, ctx: Object) => Promise<Object>} remove
   * @property {(args: Object, ctx: Object) => Promise<Object>} search
   * @property {(source: Object, ctx: Object, options?: Object) => Promise<Object>} readSource
   * @property {(options: Object, ctx: Object) => Promise<Object>=} clearWorkspace
   * @property {(options: Object, ctx: Object) => Promise<Object>=} listWorkspaces
   * @property {(options: Object, ctx: Object) => Promise<Object>=} exportArchive
   * @property {(catalog: Object, options: Object) => Promise<Object>=} importArchive
   * @property {(options: Object, ctx: Object) => Promise<Object>=} reconcile
   */
  const FILE_SYSTEM_REQUIRED_ADAPTER_METHODS = Object.freeze([
    "info", "list", "stat", "read", "write", "append", "edit", "remove", "search", "readSource",
  ]);
  const FILE_SYSTEM_OPTIONAL_ADAPTER_METHODS = Object.freeze(["clearWorkspace", "listWorkspaces", "exportArchive", "importArchive", "reconcile"]);
  const FILE_SYSTEM_EXECUTE_ACTIONS = Object.freeze(["info", "list", "stat", "read", "write", "append", "edit", "remove", "search"]);

  function fileSystemPlainObject(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }

  function validateFileSystemCatalog(catalog) {
    const wildcard = catalog?.workspaceId === "*";
    if (!fileSystemPlainObject(catalog) || catalog.schemaVersion !== 1 || catalog.scope !== "local-origin" ||
        catalog.storageKind !== "browser-indexeddb" || typeof catalog.workspaceId !== "string" || !catalog.workspaceId ||
        catalog.workspaceId.length > 512 || wildcard && ![null, undefined].includes(catalog.generation) ||
        !wildcard && ![null, undefined].includes(catalog.generation) && typeof catalog.generation !== "string" ||
        wildcard && catalog.generations !== undefined && (!fileSystemPlainObject(catalog.generations) || Object.keys(catalog.generations).some((workspaceId) =>
          !workspaceId || workspaceId === "*" || workspaceId.length > 512 || ![null, undefined].includes(catalog.generations[workspaceId]) && typeof catalog.generations[workspaceId] !== "string")) ||
        !Number.isSafeInteger(catalog.bytes) || catalog.bytes < 0 || !Array.isArray(catalog.entries) ||
        !Array.isArray(catalog.versions) || !Array.isArray(catalog.references) || !Array.isArray(catalog.contentParts) ||
        catalog.entries.length > 10000 || catalog.versions.length > 10000 || catalog.references.length > 50000 || catalog.contentParts.length > 50000) {
      throw new Error("FileSystem catalog 格式无效");
    }
    const versions = new Map();
    const canonicalRefs = new Map();
    const workspaceMatches = (workspaceId) => typeof workspaceId === "string" && workspaceId && workspaceId !== "*" && (wildcard || workspaceId === catalog.workspaceId);
    const identityKey = (workspaceId, value) => `${workspaceId}\u0000${value}`;
    for (const version of catalog.versions) {
      if (!fileSystemPlainObject(version) || typeof version.versionId !== "string" || !version.versionId || typeof version.fileRef !== "string" || !version.fileRef ||
          typeof version.path !== "string" || !workspaceMatches(version.workspaceId) || version.staged === true ||
          !Array.isArray(version.chunks) || !Number.isSafeInteger(version.chunkCount) || version.chunkCount !== version.chunks.length ||
          !Number.isSafeInteger(version.bytes) || version.bytes < 0 || typeof version.contentHash !== "string" || !/^[a-f0-9]{64}$/.test(version.contentHash)) {
        throw new Error("FileSystem 版本格式无效");
      }
      const versionKey = identityKey(version.workspaceId, version.versionId);
      const refKey = identityKey(version.workspaceId, version.fileRef);
      if (versions.has(versionKey) || canonicalRefs.has(refKey)) throw new Error("FileSystem 版本标识重复");
      versions.set(versionKey, version); canonicalRefs.set(refKey, versionKey);
      const chunks = new Set();
      for (const chunk of version.chunks) {
        if (!fileSystemPlainObject(chunk) || !Number.isSafeInteger(chunk.chunkIndex) || chunk.chunkIndex < 0 || chunks.has(chunk.chunkIndex) ||
            !Number.isSafeInteger(chunk.bytes) || chunk.bytes <= 0 || typeof chunk.hash !== "string" || !/^[a-f0-9]{64}$/.test(chunk.hash)) throw new Error("FileSystem 版本分块无效");
        chunks.add(chunk.chunkIndex);
      }
    }
    const paths = new Set();
    for (const entry of catalog.entries) {
      if (!fileSystemPlainObject(entry) || !workspaceMatches(entry.workspaceId) || typeof entry.path !== "string" ||
          !entry.path || paths.has(identityKey(entry.workspaceId, entry.path)) || typeof entry.currentVersionId !== "string" || typeof entry.currentFileRef !== "string") throw new Error("FileSystem 活动路径无效");
      const version = versions.get(identityKey(entry.workspaceId, entry.currentVersionId));
      if (!version || version.fileRef !== entry.currentFileRef || version.path !== entry.path) throw new Error("FileSystem entry 引用无效");
      paths.add(identityKey(entry.workspaceId, entry.path));
    }
    const contentKeys = new Set();
    const partIds = new Set();
    for (const part of catalog.contentParts) {
      if (!fileSystemPlainObject(part) || typeof part.partId !== "string" || !part.partId || !workspaceMatches(part.workspaceId) ||
          typeof part.path !== "string" || typeof part.versionId !== "string" || typeof part.fileRef !== "string" || !Number.isSafeInteger(part.chunkIndex) ||
          !Number.isSafeInteger(part.bytes) || part.bytes <= 0 || typeof part.hash !== "string" || !/^[a-f0-9]{64}$/.test(part.hash)) throw new Error("FileSystem 正文分段索引无效");
      if (partIds.has(part.partId)) throw new Error("FileSystem 正文分段标识重复");
      const key = `${part.workspaceId}\u0000${part.versionId}\u0000${part.chunkIndex}`;
      if (contentKeys.has(key)) throw new Error("FileSystem 正文分段重复");
      const version = versions.get(identityKey(part.workspaceId, part.versionId));
      const chunk = version?.chunks?.find((candidate) => candidate.chunkIndex === part.chunkIndex);
      if (!version || !chunk || version.fileRef !== part.fileRef || version.path !== part.path || chunk.bytes !== part.bytes || chunk.hash !== part.hash) throw new Error("FileSystem 正文分段引用无效");
      partIds.add(part.partId);
      contentKeys.add(key);
    }
    for (const version of versions.values()) for (const chunk of version.chunks) if (!contentKeys.has(`${version.workspaceId}\u0000${version.versionId}\u0000${chunk.chunkIndex}`)) throw new Error("FileSystem 版本缺少正文分段");
    if (catalog.bytes !== [...versions.values()].reduce((sum, version) => sum + version.bytes, 0)) throw new Error("FileSystem catalog bytes 不一致");
    const referenceKeys = new Set();
    for (const reference of catalog.references) {
      const referenceKey = identityKey(reference?.workspaceId, reference?.fileRef);
      if (!fileSystemPlainObject(reference) || !workspaceMatches(reference.workspaceId) || reference.staged === true ||
          typeof reference.fileRef !== "string" || !reference.fileRef || typeof reference.versionId !== "string" || !reference.versionId ||
          typeof reference.fileId !== "string" || !reference.fileId || typeof reference.path !== "string" || !reference.path ||
          referenceKeys.has(referenceKey)) throw new Error("FileSystem reference 引用无效");
      const versionKey = identityKey(reference.workspaceId, reference.versionId);
      const version = versions.get(versionKey);
      if (!version || version.fileId !== reference.fileId || version.path !== reference.path || reference.generation !== version.generation) {
        throw new Error("FileSystem reference 引用无效");
      }
      const canonicalOwner = canonicalRefs.get(referenceKey);
      if (canonicalOwner !== undefined && canonicalOwner !== versionKey) throw new Error("FileSystem reference 引用无效");
      if (reference.fileRef === version.fileRef ? reference.aliasOf !== undefined : reference.aliasOf !== version.fileRef) {
        throw new Error("FileSystem reference alias 无效");
      }
      referenceKeys.add(referenceKey);
    }
    return catalog;
  }
  function createFileSystem(options = {}) {
    const adapter = options && options.adapter;
    if (!adapter || FILE_SYSTEM_REQUIRED_ADAPTER_METHODS.some((name) => typeof adapter[name] !== "function")) {
      throw fileSystemError("storage_unavailable", "FileSystem 必须注入完整语义 adapter");
    }
    const api = Object.fromEntries(FILE_SYSTEM_REQUIRED_ADAPTER_METHODS.map((name) => [name, adapter[name].bind(adapter)]));
    api.execute = async (args = {}, ctx = {}) => {
      const action = String(args?.action || "").toLowerCase();
      if (!FILE_SYSTEM_EXECUTE_ACTIONS.includes(action)) throw fileSystemError("action_invalid", `未知 FileSystem action：${action}`);
      if (action === "info") return api.info(ctx);
      return api[action](args, ctx);
    };
    for (const name of FILE_SYSTEM_OPTIONAL_ADAPTER_METHODS) {
      api[name] = typeof adapter[name] === "function"
        ? adapter[name].bind(adapter)
        : async () => { throw fileSystemError("capability_unavailable", `当前 FileSystem adapter 不支持 ${name}`); };
    }
    return Object.freeze(api);
  }

  // ---------- FileSystem 独立模块结束 ----------
