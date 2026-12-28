/**
 * OML fork 补丁：把上游 opencode TUI 插件的 prebuilt bundle 变成 OML 维护版。
 *
 * 纯函数，无 IO、无网络，便于测试与复现。sync.ts 负责读 bundle/ → apply → 写 live cache。
 *
 * 设计约束（用户 B 路线决策）：
 *   - 不改插件的 slot id / npm 名 → tui.json 与宿主 loader 仍认得，测试断言不动。
 *   - KV 前缀隔离是「幽灵会话」修复的核心：旧 subagent_magazine.session_data 是
 *     2026-11-12 TUI「Session not found」残留源；换前缀后永远不再读到旧残留。
 *   - 只迁移「用户设置」（lang/order/...），绝不迁 session_data —— 迁它等于把幽灵搬回来。
 *   - clearedIds / prune 逻辑一字不改（仍在 bundle 内，防幽灵的第二道闸）。
 *   - running 版本（magazine 1.5.2 / visual-cache 1.6.2）无 dbSync 开关，故不处理。
 */

export interface PatchResult {
  src: string
  /** 实际落地的替换计数（用于测试与幂等判定） */
  changes: Record<string, number>
}

/** 替换全部出现次数，返回次数（用于断言，不静默漏改）。 */
function replaceAll(src: string, from: string, to: string): { src: string; count: number } {
  const count = src.split(from).length - 1
  return { src: src.split(from).join(to), count }
}

/**
 * 全局语言：两个面板都跟随 `oml.json` 的 language（CLI `omo settings` 改一处即全局生效）。
 * 优先级：插件自己的 KV 覆盖 > oml.json.language > 系统 Intl locale。
 * 用 process.getBuiltinModule 取 node:fs/os，避免给 bundle 增加顶层 import。
 */
const OML_LANG_HELPER = `
function omlGlobalLang() {
  try {
    var loader = typeof process !== "undefined" ? process.getBuiltinModule : void 0;
    if (!loader) return void 0;
    var fs = loader("node:fs");
    var os = loader("node:os");
    var path = loader("node:path");
    if (!fs || !os || !path) return void 0;
    var env = typeof process !== "undefined" && process.env ? process.env : {};
    var dir = env.OPENCODE_CONFIG_DIR || path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "opencode");
    var cfg = JSON.parse(fs.readFileSync(dir + "/oml.json", "utf8"));
    var lang = cfg && typeof cfg.language === "string" ? cfg.language.trim().toLowerCase() : "";
    if (lang === "") return void 0;
    var base = lang.split(/[-_]/)[0];
    if (base === "zh" || base === "en" || base === "ja" || base === "ko") return base;
    return void 0;
  } catch { return void 0; }
}
`

const MAG_LEGACY_PREFIX = "subagent_magazine"
const MAG_NEW_PREFIX = "oml_subagent_magazine"
const VC_LEGACY_PREFIX = "cache_panel"
const VC_NEW_PREFIX = "oml_cache_panel"

/**
 * 面板显示名的兜底：上游在 title 为空时直接显示 agent 名（explore/general…），
 * 一列同名无法区分。这里改成「3 字母前缀 + 会话尾 4 位」，与 OML 会话标题
 * `exp t64` / `gen t70←t64` 同构；有 title 时原样返回（OML 标题优先）。
 */
