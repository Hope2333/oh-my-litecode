import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  patchMagazine,
  patchVisualCache,
  verifyPatch,
  PATCH_META,
} from "./patch.ts"

const MAG_SRC = readFileSync(join(import.meta.dir, "subagent-magazine/bundle/tui.js"), "utf8")
const VC_SRC = readFileSync(join(import.meta.dir, "visual-cache/bundle/tui.js"), "utf8")

describe("magazine 补丁", () => {
  test("前缀隔离 + 设置迁移 + 版本标记均落地", () => {
    const { src, changes } = patchMagazine(MAG_SRC)
    expect(changes["mag.prefixDecl"]).toBe(1)
    expect(changes["mag.migration"]).toBe(1)
    expect(changes["mag.versionToast"]).toBe(1)
    expect(changes["mag.titleHelper"]).toBe(1)
    expect(changes["mag.titleFallback"]).toBe(9)
    expect(changes["mag.childTitleFallback"]).toBe(1)
    expect(changes["mag.timeAlways"]).toBe(2)
    expect(changes["mag.statusPrefix"]).toBe(1)
    expect(changes["mag.childStartedAt"]).toBe(1)
    expect(changes["mag.childEndedAt"]).toBe(1)
    expect(changes["mag.childTokens"]).toBe(1)
    expect(changes["mag.childCost"]).toBe(1)
    expect(changes["mag.childModel"]).toBe(1)
    expect(changes["mag.upsertStarted"]).toBe(1)
    expect(changes["mag.upsertEnded"]).toBe(1)
    expect(changes["mag.mergeEnded"]).toBe(1)
    expect(changes["mag.toolPartTime"]).toBe(1)
    expect(changes["mag.langHelper"]).toBe(1)
    expect(changes["mag.langGlobal"]).toBe(1)
    expect(changes["mag.langCmdTitle"]).toBe(1)
    expect(changes["mag.langCmdValue"]).toBe(1)
    expect(changes["mag.langCmdSlash"]).toBe(1)
    expect(changes["mag.langCmdDesc"]).toBe(1)
    expect(changes["mag.langCrossWrite"]).toBe(1)
    expect(changes["mag.scanLink"]).toBe(1)
    expect(changes["mag.scanLinkSid"]).toBe(1)
    expect(changes["mag.scanTitle"]).toBe(1)
    expect(changes["mag.scanTimes"]).toBe(1)
    expect(changes["mag.eventLink"]).toBe(1)
    expect(changes["mag.eventLinkStatus"]).toBe(1)
    expect(changes["mag.eventTitle"]).toBe(1)
    expect(changes["mag.eventLinkedSid"]).toBe(1)
    expect(changes["mag.eventUpsert"]).toBe(1)
    expect(changes["mag.scanLimit"]).toBe(1)
    expect(changes["mag.scanWindow"]).toBe(1)
    expect(changes["mag.repairOnMount"]).toBe(1)
    expect(changes["mag.childTokenFallback"]).toBe(1)
    expect(changes["mag.scanTokenFallback"]).toBe(1)
    expect(changes["mag.eventTokenFallback"]).toBe(1)
    expect(src).toContain('var KV_PREFIX = "oml_subagent_magazine";')
    expect(src).toContain("__omlLegacyPrefix")
    expect(src).toContain("OML fork · subagent-magazine")
  })

  test("标题兜底：裸 agent 名换成 前缀+短 id，且不残留旧兜底", () => {
    const { src } = patchMagazine(MAG_SRC)
    expect(src).toContain("function omlDisplayTitle")
    expect(src).not.toContain("entry.title || entry.agent")
    expect(src).not.toContain('child.title ?? child.agent ?? ""')
    expect(src).toContain("omlDisplayTitle(entry)")
    expect(src).toContain("omlDisplayTitle(child)")
  })

  test("假时长：扫描补出的完成条目不再显示 0.0Xs", () => {
    const { src } = patchMagazine(MAG_SRC)
    expect(src).not.toContain("elapsed() >= 2e3 || entry.endedAt !== void 0")
  })

  test("绝不迁 session_data：迁移块里无 session_data 字样", () => {
    const { src } = patchMagazine(MAG_SRC)
    // 迁移块设置清单不含 session_data
    expect(src).toContain('["lang", "max_entries", "order", "scroll_mode", "open", "ttl_days"]')
    const block = src.slice(src.indexOf("__omlSettings"), src.indexOf("__omlSettings") + 400)
    expect(block).not.toContain("session_data")
  })

  test("slot id / clearedIds / session_data 读写均保留", () => {
    const { src } = patchMagazine(MAG_SRC)
    expect(src).toContain('id: "opencode-subagent-magazine"')
    expect(src).toContain("clearedIds")
    expect(src).toContain(".session_data")
    expect(verifyPatch("magazine", src).ok).toBe(true)
  })

  test("幂等：二次补丁不再注入迁移块", () => {
    const once = patchMagazine(MAG_SRC).src
    const twice = patchMagazine(once)
    expect(twice.changes["mag.prefixDecl"]).toBe(0)
    expect(twice.changes["mag.migration"]).toBe(0)
    expect(twice.changes["mag.titleHelper"]).toBe(0)
    expect(twice.changes["mag.titleFallback"]).toBe(0)
    expect(twice.changes["mag.childTitleFallback"]).toBe(0)
    expect(twice.changes["mag.timeAlways"]).toBe(0)
    expect(twice.changes["mag.statusPrefix"]).toBe(0)
    expect(twice.changes["mag.childStartedAt"]).toBe(0)
    expect(twice.changes["mag.toolPartTime"]).toBe(0)
    expect(twice.changes["mag.upsertStarted"]).toBe(0)
    expect(twice.changes["mag.langHelper"]).toBe(0)
    expect(twice.changes["mag.langGlobal"]).toBe(0)
    expect(twice.changes["mag.langCmdTitle"]).toBe(0)
    expect(twice.changes["mag.langCrossWrite"]).toBe(0)
    expect(twice.src).toBe(once)
  })

  test("补丁后整段 bundle 语法仍合法（注入块无语法错误）", () => {
    for (const src of [patchMagazine(MAG_SRC).src, patchVisualCache(VC_SRC).src]) {
      // transformSync 语法错会抛；返回 string（部分版本）或 {code}（另一版本）都接受
      const out = new Bun.Transpiler({ loader: "js" }).transformSync(src) as unknown
      const code = typeof out === "string" ? out : (out as { code: string }).code
      expect(code.length).toBeGreaterThan(0)
    }
  })
})