const MAG_TITLE_HELPER = `
function omlStatusPrefix(e) {
  if (e.status === "error") return "\\u5931\\u8D25 ";      // 失败
  if (e.status === "cancelled") return "\\u53D6\\u6D88 ";  // 取消
  if (e.status === "running" || e.status === "cancel_requested") return "\\u8FD0\\u884C "; // 运行
  if (e.status === "done") return "\\u5B8C\\u6210 "; // 完成
  return "";
}
var __omlTaskCache = { at: 0, bySession: new Map(), byId: new Map() };
function omlTaskIndex() {
  const now = Date.now();
  if (now - __omlTaskCache.at < 3000) return __omlTaskCache;
  try {
    const fs = process.getBuiltinModule("node:fs");
    const os = process.getBuiltinModule("node:os");
    const path = process.getBuiltinModule("node:path");
    const env = process.env || {};
    const dir = env.OML_STATE_DIR || path.join(env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state"), "oml");
    const data = JSON.parse(fs.readFileSync(path.join(dir, "tasks.json"), "utf8"));
    const list = data && data.tasks ? Object.values(data.tasks) : (Array.isArray(data) ? data : []);
    const bySession = new Map(); const byId = new Map();
    for (const t of list) if (t && t.id) byId.set(t.id, t);
    for (const t of list) if (t && t.sessionId) bySession.set(t.sessionId, t);
    __omlTaskCache = { at: now, bySession, byId };
  } catch {
    // tasks.json 缺失/损坏：退回上一份缓存并节流 3s，不让索引读失败连累已被解析出的 linked 数据。
    __omlTaskCache = { at: now, bySession: __omlTaskCache.bySession, byId: __omlTaskCache.byId };
  }
  return __omlTaskCache;
}
function omlTaskTag(e) {
  try {
    if (!e.sessionId) return "";
    const idx = omlTaskIndex();
    const task = idx.bySession.get(e.sessionId);
    if (!task) return "";
    const parent = task.parentId ? idx.byId.get(task.parentId) : void 0;
    if (parent && parent.kind === "team") {
      const role = (parent.members || []).find((m) => m && m.taskId === task.id)?.role;
      return "[\\u961F" + (role ? ":" + role : "") + "] "; // 队
    }
    if (task.parentId) return "[\\u5D4C] "; // 嵌
    return "";
  } catch {
    return "";
  }
}
/** 会话对象上的 tokens 汇总（TUI 的 messages 可能未加载，作第二兜底）。 */
function omlSessionTokens(s) {
  try {
    var t = s && s.tokens;
    if (!t) return void 0;
    var v = (Number(t.input) || 0) + (Number(t.output) || 0) + (Number(t.reasoning) || 0) + (Number(t.cache && t.cache.read) || 0) + (Number(t.cache && t.cache.write) || 0);
    return v > 0 ? v : void 0;
  } catch (e) { return void 0; }
}
/**
 * task 工具条目本身没有子会话字段（state.metadata 只有 truncated），
 * 但 state.output 里有 taskId（派发）或 tasks[]（status）。用 tasks.json
 * 把 taskId 映射到真实会话/时间/状态，才能显示真实时长与上下文。
 */
function omlTaskLink(st) {
  try {
    var out = st && st.output;
    var id = null;
    var linked = null;
    if (typeof out === "string") {
      try {
        var j = JSON.parse(out);
        var arr = j && j.tasks ? j.tasks : (Array.isArray(j) ? j : null);
        if (arr) {
          for (var i = 0; i < arr.length; i++) {
            var t = arr[i];
            if (t && t.id) {
              id = String(t.id);
              if (t.sessionId) { linked = t; break; }
            }
          }
        }
      } catch (e) {}
      if (!linked) {
        var m = /已(?:派发|续接|提交)[^\\n]*?\\b(t\\d+)\\b/.exec(out) || /\\b(t\\d+)\\b/.exec(out);
        if (m) id = m[1];
      }
    }
    var inp = st && st.input;
    if (!id && inp && inp.taskId) id = String(inp.taskId);
    if (!id) return null;
    var task = linked || omlTaskIndex().byId.get(id);
    if (!task) return { id: id };
    return { id: id, sessionId: task.sessionId, title: task.title, status: task.status, createdAt: task.createdAt, updatedAt: task.updatedAt };
  } catch (e) { return null; }
}
function omlDisplayTitle(e) {
  var t = e && e.title ? String(e.title) : "";
  if (t !== "") return t;
  var a = e && e.agent ? String(e.agent) : "tsk";
  var map = { explore: "exp", general: "gen", task: "tsk", "sisyphus-junior": "tsk", oracle: "orc", momus: "mom", librarian: "lib", prometheus: "pro", atlas: "atl", build: "bld", plan: "pln", sisyphus: "sis" };
  var p = map[a] || a.slice(0, 3);
  var raw = e && (e.sessionId || e.id) ? String(e.sessionId || e.id) : "";
  var short = raw.replace(/^sub:/, "").replace(/^tool:/, "").replace(/[^a-zA-Z0-9]/g, "").slice(-4);
  return short !== "" ? p + " " + short : p;
}
`

/** 迁移块：只拷贝用户偏好键，显式排除 session_data。 */
const MAG_MIGRATION = `
  // ---- OML fork: 仅迁移用户设置，绝不迁 session_data（幽灵会话残留源）----
  try {
    const __omlLegacyPrefix = "${MAG_LEGACY_PREFIX}";
    const __omlSettings = ["lang", "max_entries", "order", "scroll_mode", "open", "ttl_days"];
    for (const __k of __omlSettings) {
      const __fresh = \`\${KV_PREFIX}.\${__k}\`;
      if (api.kv.get(__fresh, null) == null) {
        const __old = api.kv.get(\`\${__omlLegacyPrefix}.\${__k}\`, null);
        if (__old != null) api.kv.set(__fresh, __old);
      }
    }
  } catch {}
  // ---- end OML fork ----
`

/**
 * Magazine 补丁：KV 前缀隔离 + 设置迁移 + fork 版本标记。
 * 幂等：已是新前缀时 prefix 替换计数为 0，迁移块不重复注入。
 */
export function patchMagazine(input: string): PatchResult {
  let src = input
  const changes: Record<string, number> = {}

  // 1) 前缀声明（仅 1 处）
  let r = replaceAll(src, `var KV_PREFIX = "${MAG_LEGACY_PREFIX}";`, `var KV_PREFIX = "${MAG_NEW_PREFIX}";`)
  src = r.src
  changes["mag.prefixDecl"] = r.count

  // 2) 注入迁移块（紧跟 tui 入口，仅在新前缀且未注入过时）
  const anchor = "var tui = async (api) => {"
  const alreadyMigrated = src.includes("__omlLegacyPrefix")
  if (changes["mag.prefixDecl"] > 0 && src.includes(anchor) && !alreadyMigrated) {
    r = replaceAll(src, anchor, anchor + MAG_MIGRATION)
    src = r.src
    changes["mag.migration"] = r.count
  } else {
    changes["mag.migration"] = 0
  }

  // 3) 显示名兜底：title 为空时不再显示裸 agent 名，改「前缀 + 短 id」。
  //    有 title 时原样（OML 的 exp t64 / gen t70←t64 直接生效）。
  if (!src.includes("function omlDisplayTitle")) {
    r = replaceAll(src, `var KV_PREFIX = "${MAG_NEW_PREFIX}";`, `var KV_PREFIX = "${MAG_NEW_PREFIX}";\n${MAG_TITLE_HELPER}`)
    src = r.src
    changes["mag.titleHelper"] = r.count
  } else {
    changes["mag.titleHelper"] = 0
  }
  r = replaceAll(src, "entry.title || entry.agent", "omlDisplayTitle(entry)")
  src = r.src
  changes["mag.titleFallback"] = r.count
  r = replaceAll(src, 'child.title ?? child.agent ?? ""', "omlDisplayTitle(child)")
  src = r.src
  changes["mag.childTitleFallback"] = r.count

  // 4) 执行时间：去掉上游「>=2s 或已结束才显示」的门槛，运行中也实时显示。
  r = replaceAll(src, "elapsed() >= 2e3 || entry.endedAt !== void 0", "true")
  src = r.src
  changes["mag.timeAlways"] = r.count

  // 5) 全局语言：跟随 oml.json 的 language（KV 覆盖优先，其次全局，最后系统 locale）
  if (!src.includes("function omlGlobalLang")) {
    r = replaceAll(src, "var LANGS = { zh: ZH_T, en: EN_T, ja: JA_T, ko: KO_T };", `var LANGS = { zh: ZH_T, en: EN_T, ja: JA_T, ko: KO_T };\n${OML_LANG_HELPER}`)
    src = r.src
    changes["mag.langHelper"] = r.count
  } else {
    changes["mag.langHelper"] = 0
  }
  r = replaceAll(
    src,
    "const initialLang = LANG_META.some((m) => m.code === stored) ? stored : detectLang();",
    "const initialLang = LANG_META.some((m) => m.code === stored) ? stored : (omlGlobalLang() ?? detectLang());",
  )
  src = r.src
  changes["mag.langGlobal"] = r.count

  // 6) 语言命令合并：只保留一个全局 `OML: Language`，同时写两个面板的 KV。
  if (!src.includes('title: "OML: Language"')) {
    r = replaceAll(src, 'title: "SubAgent Magazine: Language",', 'title: "OML: Language",')
    src = r.src
    changes["mag.langCmdTitle"] = r.count
    r = replaceAll(src, 'value: "subagent-lang",', 'value: "oml-language",')
    src = r.src
    changes["mag.langCmdValue"] = r.count
    r = replaceAll(src, 'name: "subagent-lang"', 'name: "oml-lang"')
    src = r.src
    changes["mag.langCmdSlash"] = r.count
    r = replaceAll(src, 'description: "Switch display language (\\u4E2D\\u6587 / English)",', 'description: "Switch display language for OML panels (\\u4E2D\\u6587 / English / \\u65E5\\u672C\\u8A9E / \\uD55C\\uAD6D\\uC5B4)",')
    src = r.src
    changes["mag.langCmdDesc"] = r.count
  } else {
    changes["mag.langCmdTitle"] = 0
    changes["mag.langCmdValue"] = 0
    changes["mag.langCmdSlash"] = 0
    changes["mag.langCmdDesc"] = 0
  }
  if (!src.includes('api.kv.set("oml_cache_panel.lang"')) {
    r = replaceAll(src, "api.kv.set(`${KV_PREFIX}.lang`, l);", "api.kv.set(`${KV_PREFIX}.lang`, l);\n          api.kv.set(\"oml_cache_panel.lang\", l);")
    src = r.src
    changes["mag.langCrossWrite"] = r.count
  } else {
    changes["mag.langCrossWrite"] = 0
  }

  // 7) 状态/组标签进标题前缀（OML 子代理组/嵌套可视）
  if (!src.includes("omlStatusPrefix(entry) +")) {
    r = replaceAll(src, "const text = omlDisplayTitle(entry);", "const text = omlStatusPrefix(entry) + omlTaskTag(entry) + omlDisplayTitle(entry);")
    src = r.src
    changes["mag.statusPrefix"] = r.count
  } else {
    changes["mag.statusPrefix"] = 0
  }

  // 8) 子会话扫描补全真实时间/上下文/成本/模型（child.time.* 才是 SDK 字段）
  const childFixes: Array<[string, string, string]> = [
    ["startedAt: child.timeCreated ?? Date.now(),", "startedAt: child.time?.created ?? child.timeCreated ?? (() => { try { return props.api.session.get(child.id)?.time?.created; } catch { return void 0; } })() ?? Date.now(),", "mag.childStartedAt"],
    ["endedAt: finished ? child.timeIdle : void 0,", "endedAt: finished ? (child.time?.updated ?? child.timeIdle) : void 0,", "mag.childEndedAt"],
    ["tokens: child.tokens,", "tokens: child.tokens ?? props.api.usage.readSessionTokens(child.id),", "mag.childTokens"],
    ["cost: child.cost,", "cost: child.cost ?? props.api.usage.readSessionCost(child.id),", "mag.childCost"],
    ["model: child.model,", "model: child.model ?? props.api.usage.readSessionModel(child.id),", "mag.childModel"],
  ]
  for (const [from, to, key] of childFixes) {
    if (src.includes(to)) { changes[key] = 0; continue }
    r = replaceAll(src, from, to)
    src = r.src
    changes[key] = r.count
  }

  // 8b) 上下文兜底：TUI messages 未加载时，读 session.get(sid).tokens。
  const tokenFixes: Array<[string, string, string]> = [
    ["tokens: child.tokens ?? props.api.usage.readSessionTokens(child.id),", "tokens: child.tokens ?? props.api.usage.readSessionTokens(child.id) ?? omlSessionTokens(props.api.session.get(child.id)),", "mag.childTokenFallback"],
    ["if (scanSubSid) tokens = props.api.usage.readSessionTokens(scanSubSid);", "if (scanSubSid) tokens = props.api.usage.readSessionTokens(scanSubSid) ?? omlSessionTokens(props.api.session.get(scanSubSid));", "mag.scanTokenFallback"],
  ]
  for (const [from, to, key] of tokenFixes) {
    if (src.includes(to)) { changes[key] = 0; continue }
    r = replaceAll(src, from, to)
    src = r.src
    changes[key] = r.count
  }


  // 10) 工具条目时间：用 part.state.time.start/end（真实起止），并补上下文
  const toolFixes: Array<[string, string, string]> = [
    ["startedAt: existing?.startedAt || partial.startedAt || now,", "startedAt: minDefined(existing?.startedAt, partial.startedAt) ?? now,", "mag.upsertStarted"],
    ["endedAt: ended ? existing?.endedAt ?? partial.endedAt ?? now : void 0", "endedAt: ended ? partial.endedAt ?? existing?.endedAt ?? now : void 0", "mag.upsertEnded"],
    ["endedAt: ended ? base.endedAt ?? incoming.endedAt ?? Date.now() : void 0,", "endedAt: ended ? incoming.endedAt ?? base.endedAt ?? Date.now() : void 0,", "mag.mergeEnded"],
  ]
  for (const [from, to, key] of toolFixes) {
    if (src.includes(to)) { changes[key] = 0; continue }
    r = replaceAll(src, from, to)
    src = r.src
    changes[key] = r.count
  }
  const toolUpsertFrom = `      upsertEntry({
        id,
        title,
        agent,
        prompt,
        sessionId: subSid,
        status,
        origin: "tool",
        background: isBackgroundInput(input)
      });`
  const toolUpsertTo = `      upsertEntry({
        id,
        title,
        agent,
        prompt,
        sessionId: subSid,
        status,
        startedAt: st?.time?.start ?? void 0,
        endedAt: status === "running" ? void 0 : st?.time?.end ?? void 0,
        tokens: subSid ? props.api.usage.readSessionTokens(subSid) : void 0,
        cost: subSid ? props.api.usage.readSessionCost(subSid) : void 0,
        origin: "tool",
        background: isBackgroundInput(input)
      });`
  if (!src.includes("startedAt: st?.time?.start")) {
    r = replaceAll(src, toolUpsertFrom, toolUpsertTo)
    src = r.src
    changes["mag.toolPartTime"] = r.count
  } else {
    changes["mag.toolPartTime"] = 0
  }

  // 12) 任务链：task 工具条目从 output 解析 taskId → tasks.json → 真实会话/时间/状态。
  const scanMetaAnchor = `              const rawStatus = String(st?.status ?? "");
              const scanInput = st?.input;
              const scanMeta = partMetadata(part, st);`
  if (!src.includes("const scanLink = omlTaskLink(st);")) {
    r = replaceAll(src, scanMetaAnchor, scanMetaAnchor + "\n              const scanLink = omlTaskLink(st);")
    src = r.src
    changes["mag.scanLink"] = r.count
  } else {
    changes["mag.scanLink"] = 0
  }

  const resolveChildAnchor = `              if (!scanSubSid) {
                try {
                  scanSubSid = props.api.session.resolveChild?.({
                    parentId: sid,
                    callId: String(part.id)
                  });
                } catch {
                }
              }`
  if (!src.includes("scanSubSid = String(scanLink.sessionId)")) {
    r = replaceAll(src, resolveChildAnchor, resolveChildAnchor + "\n              if (!scanSubSid && scanLink?.sessionId) scanSubSid = String(scanLink.sessionId);")
    src = r.src
    changes["mag.scanLinkSid"] = r.count
  } else {
    changes["mag.scanLinkSid"] = 0
  }

  const scanTitleFrom = `              const agent = String(part.subagent_type ?? scanInput?.agent ?? scanInput?.subagent_type ?? tool);
              const prompt = String(scanInput?.prompt ?? part.description ?? "");
              const desc = scanInput?.description !== void 0 ? String(scanInput.description) : "";`
  const scanTitleTo = `              const agent = String(part.subagent_type ?? scanInput?.agent ?? scanInput?.subagent_type ?? tool);
              const prompt = String(scanInput?.task ?? scanInput?.prompt ?? part.description ?? "");
              const desc = scanInput?.title !== void 0 ? String(scanInput.title) : scanInput?.description !== void 0 ? String(scanInput.description) : "";`
  if (!src.includes(scanTitleTo)) {
    r = replaceAll(src, scanTitleFrom, scanTitleTo)
    src = r.src
    changes["mag.scanTitle"] = r.count
  } else {
    changes["mag.scanTitle"] = 0
  }

  const scanTimesFrom = `                startedAt: exists?.startedAt || Date.now(),
                endedAt: exists?.endedAt ?? (status === "done" ? Date.now() : void 0),`
  const scanTimesTo = `                startedAt: (scanSubSid ? (() => { try { return props.api.session.get(scanSubSid)?.time?.created; } catch { return void 0; } })() : void 0) ?? scanLink?.createdAt ?? st?.time?.start ?? exists?.startedAt ?? Date.now(),
                endedAt: status === "done" ? ((scanSubSid ? (() => { try { return props.api.session.get(scanSubSid)?.time?.updated; } catch { return void 0; } })() : void 0) ?? scanLink?.updatedAt ?? st?.time?.end ?? exists?.endedAt ?? Date.now()) : void 0,`
  if (!src.includes("scanLink?.createdAt")) {
    r = replaceAll(src, scanTimesFrom, scanTimesTo)
    src = r.src
    changes["mag.scanTimes"] = r.count
  } else {
    changes["mag.scanTimes"] = 0
  }

  // 13) 事件路径同样接任务链：taskId → 子会话；标题优先 input.title/description。
  const eventInputFrom = `      const input = st?.input;
      let status = "running";`
  const eventInputTo = `      const input = st?.input;
      const link = omlTaskLink(st);
      let status = "running";`
  if (!src.includes("const link = omlTaskLink(st);")) {
    r = replaceAll(src, eventInputFrom, eventInputTo)
    src = r.src
    changes["mag.eventLink"] = r.count
  } else {
    changes["mag.eventLink"] = 0
  }

  const eventStatusFrom = `        const hasChild = stMetaCheck?.session_id !== void 0 || stMetaCheck?.sessionId !== void 0;
        if (hasChild) status = "running";`
  const eventStatusTo = `        const hasChild = stMetaCheck?.session_id !== void 0 || stMetaCheck?.sessionId !== void 0;
        if (hasChild || link?.status === "running") status = "running";`
  if (!src.includes("link?.status === \"running\"")) {
    r = replaceAll(src, eventStatusFrom, eventStatusTo)
    src = r.src
    changes["mag.eventLinkStatus"] = r.count
  } else {
    changes["mag.eventLinkStatus"] = 0
  }

  const eventTitleFrom = `      const prompt = String(input?.prompt ?? part.description ?? "");
      const desc = input?.description !== void 0 ? String(input.description) : "";`
  const eventTitleTo = `      const prompt = String(input?.task ?? input?.prompt ?? part.description ?? "");
      const desc = input?.title !== void 0 ? String(input.title) : input?.description !== void 0 ? String(input.description) : "";`
  if (!src.includes(eventTitleTo)) {
    r = replaceAll(src, eventTitleFrom, eventTitleTo)
    src = r.src
    changes["mag.eventTitle"] = r.count
  } else {
    changes["mag.eventTitle"] = 0
  }

  const eventSidFrom = `      const subSid = stMeta?.session_id !== void 0 ? String(stMeta.session_id) : stMeta?.sessionId !== void 0 ? String(stMeta.sessionId) : void 0;`
  const eventSidTo = `      const subSid = stMeta?.session_id !== void 0 ? String(stMeta.session_id) : stMeta?.sessionId !== void 0 ? String(stMeta.sessionId) : void 0;
      const linkedSid = subSid ?? (link?.sessionId !== void 0 ? String(link.sessionId) : void 0);`
  if (!src.includes("const linkedSid =")) {
    r = replaceAll(src, eventSidFrom, eventSidTo)
    src = r.src
    changes["mag.eventLinkedSid"] = r.count
  } else {
    changes["mag.eventLinkedSid"] = 0
  }

  const eventUpsertFrom = `        sessionId: subSid,
        status,
        startedAt: st?.time?.start ?? void 0,
        endedAt: status === "running" ? void 0 : st?.time?.end ?? void 0,
        tokens: subSid ? props.api.usage.readSessionTokens(subSid) : void 0,
        cost: subSid ? props.api.usage.readSessionCost(subSid) : void 0,`
  const eventUpsertTo = `        sessionId: linkedSid,
        status,
        startedAt: (linkedSid ? (() => { try { return props.api.session.get(linkedSid)?.time?.created; } catch { return void 0; } })() : void 0) ?? link?.createdAt ?? st?.time?.start ?? void 0,
        endedAt: status === "running" ? void 0 : ((linkedSid ? (() => { try { return props.api.session.get(linkedSid)?.time?.updated; } catch { return void 0; } })() : void 0) ?? link?.updatedAt ?? st?.time?.end ?? void 0),
        tokens: linkedSid ? props.api.usage.readSessionTokens(linkedSid) : void 0,
        cost: linkedSid ? props.api.usage.readSessionCost(linkedSid) : void 0,`
  if (!src.includes("sessionId: linkedSid,")) {
    r = replaceAll(src, eventUpsertFrom, eventUpsertTo)
    src = r.src
    changes["mag.eventUpsert"] = r.count
  } else {
    changes["mag.eventUpsert"] = 0
  }

  const eventTokenFrom = "tokens: linkedSid ? props.api.usage.readSessionTokens(linkedSid) : void 0,"
  const eventTokenTo = "tokens: linkedSid ? (props.api.usage.readSessionTokens(linkedSid) ?? omlSessionTokens(props.api.session.get(linkedSid))) : void 0,"
  if (!src.includes(eventTokenTo)) {
    r = replaceAll(src, eventTokenFrom, eventTokenTo)
    src = r.src
    changes["mag.eventTokenFallback"] = r.count
  } else {
    changes["mag.eventTokenFallback"] = 0
  }

  // 14) 一次性修复：只扫最近 80 条消息，并在挂载后补跑一次（治历史 0.00s 条目）。
  const scanSigFrom = `  const runSessionScan = (sid, replace) => {`
  const scanSigTo = `  const runSessionScan = (sid, replace, limit) => {`
  if (!src.includes(scanSigTo)) {
    r = replaceAll(src, scanSigFrom, scanSigTo)
    src = r.src
    changes["mag.scanLimit"] = r.count
  } else {
    changes["mag.scanLimit"] = 0
  }

  const scanLoopFrom = `        for (const msg of msgs) {`
  const scanLoopTo = `        for (let __omlMi = limit ? Math.max(0, msgs.length - limit) : 0; __omlMi < msgs.length; __omlMi++) {
          const msg = msgs[__omlMi];`
  if (!src.includes("__omlMi")) {
    r = replaceAll(src, scanLoopFrom, scanLoopTo)
    src = r.src
    changes["mag.scanWindow"] = r.count
  } else {
    changes["mag.scanWindow"] = 0
  }

  const mountFrom = `  onMount(() => {`
  const mountTo = `  onMount(() => {
    setTimeout(() => { try { runSessionScan(props.sessionId, false, 80); } catch {} }, 1500);`
  if (!src.includes("runSessionScan(props.sessionId, false, 80)")) {
    r = replaceAll(src, mountFrom, mountTo)
    src = r.src
    changes["mag.repairOnMount"] = r.count
  } else {
    changes["mag.repairOnMount"] = 0
  }

  // 11) fork 版本标记（toast），仅替换展示字符串，不动 id
  r = replaceAll(src, "opencode-subagent-magazine v${PLUGIN_VERSION}", "OML fork · subagent-magazine v${PLUGIN_VERSION}")
  src = r.src
  changes["mag.versionToast"] = r.count

  return { src, changes }
}