describe("子代理条目信息完整", () => {
  test("运行时长/状态/上下文/组标签都进渲染", () => {
    const { src } = patchMagazine(MAG_SRC)
    expect(src).toContain("omlStatusPrefix(entry) + omlTaskTag(entry) + omlDisplayTitle(entry)")
    expect(src).toContain("props.showEntryTime() && (true)")
    expect(src).toContain("props.api.usage.readSessionTokens(child.id)")
    expect(src).toContain("child.time?.created")
    expect(src).toContain("link?.createdAt")
    expect(src).toContain("props.api.usage.readSessionTokens(linkedSid)")
    expect(src).toContain("kind === \"team\"")
  })

  test("task 条目接任务链：taskId→tasks.json→真实会话/时间/标题", () => {
    const { src } = patchMagazine(MAG_SRC)
    expect(src).toContain("function omlTaskLink")
    expect(src).toContain("const scanLink = omlTaskLink(st)")
    expect(src).toContain("if (!scanSubSid && scanLink?.sessionId)")
    expect(src).toContain("const linkedSid = subSid ??")
    expect(src).toContain("sessionId: linkedSid,")
    expect(src).toContain("String(scanInput?.task ?? scanInput?.prompt")
    expect(src).toContain("String(input?.task ?? input?.prompt")
    expect(src).toContain("runSessionScan(props.sessionId, false, 80)")
    expect(src).toContain("omlSessionTokens(props.api.session.get(scanSubSid))")
    expect(src).toContain("for (let __omlMi =")
    // 幂等：二次补丁所有新规则计数归零
    const twice = patchMagazine(src)
    for (const k of [
      "mag.scanLink", "mag.scanLinkSid", "mag.scanTitle", "mag.scanTimes",
      "mag.eventLink", "mag.eventLinkStatus", "mag.eventTitle", "mag.eventLinkedSid",
      "mag.eventUpsert", "mag.scanLimit", "mag.scanWindow", "mag.repairOnMount",
      "mag.childTokenFallback", "mag.scanTokenFallback", "mag.eventTokenFallback",
    ]) expect(twice.changes[k]).toBe(0)
  })
})

describe("语言命令合并", () => {
  test("magazine 是唯一入口，并同时写两个面板的 KV", () => {
    const { src } = patchMagazine(MAG_SRC)
    expect(src).toContain('title: "OML: Language"')
    expect(src).toContain('api.kv.set("oml_cache_panel.lang", l)')
    expect(src).not.toContain('title: "SubAgent Magazine: Language"')
    expect(src).not.toContain('value: "subagent-lang"')
  })
  test("visual-cache 不再注册重复命令，并轮询共享 KV", () => {
    const { src } = patchVisualCache(VC_SRC)
    expect(src).toContain('.filter((c) => c.value !== "cache.lang")')
    expect(src).toContain("__omlLangTimer")
    expect(src).toContain("setLangCode(__omlSaved)")
  })
})

describe("visual-cache 补丁", () => {
  test("3 处前缀 + 1 处 session key 全替换", () => {
    const { src, changes } = patchVisualCache(VC_SRC)
    expect(changes["vc.prefixDecl"]).toBe(3)
    expect(changes["vc.sessionKey"]).toBe(1)
    expect(changes["vc.langHelper"]).toBe(1)
    expect(changes["vc.langGlobal"]).toBe(1)
    expect(changes["vc.langCmdOpen"]).toBe(1)
    expect(changes["vc.langCmdFilter"]).toBe(1)
    expect(changes["vc.langWatch"]).toBe(1)
    expect(src).not.toContain('const KV_PREFIX = "cache_panel";')
    expect(src).not.toContain('"cache_panel.session"')
    expect(src).toContain('const KV_PREFIX = "oml_cache_panel";')
  })

  test("slot id 保留 + verify 通过 + 幂等", () => {
    const once = patchVisualCache(VC_SRC).src
    expect(once).toContain('id: "opencode-visual-cache"')
    expect(verifyPatch("visual-cache", once).ok).toBe(true)
    const twice = patchVisualCache(once)
    expect(twice.changes["vc.prefixDecl"]).toBe(0)
    expect(twice.changes["vc.langHelper"]).toBe(0)
    expect(twice.changes["vc.langGlobal"]).toBe(0)
    expect(twice.changes["vc.langCmdOpen"]).toBe(0)
    expect(twice.changes["vc.langCmdFilter"]).toBe(0)
    expect(twice.changes["vc.langWatch"]).toBe(0)
    expect(twice.src).toBe(once)
  })
})

describe("元信息", () => {
  test("版本与包名对齐运行版本", () => {
    expect(PATCH_META.magazine.upstreamVersion).toBe("1.7.4")
    expect(PATCH_META["visual-cache"].upstreamVersion).toBe("1.7.5")
  })
})