/**
 * Visual-cache 补丁：KV 前缀隔离（3 处 KV_PREFIX + 1 处 .session 字面量）。
 * 幂等：已是新前缀时各计数为 0。
 */
export function patchVisualCache(input: string): PatchResult {
  let src = input
  const changes: Record<string, number> = {}

  let r = replaceAll(src, `const KV_PREFIX = "${VC_LEGACY_PREFIX}";`, `const KV_PREFIX = "${VC_NEW_PREFIX}";`)
  src = r.src
  changes["vc.prefixDecl"] = r.count

  r = replaceAll(src, `api.kv.set("${VC_LEGACY_PREFIX}.session", "")`, `api.kv.set("${VC_NEW_PREFIX}.session", "")`)
  src = r.src
  changes["vc.sessionKey"] = r.count

  // 全局语言：跟随 oml.json 的 language（KV 覆盖优先，其次全局，最后系统 locale）
  if (!src.includes("function omlGlobalLang")) {
    r = replaceAll(src, "var LANGS = { zh: ZH_T, en: EN_T, ja: JA_T, ko: KO_T };", `var LANGS = { zh: ZH_T, en: EN_T, ja: JA_T, ko: KO_T };\n${OML_LANG_HELPER}`)
    src = r.src
    changes["vc.langHelper"] = r.count
  } else {
    changes["vc.langHelper"] = 0
  }
  r = replaceAll(
    src,
    "var INIT_LANG = DEBUG_LANG !== void 0 && LANG_META.some((m) => m.code === DEBUG_LANG) ? DEBUG_LANG : detectLang();",
    "var INIT_LANG = DEBUG_LANG !== void 0 && LANG_META.some((m) => m.code === DEBUG_LANG) ? DEBUG_LANG : (omlGlobalLang() ?? detectLang());",
  )
  src = r.src
  changes["vc.langGlobal"] = r.count

  // 语言命令合并：magazine 的全局 `OML: Language` 是唯一入口，VC 不再重复注册。
  if (!src.includes('c.value !== "cache.lang"')) {
    r = replaceAll(src, "api.command?.register(() => [{", "api.command?.register(() => ([{")
    src = r.src
    changes["vc.langCmdOpen"] = r.count
    r = replaceAll(src, "  }]);\n};\nvar mod = {", '  }]).filter((c) => c.value !== "cache.lang"));\n};\nvar mod = {')
    src = r.src
    changes["vc.langCmdFilter"] = r.count
  } else {
    changes["vc.langCmdOpen"] = 0
    changes["vc.langCmdFilter"] = 0
  }

  // 实时跟随：轮询共享 KV（magazine 的全局命令写入 `oml_cache_panel.lang`）。
  if (!src.includes("__omlLangTimer")) {
    const watch = `  try {
    const __omlLangTimer = setInterval(() => {
      try {
        const __omlSaved = api.kv.get(\`\${KV_PREFIX}.lang\`);
        if (typeof __omlSaved === "string" && __omlSaved !== langCode() && LANG_META.some((m) => m.code === __omlSaved)) setLangCode(__omlSaved);
      } catch {}
    }, 1000);
    onCleanup2(() => clearInterval(__omlLangTimer));
  } catch {}
`
    r = replaceAll(src, "  const [langCode, setLangCode] = createSignal2(INIT_LANG);\n", "  const [langCode, setLangCode] = createSignal2(INIT_LANG);\n" + watch)
    src = r.src
    changes["vc.langWatch"] = r.count
  } else {
    changes["vc.langWatch"] = 0
  }

  return { src, changes }
}

/** 校验补丁是否达到预期（用于 sync 在写盘前 self-check，失败即拒写）。 */
export function verifyPatch(kind: "magazine" | "visual-cache", output: string): { ok: boolean; problems: string[] } {
  const problems: string[] = []
  if (kind === "magazine") {
    if (output.includes(`var KV_PREFIX = "${MAG_LEGACY_PREFIX}";`)) problems.push("magazine 仍是旧前缀")
    if (!output.includes(`var KV_PREFIX = "${MAG_NEW_PREFIX}";`)) problems.push("magazine 缺新前缀")
    if (!output.includes("__omlLegacyPrefix")) problems.push("magazine 缺设置迁移块")
    if (!output.includes(".session_data")) problems.push("magazine session_data 读写路径丢失（防幽灵闸失效）")
    if (!output.includes('id: "opencode-subagent-magazine"')) problems.push("magazine slot id 被改（会破坏 loader）")
    if (!output.includes("clearedIds")) problems.push("magazine clearedIds 防幽灵逻辑丢失")
    if (!output.includes("function omlDisplayTitle")) problems.push("magazine 缺标题兜底 helper")
    if (output.includes("entry.title || entry.agent")) problems.push("magazine 仍有裸 agent 名兜底")
    if (output.includes("elapsed() >= 2e3 || entry.endedAt !== void 0")) problems.push("magazine 仍有假时长条件")
    if (!output.includes("function omlGlobalLang")) problems.push("magazine 缺全局语言 helper")
    if (!output.includes('title: "OML: Language"')) problems.push("magazine 缺全局语言命令")
    if (!output.includes('api.kv.set("oml_cache_panel.lang"')) problems.push("magazine 语言命令未同步 visual-cache")
    if (!output.includes("omlStatusPrefix")) problems.push("magazine 缺状态前缀")
    if (!output.includes("omlTaskTag")) problems.push("magazine 缺组/嵌套标签")
    if (!output.includes("function omlTaskLink")) problems.push("magazine 缺任务链 helper")
    if (!output.includes("const scanLink = omlTaskLink(st)")) problems.push("magazine 扫描未接任务链")
    if (!output.includes("scanLink?.createdAt")) problems.push("magazine 扫描未用真实任务时间")
    if (!output.includes("const linkedSid =")) problems.push("magazine 事件路径未接任务链")
    if (!output.includes("runSessionScan(props.sessionId, false, 80)")) problems.push("magazine 缺历史条目修复")
    if (!output.includes("omlSessionTokens")) problems.push("magazine 缺上下文兜底")
    if (!output.includes("child.time?.created")) problems.push("magazine 子会话未补真实开始时间")
    if (!output.includes("props.api.usage.readSessionTokens(child.id)")) problems.push("magazine 子会话未补上下文")
    if (!output.includes("link?.createdAt")) problems.push("magazine 工具条目未接真实任务时间")
  } else {
    if (output.includes(`"${VC_LEGACY_PREFIX}.session"`)) problems.push("visual-cache 仍有旧 session key")
    if (output.includes(`const KV_PREFIX = "${VC_LEGACY_PREFIX}";`)) problems.push("visual-cache 仍有旧前缀")
    if (!output.includes('id: "opencode-visual-cache"')) problems.push("visual-cache slot id 被改")
    if (!output.includes("function omlGlobalLang")) problems.push("visual-cache 缺全局语言 helper")
    if (!output.includes('c.value !== "cache.lang"')) problems.push("visual-cache 仍注册重复语言命令")
    if (!output.includes("__omlLangTimer")) problems.push("visual-cache 缺语言实时跟随")
  }
  return { ok: problems.length === 0, problems }
}

export const PATCH_META = {
  magazine: { legacyPrefix: MAG_LEGACY_PREFIX, newPrefix: MAG_NEW_PREFIX, upstreamVersion: "1.7.4", npm: "opencode-subagent-magazine" },
  "visual-cache": { legacyPrefix: VC_LEGACY_PREFIX, newPrefix: VC_NEW_PREFIX, upstreamVersion: "1.7.5", npm: "opencode-visual-cache" },
} as const
