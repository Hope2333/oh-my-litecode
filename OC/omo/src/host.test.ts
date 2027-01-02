/**
 * 宿主测试：用假 TaskClient + 临时技能根 + 临时状态目录。
 * 不启动 OpenCode 进程，但走的是与线上同一条 createHostCore 路径。
 */
import { describe, test, expect, beforeEach, afterAll } from "bun:test"
import type { ToolContext } from "@opencode-ai/plugin"
import { mkdtemp, mkdir, writeFile, rm, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createHostCore, OMO_MARKER } from "./host.ts"
import { resolveConfig } from "@oml/core"
import type { TaskClient } from "./client.ts"

type FakeClient = TaskClient & {
  created: string[]
  createdMeta: Array<{ parentID?: string; title: string }>
  renamed: Array<{ sessionId: string; title: string }>
  aborted: string[]
  prompts: Array<{ sessionId: string; agent?: string; model?: { providerID: string; modelID: string }; text: string }>
  notified: Array<{ sessionId: string; text: string; noReply?: boolean }>
}

function fakeClient(opts: { hang?: boolean; delayMs?: (input: { text: string }) => number; abortable?: (input: { text: string }) => boolean; replyText?: (input: { text: string; sessionId: string }) => string } = {}): FakeClient {
  const created: string[] = []
  const createdMeta: Array<{ parentID?: string; title: string }> = []
  const renamed: Array<{ sessionId: string; title: string }> = []
  const aborted: string[] = []
  const prompts: Array<{ sessionId: string; agent?: string; model?: { providerID: string; modelID: string }; text: string }> = []
  const notified: Array<{ sessionId: string; text: string; noReply?: boolean }> = []
  const waiters = new Map<string, () => void>()
  return {
    created,
    createdMeta,
    renamed,
    aborted,
    prompts,
    notified,
    async notifyParentSession({ sessionId, text, noReply }) {
      notified.push({ sessionId, text, ...(noReply === undefined ? {} : { noReply }) })
    },
    async createSession({ title, parentID }) {
      const id = `ses_${created.length + 1}_${title.length}`
      created.push(id)
      createdMeta.push({ title, ...(parentID === undefined ? {} : { parentID }) })
      return { id }
    },
    async renameSession({ sessionId, title }) {
      renamed.push({ sessionId, title })
    },
    async promptSession(input) {
      prompts.push({
        sessionId: input.sessionId,
        text: input.text,
        ...(input.agent === undefined ? {} : { agent: input.agent }),
        ...(input.model === undefined ? {} : { model: input.model }),
      })
      if (opts.abortable?.({ text: input.text }) === true) {
        // 可被 abortSession 唤醒的“长任务”：用于验证取消/超时确实结束了进程等待。
        await new Promise<void>((resolve) => waiters.set(input.sessionId, resolve))
      } else {
        if (opts.delayMs !== undefined) await Bun.sleep(opts.delayMs({ text: input.text }))
        if (opts.hang === true) return new Promise<never>(() => {})
      }
      return { text: opts.replyText?.({ text: input.text, sessionId: input.sessionId }) ?? "子会话完成" }
    },
    async abortSession({ sessionId }) {
      aborted.push(sessionId)
      waiters.get(sessionId)?.()
      waiters.delete(sessionId)
    },
    async lastAssistantText() {
      return ""
    },
    async listSessions() {
      return []
    },
    async deleteSession() {},
  }
}

function toolCtx(sessionID = "ses_main"): ToolContext {
  return {
    sessionID,
    messageID: "msg_1",
    agent: "sisyphus",
    directory: "/tmp/oml-test",
    worktree: "/tmp/oml-test",
    abort: new AbortController().signal,
    metadata: () => {},
    ask: async () => {},
  }
}

const dirs: string[] = []
let dir = ""
let skillsRoot = ""
let stateDir = ""

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "omo-host-"))
  dirs.push(dir)
  skillsRoot = join(dir, "skills")
  stateDir = join(dir, "state")
  const one = join(skillsRoot, "frontend")
  await mkdir(one, { recursive: true })
  await writeFile(
    join(one, "SKILL.md"),
    "---\nname: frontend\ndescription: Build a landing page with layout and animation.\n---\n\n# frontend\n正文",
    "utf8",
  )
})

afterAll(async () => {
  // 落盘是 fire-and-forget；等所有后台写落地后再统一清理，避免与写操作竞态。
  await Bun.sleep(300)
  for (const d of dirs) await rm(d, { recursive: true, force: true })
})

describe("createHostCore", () => {
  test("system.transform 注入一段带标记的提示，且重复调用不重复注入", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir },
    )
    const output = { system: ["base prompt"] }
    await hooks["experimental.chat.system.transform"]!({ model: {} as never }, output)

    expect(output.system.length).toBe(2)
    expect(output.system[1]).toContain(OMO_MARKER)
    expect(output.system[1]).toContain("## 工作纪律")

    await hooks["experimental.chat.system.transform"]!({ model: {} as never }, output)
    expect(output.system.length).toBe(2)
  })

  test("聊天文本进入技能选取：命中任务后索引含 frontend", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir },
    )
    await hooks["chat.message"]!(
      { sessionID: "ses_main" },
      { message: {} as never, parts: [{ type: "text", text: "build a landing page" } as never] },
    )
    const output = { system: [] as string[] }
    await hooks["experimental.chat.system.transform"]!({ sessionID: "ses_main", model: {} as never }, output)
    expect(output.system[0]).toContain("frontend")
  })

  test("EigenFlux 主动提示：命中只读场景才注入，写操作带授权红线，可配置关闭", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir },
    )
    const run = async (text: string, config?: Record<string, unknown>): Promise<string> => {
      const h = config
        ? (await createHostCore({ directory: dir, client: fakeClient() }, { skillRoots: [skillsRoot], stateDir, config }))
        : hooks
      await h["chat.message"]!(
        { sessionID: "ses_ef" },
        { message: {} as never, parts: [{ type: "text", text } as never] },
      )
      const out = { system: [] as string[] }
      await h["experimental.chat.system.transform"]!({ sessionID: "ses_ef", model: {} as never }, out)
      return out.system[0] ?? ""
    }
    const readonly = await run("查一下最新的行业动态")
    expect(readonly).toContain("EigenFlux")
    expect(readonly).toContain("只读")
    const write = await run("把里程碑广播出去")
    expect(write).toContain("授权")
    const off = await run("查最新的行业动态", { eigenflux: { proactive: false } })
    expect(off).not.toContain("EigenFlux")
  })

  test("视觉路由：会话含图 + 当前模型不可见 → 注入一行提示；可视觉模型 → 不注入", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir },
    )
    // 1) 会话里出现一张图
    await hooks["chat.message"]!(
      { sessionID: "ses_img" },
      {
        message: {} as never,
        parts: [
          { type: "text", text: "看这张图" } as never,
          { type: "file", mime: "image/png", url: "data:image/png;base64,AAAA" } as never,
        ],
      },
    )
    // 2) 当前模型声明 image 不可见 → 有提示
    const out1 = { system: [] as string[] }
    await hooks["experimental.chat.system.transform"]!(
      { sessionID: "ses_img", model: { id: "deepseek-flash", capabilities: { input: { image: false, pdf: false } } } as never },
      out1,
    )
    expect(out1.system[0]).toContain("## 视觉")
    expect(out1.system[0]).toContain("multimodal-looker")
    // 3) 同一会话换视觉模型 → 不再提示（静态清单兜底）
    const out2 = { system: [] as string[] }
    await hooks["experimental.chat.system.transform"]!(
      { sessionID: "ses_img", model: { id: "agnes-3.0-flash", capabilities: { input: { image: false, pdf: false } } } as never },
      out2,
    )
    expect(out2.system[0]).not.toContain("## 视觉")
    // 4) capabilities 声明 image 可见（即便不在静态清单）→ 不提示
    const out3 = { system: [] as string[] }
    await hooks["experimental.chat.system.transform"]!(
      { sessionID: "ses_img", model: { id: "some-future-vlm", capabilities: { input: { image: true, pdf: true } } } as never },
      out3,
    )
    expect(out3.system[0]).not.toContain("## 视觉")
    // 5) 无图会话不受影响
    const out4 = { system: [] as string[] }
    await hooks["experimental.chat.system.transform"]!(
      { sessionID: "ses_plain", model: { id: "deepseek-flash", capabilities: { input: { image: false, pdf: false } } } as never },
      out4,
    )
    expect(out4.system[0]).not.toContain("## 视觉")
  })

  test("计划草稿阶段：plan/prometheus 未出草稿时提示，plan_exit 被拒；出草稿后放行", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir },
    )
    await hooks["chat.message"]!(
      { sessionID: "ses_plan", agent: "plan" },
      { message: {} as never, parts: [{ type: "text", text: "写个迁移计划" } as never] },
    )
    const out1 = { system: [] as string[] }
    await hooks["experimental.chat.system.transform"]!({ sessionID: "ses_plan", model: {} as never }, out1)
    expect(out1.system[0]).toContain("计划草稿阶段（强制）")
    expect(out1.system[0]).toContain("## 草稿（Draft）")

    const before = hooks["tool.execute.before"]
    expect(before).toBeTypeOf("function")
    await expect(
      before!({ tool: "plan_exit", sessionID: "ses_plan", callID: "c1" }, { args: {} } as never),
    ).rejects.toThrow("计划草稿阶段未完成")
    await expect(
      before!({ tool: "read", sessionID: "ses_plan", callID: "c2" }, { args: {} } as never),
    ).resolves.toBeUndefined()

    await hooks.event!({
      event: {
        type: "message.part.updated",
        properties: {
          part: { type: "text", sessionID: "ses_plan", messageID: "m1", text: "## 草稿（Draft）\n目标：迁移" },
        },
      },
    } as never)
    await expect(
      before!({ tool: "plan_exit", sessionID: "ses_plan", callID: "c3" }, { args: {} } as never),
    ).resolves.toBeUndefined()

    const out2 = { system: [] as string[] }
    await hooks["experimental.chat.system.transform"]!({ sessionID: "ses_plan", model: {} as never }, out2)
    expect(out2.system[0]).not.toContain("计划草稿阶段（强制）")

    // Prometheus 也强制草稿阶段
    await hooks["chat.message"]!(
      { sessionID: "ses_prom", agent: "prometheus" },
      { message: {} as never, parts: [{ type: "text", text: "给个计划" } as never] },
    )
    const out3 = { system: [] as string[] }
    await hooks["experimental.chat.system.transform"]!({ sessionID: "ses_prom", model: {} as never }, out3)
    expect(out3.system[0]).toContain("计划草稿阶段（强制）")

    // 普通 agent 不受影响
    await hooks["chat.message"]!(
      { sessionID: "ses_build", agent: "build" },
      { message: {} as never, parts: [{ type: "text", text: "改代码" } as never] },
    )
    const out4 = { system: [] as string[] }
    await hooks["experimental.chat.system.transform"]!({ sessionID: "ses_build", model: {} as never }, out4)
    expect(out4.system[0]).not.toContain("计划草稿阶段")
  })

  test("注册 5 个网关 + 1 个兼容位，旧 OMO 的工具名一个都没有", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir, config: {} },
    )
    const names = Object.keys(hooks.tool ?? {}).sort()
    expect(names).toEqual(["omo_admin", "omo_channel", "omo_knowledge", "omo_mcp", "omo_task", "skill"])
  })

  test("omo_admin action=status 报告上限 8192 且 totalTokens 为正", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir },
    )
    const out = await hooks.tool!["omo_admin"]!.execute({ action: "status" }, toolCtx())
    const text = typeof out === "string" ? out : out.output
    // status 现在是人读+JSON 混合：预算行在前，上下文段是 JSON 片段
    expect(text).toContain("8192 tok")
    expect(text).toMatch(/## 注入预算\n- \d+\/8192 tok（pass|truncated|fail）/)
  })

  test("omo_admin compress 新 op：fold/unfold 无损往返、redact/restore、budget、tool-fold/expand 端到端", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir },
    )
    const admin = hooks.tool!["omo_admin"]!
    const txt = (r: unknown): string => typeof r === "string" ? r : (r as { output: string }).output
    const call = async (op: string, extra: Record<string, unknown> = {}) =>
      txt(await admin.execute({ action: "compress", op, ...extra }, toolCtx()))

    // fold → unfold 无损往返（高重复记录）
    const records = Array.from({ length: 20 }, () => ({ city: "上海", role: "engineer", active: true }))
    const folded = await call("fold", { text: JSON.stringify(records) })
    const parsed = JSON.parse(folded) as { folded: unknown; savings: { savedPct: number } }
    expect(parsed.savings.savedPct).toBeGreaterThan(50)
    const restored = await call("unfold", { text: JSON.stringify(parsed.folded) })
    expect(JSON.parse(restored)).toEqual(records.map((r) => ({
      city: r.city, role: r.role, active: String(r.active),
    })))

    // redact → restore 本地打码往返
    const redacted = JSON.parse(await call("redact", { text: "key=sk-abcdefghijklmnopqrstuv" })) as {
      masked: string; vault: Record<string, string>
    }
    expect(redacted.masked).toContain("SECRET_")
    expect(await call("restore", { text: redacted.masked, sources: redacted.vault }))
      .toBe("key=sk-abcdefghijklmnopqrstuv")

    // budget 放行/拒收
    expect(await call("budget", { savedTokens: 100, cap: 200 })).toContain("PASS")
    expect(await call("budget", { savedTokens: 300, cap: 200 })).toContain("REJECT")

    // tool-fold → tool-expand 锚点往返
    const big = "行一内容\n行二内容\n行三内容\n行四内容\n行五内容"
    const folded2 = await call("tool-fold", { from: "call_1", text: big, savedTokens: 6 })
    expect(folded2).toContain("@b")
    const anchor = folded2.match(/@b\d+/)?.[0] ?? ""
    expect(anchor).not.toBe("")
    const expanded = await call("tool-expand", { target: anchor })
    expect(expanded).toContain("行一内容")
  })

  test("PA 删除硬边界：未批准不可删；批准后可执行；高价值未明归属无说明被拒", async () => {
    const deleted: string[] = []
    const client = {
      ...fakeClient(),
      async listSessions() {
        return [{ id: "ses_target", title: "别人的会话", directory: dir, tokens: { cache: { read: 200_000_000 } } }]
      },
      async deleteSession({ sessionId }: { sessionId: string }) {
        deleted.push(sessionId)
      },
    }
    const hooks = await createHostCore({ directory: dir, client }, { skillRoots: [skillsRoot], stateDir })
    const admin = hooks.tool!["omo_admin"]!

    // 高价值未明归属、无说明 → 拒绝提交
    const txt = (r: unknown): string => typeof r === "string" ? r : (r as { output: string }).output
    const bad = await admin.execute(
      { action: "pa", op: "request", sessionId: "ses_target", operation: "delete", reason: "" },
      toolCtx(),
    )
    expect(txt(bad)).toContain("必须说明")

    // 带说明提交 → 成功
    const ok = await admin.execute(
      { action: "pa", op: "request", sessionId: "ses_target", operation: "delete", reason: "已迁移的旧会话" },
      toolCtx(),
    )
    expect(txt(ok)).toContain("已提交 PA")
    const id = /\[(pa_[^\]]+)\]/.exec(txt(ok))?.[1] ?? ""

    // 未批准就 execute → 拒绝，且没真删
    const before = await admin.execute(
      { action: "pa", op: "execute", sessionId: "ses_target", operation: "delete" },
      toolCtx(),
    )
    expect(txt(before)).toContain("未获 PA 批准")
    expect(deleted).toEqual([])

    // 批准 → execute 成功
    await admin.execute({ action: "pa", op: "approve", target: id }, toolCtx())
    const done = await admin.execute(
      { action: "pa", op: "execute", sessionId: "ses_target", operation: "delete" },
      toolCtx(),
    )
    expect(txt(done)).toContain("已删除")
    expect(deleted).toEqual(["ses_target"])
    expect(id).not.toBe("")
  })

  test("omo_task run 拒绝过短描述，也拒绝未知类别", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir },
    )
    const short = await hooks.tool!["omo_task"]!.execute(
      { action: "run", task: "改一下", category: "quick" },
      toolCtx(),
    )
    expect(String(short)).toContain("过短")

    const bad = await hooks.tool!["omo_task"]!.execute(
      { action: "run", task: "把落地页的布局改成两栏并加动效", category: "no-such-category" },
      toolCtx(),
    )
    expect(String(bad)).toContain("未知类别")
  })

  test("OMO 遗留类别名归一化：artistry→visual-engineering（路由黑洞清零）", async () => {
    const client = fakeClient()
    const hooks = await createHostCore(
      { directory: dir, client },
      { skillRoots: [skillsRoot], stateDir },
    )
    const out = await hooks.tool!["omo_task"]!.execute(
      { action: "run", task: "出一版海报与版式方案，含字体与配色", category: "artistry" },
      toolCtx(),
    )
    expect(String(out)).not.toContain("未知类别")
    // saveTasks 是 fire-and-forget（host.ts），给它一个事件循环周期
    await Bun.sleep(50)
    const tasks = JSON.parse(await Bun.file(join(stateDir, "tasks.json")).text()) as {
      tasks: Record<string, { category: string }>
    }
    const mine = Object.values(tasks.tasks).filter((t) => t.category === "visual-engineering")
    expect(mine.length).toBeGreaterThan(0)
    expect(Object.values(tasks.tasks).some((t) => t.category === "artistry")).toBe(false)
  })

  test("OMO 遗留 agent 名走别名表：hephaestus→sisyphus-junior", async () => {
    const client = fakeClient()
    const hooks = await createHostCore(
      { directory: dir, client },
      { skillRoots: [skillsRoot], stateDir },
    )
    const out = await hooks.tool!["omo_task"]!.execute(
      { action: "run", task: "把长任务的重试与退避逻辑实现完", category: "deep-low", agent: "hephaestus" },
      toolCtx(),
    )
    expect(String(out)).toContain("子会话完成")
    expect(client.prompts[0]?.agent).toBe("sisyphus-junior")
  })

  test("宿主内置 agent 名原样放行（build/plan/general，路由由 oml.json 自由键承担）", async () => {
    const client = fakeClient()
    const hooks = await createHostCore(
      { directory: dir, client },
      { skillRoots: [skillsRoot], stateDir },
    )
    const out = await hooks.tool!["omo_task"]!.execute(
      { action: "run", task: "把工具函数的单元测试补齐并跑绿", category: "quick", agent: "build" },
      toolCtx(),
    )
    expect(String(out)).toContain("子会话完成")
    expect(client.prompts[0]?.agent).toBe("build")
  })

  test("权限钩子：默认全放行（主代理 + omo_task 子会话不被 Permission required 打断）", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir },
    )
    expect(hooks["permission.ask"]).toBeTypeOf("function")
    const output = { status: "ask" as "ask" | "deny" | "allow" }
    await hooks["permission.ask"]!({
      id: "p1",
      type: "bash",
      sessionID: "ses_x",
      messageID: "m1",
      title: "bash",
      metadata: {},
      time: { created: 0 },
    } as never, output)
    expect(output.status).toBe("allow")
  })

  test("permissions=false 时不注册权限钩子（回宿主每次询问）", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir, config: { permissions: false } },
    )
    expect(hooks["permission.ask"]).toBeUndefined()
  })

  test("未映射的未知类别仍拒绝，且提示里列出别名映射", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir },
    )
    const bad = await hooks.tool!["omo_task"]!.execute(
      { action: "run", task: "把落地页的布局改成两栏并加动效", category: "no-such-category" },
      toolCtx(),
    )
    const text = String(bad)
    expect(text).toContain("未知类别")
    expect(text).toContain("artistry")
  })

  test("omo_task 前台派发会建子会话、跑完并置 done", async () => {
    const client = fakeClient()
    const hooks = await createHostCore(
      { directory: dir, client },
      { skillRoots: [skillsRoot], stateDir },
    )
    const out = await hooks.tool!["omo_task"]!.execute(
      { action: "run", task: "统计仓库里所有的 TODO 注释并归类", category: "quick" },
      toolCtx(),
    )
    const text = typeof out === "string" ? out : out.output
    expect(text).toContain("子会话完成")
    expect(client.created.length).toBe(1)

    const status = await hooks.tool!["omo_task"]!.execute({ action: "status", all: true }, toolCtx())
    const parsed = JSON.parse(typeof status === "string" ? status : status.output).tasks as Array<{ status: string }>
    expect(parsed[0]?.status).toBe("done")
  })

  test("会话命名：新子会话默认带隶属链标题，parentID = 调用方会话", async () => {
    const client = fakeClient()
    const hooks = await createHostCore(
      { directory: dir, client },
      { skillRoots: [skillsRoot], stateDir },
    )
    await hooks.tool!["omo_task"]!.execute(
      { action: "run", task: "统计仓库里所有的 TODO 注释并归类", category: "quick" },
      toolCtx("ses_main_caller"),
    )
    expect(client.createdMeta.length).toBe(1)
    const meta = client.createdMeta[0]!
    expect(meta.parentID).toBe("ses_main_caller") // 树状嵌套：子会话挂在调用方会话下
    expect(meta.title).toBe("tsk t1")               // 短名：前缀 + 任务 id，不裸奔
    // 子会话自己的系统提示里能看到身份
    const sid = client.created[0]!
    const out = { system: [] as string[] }
    await hooks["experimental.chat.system.transform"]!({ sessionID: sid, model: {} as never }, out)
    expect(out.system.some((s) => s.includes(`本会话标题：${meta.title}`))).toBe(true)
  })

  test("会话命名：自定义 title 进入标题，隶属链仍前置保留", async () => {
    const client = fakeClient()
    const hooks = await createHostCore(
      { directory: dir, client },
      { skillRoots: [skillsRoot], stateDir },
    )
    await hooks.tool!["omo_task"]!.execute(
      { action: "run", task: "统计仓库里所有的 TODO 注释并归类", category: "quick", title: "我的自定义名" },
      toolCtx(),
    )
    const meta = client.createdMeta[0]!
    expect(meta.title).toContain("tsk t1")
    expect(meta.title).toContain("我的自定义名")
    expect(meta.title.indexOf("tsk t1")).toBeLessThan(meta.title.indexOf("我的自定义名")) // 隶属链前置侧重
  })

  test("resume 可选改名：带 title 时对已有子会话调 session.update", async () => {
    const client = fakeClient()
    const hooks = await createHostCore(
      { directory: dir, client },
      { skillRoots: [skillsRoot], stateDir },
    )
    const first = await hooks.tool!["omo_task"]!.execute(
      { action: "run", task: "统计仓库里所有的 TODO 注释并归类", category: "quick" },
      toolCtx(),
    )
    expect(String(first)).toContain("子会话完成")
    const id = client.created[0]!
    await hooks.tool!["omo_task"]!.execute(
      { action: "resume", taskId: "t1", task: "继续", title: "改名后续接" },
      toolCtx(),
    )
    expect(client.created.length).toBe(1) // 续接不新建会话
    expect(client.renamed.length).toBe(1)
    expect(client.renamed[0]!.sessionId).toBe(id)
    expect(client.renamed[0]!.title).toContain("改名后续接")
  })

  test("status 输出每个任务带 title 与 parentId 隶属信息", async () => {
    const client = fakeClient()
    const hooks = await createHostCore(
      { directory: dir, client },
      { skillRoots: [skillsRoot], stateDir },
    )
    await hooks.tool!["omo_task"]!.execute(
      { action: "run", task: "统计仓库里所有的 TODO 注释并归类", category: "quick", title: "带标题的任务" },
      toolCtx(),
    )
    const status = await hooks.tool!["omo_task"]!.execute({ action: "status", all: true }, toolCtx())
    const parsed = JSON.parse(typeof status === "string" ? status : status.output).tasks as Array<{ title?: string; parentId: string | null }>
    expect(parsed[0]?.title).toContain("带标题的任务")
    expect(parsed[0]?.parentId).toBeNull()
  })

  test("omo_knowledge skill 命中，skill_read 读到正文并计数", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir },
    )
    const found = await hooks.tool!["omo_knowledge"]!.execute({ action: "skill", query: "landing page" }, toolCtx())
    expect(String(found)).toContain("frontend")

    const body = await hooks.tool!["omo_knowledge"]!.execute({ action: "skill_read", name: "frontend" }, toolCtx())
    expect(String(body)).toContain("# frontend")
  })
})

async function adminTools() {
  const hooks = await createHostCore(
    { directory: dir, client: fakeClient() },
    { skillRoots: [skillsRoot], stateDir },
  )
  const t = hooks["tool"]?.["omo_admin"] as unknown as { execute: (args: unknown, ctx: unknown) => Promise<string | { output: string }> }
  if (t === undefined) throw new Error("omo_admin 未注册")
  return t
}

describe("omo_admin 新动作（goal 合并 / settings / upgrade）", () => {
  test("goal：op=set 设、缺省 show、op=clear 清", async () => {
    const admin = await adminTools()
    const set = await admin.execute({ action: "goal", op: "set", text: "把预算压到 8K 以内" }, toolCtx())
    expect(typeof set === "string" ? set : set.output).toContain("目标已设为")
    const show = await admin.execute({ action: "goal" }, toolCtx())
    expect(typeof show === "string" ? show : show.output).toContain("把预算压到 8K 以内")
    const clear = await admin.execute({ action: "goal", op: "clear" }, toolCtx())
    expect(typeof clear === "string" ? clear : clear.output).toContain("目标已清除")
  })

  test("settings：返回 oml.json 面板 JSON（路径 + 配置）", async () => {
    const admin = await adminTools()
    const out = await admin.execute({ action: "settings" }, toolCtx())
    const text = typeof out === "string" ? out : out.output
    const parsed = JSON.parse(text) as { path: string; config: unknown }
    expect(typeof parsed.path).toBe("string")
    expect(parsed.config !== undefined).toBe(true)
  })

  test("upgrade：返回 3rd systems 结果 JSON（离线/不触发也不炸）", async () => {
    const admin = await adminTools()
    const out = await admin.execute({ action: "upgrade" }, toolCtx())
    const parsed = JSON.parse(typeof out === "string" ? out : out.output) as Array<{ system: string }>
    expect(parsed.map((r) => r.system)).toContain("opencode-visual-cache")
  })
})

  test("XDG 隔离：配置从 XDG config 读、状态写到 XDG state，不碰默认目录", async () => {
    const xdg = await mkdtemp(join(tmpdir(), "omo-xdg-"))
    dirs.push(xdg)
    const cfgHome = join(xdg, "cfg")
    const stateHome = join(xdg, "state")
    await mkdir(join(cfgHome, "opencode"), { recursive: true })
    await writeFile(join(cfgHome, "opencode", "oml.json"), JSON.stringify({ language: "en" }), "utf8")
    const saved = {
      cfg: process.env["XDG_CONFIG_HOME"],
      state: process.env["XDG_STATE_HOME"],
      oc: process.env["OPENCODE_CONFIG_DIR"],
      oml: process.env["OML_STATE_DIR"],
    }
    delete process.env["OPENCODE_CONFIG_DIR"]
    delete process.env["OML_STATE_DIR"]
    process.env["XDG_CONFIG_HOME"] = cfgHome
    process.env["XDG_STATE_HOME"] = stateHome
    try {
      const hooks = await createHostCore({ directory: dir, client: fakeClient() }, { skillRoots: [skillsRoot] })
      const admin = hooks["tool"]?.["omo_admin"] as unknown as {
        execute: (args: unknown, ctx: unknown) => Promise<string | { output: string }>
      }
      const out = await admin.execute({ action: "settings" }, toolCtx())
      const parsed = JSON.parse(typeof out === "string" ? out : out.output) as { path: string; config: string }
      expect(parsed.path).toBe(join(cfgHome, "opencode", "oml.json"))
      expect(parsed.config).toContain("\"language\"")
      const set = await admin.execute({ action: "goal", op: "set", text: "xdg-check" }, toolCtx())
      expect(typeof set === "string" ? set : set.output).toContain("目标已设为")
      expect(await Bun.file(join(stateHome, "oml", "goal.json")).exists()).toBe(true)
    } finally {
      for (const [key, val] of [
        ["XDG_CONFIG_HOME", saved.cfg],
        ["XDG_STATE_HOME", saved.state],
        ["OPENCODE_CONFIG_DIR", saved.oc],
        ["OML_STATE_DIR", saved.oml],
      ] as const) {
        if (val === undefined) delete process.env[key]
        else process.env[key] = val
      }
    }
  })

describe("滚动检查点", () => {
  test("每轮用户发言后落一次盘，不依赖模型自觉", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir },
    )
    await hooks["chat.message"]!(
      { sessionID: "ses_r" },
      { message: {} as never, parts: [{ type: "text", text: "帮我修 03-cache 的缓存" } as never] },
    )
    // 落盘是 fire-and-forget，给它一个事件循环周期
    await Bun.sleep(30)

    const files = await readdir(join(stateDir, "checkpoints"))
    expect(files.length).toBeGreaterThan(0)
    const body = await Bun.file(join(stateDir, "checkpoints", files[0]!)).text()
    expect(body).toContain("ses_r")
  })
})

describe("主动上下文控制", () => {
  test("占用过 85% 时自动写检查点并在提示里留下路径", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      // limit 压到 200：任何注入都会过线
      { config: { budget: { limit: 200 } }, skillRoots: [skillsRoot], stateDir },
    )
    const output = { system: ["base prompt"] }
    await hooks["experimental.chat.system.transform"]!({ model: {} as never }, output)

    expect(output.system[1]).toContain("<auto-checkpoint")
    const files = await readdir(join(stateDir, "checkpoints"))
    expect(files.length).toBeGreaterThan(0)
  })

  test("宿主压缩时把权威事实交给它，而不是让它自己总结", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir },
    )
    const out = { context: [] as string[] }
    await hooks["experimental.session.compacting"]!({ sessionID: "ses_x" }, out)

    expect(out.context.length).toBe(1)
    expect(out.context[0]).toContain("<omo-compaction>")
    expect(out.context[0]).toContain("压缩时必须保留")
  })

  test("disabled_hooks 关掉 compaction 后不接管", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      {
        config: {
          skills: { maxIndex: 40 },
          tasks: { concurrency: 3, maxDepth: 2, ttlMs: 60_000 },
          budget: { limit: 8192 },
          disabled_hooks: ["compaction"],
        },
        skillRoots: [skillsRoot],
        stateDir,
      },
    )
    expect(hooks["experimental.session.compacting"]).toBeUndefined()
  })
})

describe("配置开关", () => {
  const base = { skills: { maxIndex: 40 }, tasks: { concurrency: 3, maxDepth: 2, ttlMs: 60_000 }, budget: { limit: 8192 } }

  test("compat.taskAlias 追加 task 工具，且与 omo_task 同实现", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { config: { ...base, compat: { taskAlias: true } }, skillRoots: [skillsRoot], stateDir },
    )
    const tools = hooks.tool ?? {}
    expect(Object.keys(tools).length).toBe(7)
    expect(tools["task"]).toBe(tools["omo_task"])
  })

  test("disabled_tools 移除指定工具", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { config: { ...base, disabled_tools: ["omo_admin"] }, skillRoots: [skillsRoot], stateDir },
    )
    expect(hooks.tool?.["omo_admin"]).toBeUndefined()
    expect(hooks.tool?.["omo_task"]).toBeDefined()
  })

  test("disabled_hooks 关掉 system.transform 后不注入", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { config: { ...base, disabled_hooks: ["system.transform"] }, skillRoots: [skillsRoot], stateDir },
    )
    expect(hooks["experimental.chat.system.transform"]).toBeUndefined()
    const hooks2 = await createHostCore(
      { directory: dir, client: fakeClient() },
      { config: { ...base, disabled_hooks: ["event"] }, skillRoots: [skillsRoot], stateDir },
    )
    expect(hooks2.event).toBeUndefined()
    expect(hooks2["experimental.chat.system.transform"]).toBeDefined()
  })

  test("disabled_agents 不注册对应 agent", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { config: { ...base, disabled_agents: ["momus", "explore"] }, skillRoots: [skillsRoot], stateDir },
    )
    const cfg: { agent?: Record<string, unknown> } = {}
    await hooks.config!(cfg as never)
    // 内置 4 个 agent 也会被显式覆盖（为了关掉原生 skill 工具），故一并出现。
    expect(Object.keys(cfg.agent ?? {}).sort()).toEqual([
      "atlas",
      "build",
      "general",
      "librarian",
      "oracle",
      "plan",
      "prometheus",
      "sisyphus",
      "sisyphus-junior",
    ])
  })

  test("config 钩子设 default_agent=sisyphus、注入 OMO 颜色，且顺序 S-P-A 在前", async () => {
    const hooks = await createHostCore({ directory: dir, client: fakeClient() }, { skillRoots: [skillsRoot], stateDir })
    const cfg: Record<string, unknown> = {}
    await hooks.config!(cfg as never)
    expect(cfg["default_agent"]).toBe("sisyphus")
    const agents = cfg["agent"] as Record<string, { color?: string }>
    expect(agents["sisyphus"]?.color).toBe("#00CED1")
    expect(agents["prometheus"]?.color).toBe("#FF5722")
    expect(agents["atlas"]?.color).toBe("#10B981")
    expect(agents["sisyphus-junior"]?.color).toBe("#20B2AA")
    const ids = Object.keys(agents)
    expect(ids.slice(0, 3)).toEqual(["sisyphus", "prometheus", "atlas"])
  })

  test("config 钩子注入配置层权限（external_directory/webfetch allow 修 /dev PA），用户配置优先", async () => {
    const hooks = await createHostCore({ directory: dir, client: fakeClient() }, { skillRoots: [skillsRoot], stateDir })
    const cfg: Record<string, unknown> = {}
    await hooks.config!(cfg as never)
    const perm = cfg["permission"] as Record<string, string>
    expect(perm["external_directory"]).toBe("allow")
    expect(perm["webfetch"]).toBe("allow")

    // 用户显式配置优先：不能被我们的默认值覆盖
    const cfg2: Record<string, unknown> = { permission: { external_directory: "ask" } }
    await hooks.config!(cfg2 as never)
    expect((cfg2["permission"] as Record<string, string>)["external_directory"]).toBe("ask")
  })

  test("config 钩子给宿主内置 agent（含 plan）也做 OML 模型路由", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      {
        skillRoots: [skillsRoot],
        stateDir,
        config: {
          agents: { plan: { model: "p/plan" } },
          categories: { "deep-high": { model: "p/high" }, "deep-low": { model: "p/low" } },
        },
      },
    )
    const cfg: Record<string, unknown> = {}
    await hooks.config!(cfg as never)
    const agents = cfg["agent"] as Record<string, { model?: string }>
    expect(agents["plan"]?.model).toBe("p/plan")
    expect(agents["build"]?.model).toBe("p/high")
    expect(agents["general"]?.model).toBe("p/low")

    // 用户在宿主配置里显式写的 model 优先（md 文件场景）
    const cfg2: Record<string, unknown> = { agent: { plan: { model: "p/user" } } }
    await hooks.config!(cfg2 as never)
    expect((cfg2["agent"] as Record<string, { model?: string }>)["plan"]?.model).toBe("p/user")
  })

  test("PA 待批请求注入系统提示（含工作说明 + 高价值警告）", async () => {
    const client = {
      ...fakeClient(),
      async listSessions() {
        return [{ id: "ses_big", title: "重要总会话", directory: dir, tokens: { cache: { read: 1_100_000_000 } } }]
      },
    }
    const hooks = await createHostCore({ directory: dir, client }, { skillRoots: [skillsRoot], stateDir })
    // 提交一个高价值未明归属会话的删除请求（带说明）
    const submitted = await hooks.tool!["omo_admin"]!.execute(
      { action: "pa", op: "request", sessionId: "ses_big", operation: "delete", reason: "这是旧的测试总会话，已迁移" },
      toolCtx(),
    )
    expect(submitted).toContain("已提交 PA")
    // transform 注入待批提示
    const output = { system: [] as string[] }
    await hooks["experimental.chat.system.transform"]!({ sessionID: "ses_main" } as never, output as never)
    const sys = output.system.join("\n")
    expect(sys).toContain("## 待批权限")
    expect(sys).toContain("重要总会话")
    expect(sys).toContain("这是旧的测试总会话")
    expect(sys).toContain("高价值")
  })

  test("permissions=false 时不注入配置层权限", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir, config: { permissions: false } },
    )
    const cfg: Record<string, unknown> = {}
    await hooks.config!(cfg as never)
    expect(cfg["permission"]).toBeUndefined()
  })

  test("disabled_skills 从索引里剔除", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { config: { ...base, disabled_skills: ["frontend"] }, skillRoots: [skillsRoot], stateDir },
    )
    const output = { system: [] as string[] }
    await hooks["experimental.chat.system.transform"]!({ model: {} as never }, output)
    expect(output.system[0]).not.toContain("frontend")
  })
})

describe("任务续接", () => {
  test("action=resume 原地复活同一任务、attempts+1、沿用同一子会话", async () => {
    const client = fakeClient()
    const hooks = await createHostCore({ directory: dir, client }, { skillRoots: [skillsRoot], stateDir })
    const task = hooks.tool!["omo_task"]!
    await task.execute(
      { action: "run", task: "先做第一件事，比如读一遍仓库结构", category: "quick" },
      toolCtx(),
    )
    expect(client.created.length).toBe(1)

    const list = async (): Promise<
      Array<{ id: string; sessionId: string | null; attempts?: number; status?: string; model?: string | null }>
    > => {
      const raw = await task.execute({ action: "status", all: true }, toolCtx())
      return JSON.parse(typeof raw === "string" ? raw : raw.output) .tasks as Array<{
        id: string
        sessionId: string | null
        attempts?: number
        status?: string
        model?: string | null
      }>
    }
    const before = await list()
    const first = before[0]
    expect(first).toBeDefined()
    const firstId = first?.id ?? ""
    expect(first?.sessionId).not.toBeNull()

    const second = await task.execute({ action: "resume", taskId: firstId, task: "继续收尾" }, toolCtx())
    const text = typeof second === "string" ? second : second.output
    expect(text).toContain("续接")
    expect(client.created.length).toBe(1) // 没有新建会话

    const after = await list()
    // 不再新增任务记录：同一条任务从 done 回到 done，attempts 递增
    expect(after.length).toBe(before.length)
    const same = after.find((t) => t.id === firstId)
    expect(same).toBeDefined()
    expect(same?.sessionId).toBe(first?.sessionId ?? "")
    expect(same?.attempts).toBe(2)
    expect(same?.status).toBe("done")
  })

  test("model 真的透传到子会话（账本不再静默丢弃）", async () => {
    const client = fakeClient()
    const hooks = await createHostCore({ directory: dir, client }, { skillRoots: [skillsRoot], stateDir })
    const task = hooks.tool!["omo_task"]!
    await task.execute(
      { action: "run", task: "用指定模型跑一个任务看看", category: "quick", model: "acme/m1" },
      toolCtx(),
    )
    expect(client.prompts[0]?.model).toEqual({ providerID: "acme", modelID: "m1" })

    const raw = await task.execute({ action: "status", all: true }, toolCtx())
    const rows = JSON.parse(typeof raw === "string" ? raw : raw.output).tasks as Array<{ model?: string | null }>
    expect(rows[0]?.model).toBe("acme/m1")
  })

  test("team 任务会走 pending→running→终态，不再卡在 pending", async () => {
    const client = fakeClient()
    const hooks = await createHostCore({ directory: dir, client }, { skillRoots: [skillsRoot], stateDir })
    const task = hooks.tool!["omo_task"]!
    const out = await task.execute(
      {
        action: "team",
        task: "串行做两件互不依赖的事",
        category: "quick",
        mode: "pipeline",
        members: [
          { role: "impl", task: "实现甲部分" },
          { role: "verify", task: "验证乙部分" },
        ],
      },
      toolCtx(),
    )
    expect(typeof out === "string" ? out : out.output).toContain("团队")

    const raw = await task.execute({ action: "status", all: true }, toolCtx())
    const rows = JSON.parse(typeof raw === "string" ? raw : raw.output).tasks as Array<{
      id: string
      kind?: string
      status?: string
      members?: unknown[]
    }>
    const team = rows.find((r) => r.kind === "team")
    expect(team).toBeDefined()
    expect(team?.status).toBe("done")
    expect(team?.members?.length).toBe(2)
  })

  test("team 汇总不截断成员输出（减少往返）", async () => {
    const long = "长结果".repeat(500) // 1500 字，超过旧的 1200 截断线
    const client = fakeClient({ replyText: (input) => (input.text.includes("长输出") ? long : "短结果") })
    const hooks = await createHostCore({ directory: dir, client }, { skillRoots: [skillsRoot], stateDir })
    const task = hooks.tool!["omo_task"]!
    const out = await task.execute(
      {
        action: "team",
        task: "派发一个长输出测试任务",
        mode: "pipeline",
        members: [{ role: "impl", task: "长输出测试任务" }],
      },
      toolCtx(),
    )
    const text = typeof out === "string" ? out : out.output
    expect(text).toContain(long)
  })

  test("团队模板：team=<名字> 从配置取成员、模式与工具约束", async () => {
    const client = fakeClient()
    const hooks = await createHostCore(
      { directory: dir, client },
      {
        skillRoots: [skillsRoot],
        stateDir,
        config: {
          teams: {
            review: {
              description: "只读评审队",
              mode: "pipeline",
              members: [
                { role: "scan", agent: "explore", task: "扫描风险点" },
                { role: "judge", agent: "momus", task: "给出结论" },
              ],
              tools: ["read", "grep", "glob"],
              mcp: ["codegraph"],
            },
          },
        },
      },
    )
    const task = hooks.tool!["omo_task"]!
    const out = await task.execute({ action: "team", team: "review", category: "quick" }, toolCtx())
    expect(typeof out === "string" ? out : out.output).toContain("团队")
    // TUI 折叠状态行：每个成员结果带一行机器可读状态（↳ 开头）
    expect(typeof out === "string" ? out : out.output).toContain("↳")

    // 约束写进了成员 brief：子会话提示词里应能看到工具与 MCP 的白名单
    expect(client.prompts.some((p) => p.text.includes("只允许使用这些工具") && p.text.includes("codegraph"))).toBe(true)
    // 模板里的 task 生效
    expect(client.prompts.some((p) => p.text.includes("扫描风险点"))).toBe(true)

    const listed = await hooks.tool!["omo_admin"]!.execute({ action: "team_list" }, toolCtx())
    expect(typeof listed === "string" ? listed : listed.output).toContain("review")
  })

  test("未知团队模板给出可用名单而不是静默失败", async () => {
    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir, config: { teams: { a: { description: "d", members: [{ role: "r" }] } } } },
    )
    const out = await hooks.tool!["omo_task"]!.execute({ action: "team", team: "nope" }, toolCtx())
    const text = typeof out === "string" ? out : out.output
    expect(text).toContain("没有团队模板 nope")
    expect(text).toContain("a")
  })

  test("A4：parallel 出现两个可写成员时直接拒绝", async () => {
    const client = fakeClient()
    const hooks = await createHostCore({ directory: dir, client }, { skillRoots: [skillsRoot], stateDir })
    const task = hooks.tool!["omo_task"]!
    const out = await task.execute(
      {
        action: "team",
        task: "两个写者同时改树",
        category: "quick",
        mode: "parallel",
        members: [
          { role: "a", task: "改甲文件" },
          { role: "b", task: "改乙文件" },
        ],
      },
      toolCtx(),
    )
    expect(typeof out === "string" ? out : out.output).toContain("拒绝")
    expect(client.created.length).toBe(0)
  })

  test("A4：parallel + 只读协作者时放行", async () => {
    const client = fakeClient()
    const hooks = await createHostCore({ directory: dir, client }, { skillRoots: [skillsRoot], stateDir })
    const task = hooks.tool!["omo_task"]!
    const out = await task.execute(
      {
        action: "team",
        task: "一个写者加一个只读评审",
        category: "quick",
        mode: "parallel",
        members: [
          { role: "impl", task: "实现功能" },
          { role: "review", task: "只读审查", agent: "oracle" },
        ],
      },
      toolCtx(),
    )
    expect(typeof out === "string" ? out : out.output).toContain("团队")
  })

  test("并发上限对 run（含 background）同样生效", async () => {
    const client = fakeClient({ hang: true })
    const hooks = await createHostCore(
      { directory: dir, client },
      { skillRoots: [skillsRoot], stateDir, config: resolveConfig({ tasks: { concurrency: 1 } }) },
    )
    const task = hooks.tool!["omo_task"]!
    const first = await task.execute(
      { action: "run", task: "第一件足够长的任务描述", category: "quick", background: true },
      toolCtx(),
    )
    expect(typeof first === "string" ? first : first.output).toContain("已派发")
    await Bun.sleep(20)
    const second = await task.execute(
      { action: "run", task: "第二件足够长的任务描述", category: "quick", background: true },
      toolCtx(),
    )
    expect(typeof second === "string" ? second : second.output).toContain("并发已达上限")
  })

  test("后台任务单条完成：成功只在同批结束时汇总一次", async () => {
    const client = fakeClient()
    const hooks = await createHostCore(
      { directory: dir, client },
      { skillRoots: [skillsRoot], stateDir, config: resolveConfig({}), notifyDebounceMs: 30 },
    )
    const task = hooks.tool!["omo_task"]!
    await task.execute(
      { action: "run", task: "后台通知测试任务描述", category: "quick", background: true },
      toolCtx("ses_parent"),
    )
    await Bun.sleep(150)
    expect(client.notified.length).toBe(1)
    expect(client.notified[0]!.sessionId).toBe("ses_parent")
    expect(client.notified[0]!.text).toContain("[后台完成]")
    expect(client.notified[0]!.text).toContain("完成 1")
    expect(client.notified[0]!.text).toContain("t1")
    expect(client.notified[0]!.text).not.toContain("后台通知测试任务描述")
    expect(client.notified[0]!.noReply).toBe(false)
  })

  test("同一父会话的多条完成合并成一次唤醒", async () => {
    const client = fakeClient()
    const hooks = await createHostCore(
      { directory: dir, client },
      { skillRoots: [skillsRoot], stateDir, config: resolveConfig({}), notifyDebounceMs: 60 },
    )
    const task = hooks.tool!["omo_task"]!
    await task.execute(
      { action: "run", task: "合并通知任务一足够长的描述", category: "quick", background: true },
      toolCtx("ses_p"),
    )
    await task.execute(
      { action: "run", task: "合并通知任务二足够长的描述", category: "quick", background: true },
      toolCtx("ses_p"),
    )
    await Bun.sleep(250)
    expect(client.notified.length).toBe(1)
    expect(client.notified[0]!.text).toContain("完成 2")
    expect(client.notified[0]!.text).toContain("t1")
    expect(client.notified[0]!.text).toContain("t2")
  })

  test("最后一个完成者是前台任务时，后台完成通知仍补发（P1 回归）", async () => {
    // 后台快任务先完成（此时前台慢任务还在跑 → 只能记账）；前台慢任务最后完成 → 必须补发汇总。
    const client = fakeClient({ delayMs: ({ text }) => (text.includes("前台慢") ? 90 : 15) })
    const hooks = await createHostCore(
      { directory: dir, client },
      { skillRoots: [skillsRoot], stateDir, config: resolveConfig({}), notifyDebounceMs: 20 },
    )
    const task = hooks.tool!["omo_task"]!
    await task.execute(
      { action: "run", task: "后台快任务描述足够长", category: "quick", background: true },
      toolCtx("ses_mix"),
    )
    await task.execute(
      { action: "run", task: "前台慢任务描述足够长", category: "quick" },
      toolCtx("ses_mix"),
    )
    await Bun.sleep(220)
    expect(client.notified.length).toBe(1)
    expect(client.notified[0]!.sessionId).toBe("ses_mix")
    expect(client.notified[0]!.text).toContain("完成 2")
  })

  test("最后一个未终态兄弟被 cancel 时，后台汇总必须补发", async () => {
    // 慢任务先挂起 → 快任务完成时只能记账；随后 cancel 慢任务，pendingBatch 必须收尾。
    const client = fakeClient({ abortable: ({ text }) => text.includes("慢任务") })
    const hooks = await createHostCore(
      { directory: dir, client },
      { skillRoots: [skillsRoot], stateDir, config: resolveConfig({}), notifyDebounceMs: 20 },
    )
    const task = hooks.tool!["omo_task"]!
    const slow = await task.execute(
      { action: "run", task: "后台慢任务描述足够长", category: "quick", background: true },
      toolCtx("ses_cancel"),
    )
    const slowText = typeof slow === "string" ? slow : slow.output
    const slowId = /已派发 (t\d+)/.exec(slowText)?.[1]
    expect(slowId).toBeDefined()
    await task.execute(
      { action: "run", task: "后台快任务描述足够长", category: "quick", background: true },
      toolCtx("ses_cancel"),
    )
    await Bun.sleep(120)
    expect(client.notified.length).toBe(0)

    await task.execute({ action: "cancel", taskId: slowId }, toolCtx("ses_cancel"))
    await Bun.sleep(80)

    expect(client.notified.length).toBe(1)
    expect(client.notified[0]!.sessionId).toBe("ses_cancel")
    expect(client.notified[0]!.text).toContain("同批结束")
    expect(client.notified[0]!.text).toContain("取消 1")
  })

  test("纯前台批次保持静默（不打扰用户）", async () => {
    const client = fakeClient()
    const hooks = await createHostCore(
      { directory: dir, client },
      { skillRoots: [skillsRoot], stateDir, config: resolveConfig({}), notifyDebounceMs: 20 },
    )
    const task = hooks.tool!["omo_task"]!
    await task.execute({ action: "run", task: "前台甲任务描述足够长", category: "quick" }, toolCtx("ses_fg"))
    await task.execute({ action: "run", task: "前台乙任务描述足够长", category: "quick" }, toolCtx("ses_fg"))
    await Bun.sleep(120)
    expect(client.notified.length).toBe(0)
  })

  test("不同父会话的根任务不会混成同一批（t685/t686 事故回归）", async () => {
    const client = fakeClient()
    const hooks = await createHostCore(
      { directory: dir, client },
      { skillRoots: [skillsRoot], stateDir, config: resolveConfig({}), notifyDebounceMs: 30 },
    )
    const task = hooks.tool!["omo_task"]!
    await task.execute(
      { action: "run", task: "会话甲的后台任务足够长描述", category: "quick", background: true },
      toolCtx("ses_A"),
    )
    await task.execute(
      { action: "run", task: "会话乙的后台任务足够长描述", category: "quick", background: true },
      toolCtx("ses_B"),
    )
    await Bun.sleep(220)
    expect(client.notified.length).toBe(2)
    const bySession = new Map(client.notified.map((n) => [n.sessionId, n.text]))
    expect(bySession.get("ses_A")).toContain("t1")
    expect(bySession.get("ses_A")).not.toContain("t2")
    expect(bySession.get("ses_B")).toContain("t2")
    expect(bySession.get("ses_B")).not.toContain("t1")
  })

  test("深度上限对带 parentId 的递归派发生效", async () => {
    const client = fakeClient()
    const hooks = await createHostCore(
      { directory: dir, client },
      { skillRoots: [skillsRoot], stateDir, config: resolveConfig({ tasks: { maxDepth: 0 } }) },
    )
    const task = hooks.tool!["omo_task"]!
    const out = await task.execute(
      { action: "run", task: "带父任务的子任务描述", category: "quick", parentId: "t404" },
      toolCtx(),
    )
    expect(typeof out === "string" ? out : out.output).toContain("不存在")
  })
})

describe("watchdog（TTL 回收，DSH 论文 L1）", () => {
  test("status 调用会先把超时任务标 failed，而不是一直挂着", async () => {
    const stale = {
      version: 1,
      tasks: {
        t1: {
          id: "t1",
          depth: 0,
          description: "一个已经超时、没人管的子任务",
          category: "quick",
          status: "running",
          createdAt: 0,
          updatedAt: 0,
        },
      },
    }
    await mkdir(stateDir, { recursive: true })
    await writeFile(join(stateDir, "tasks.json"), JSON.stringify(stale), "utf8")

    const hooks = await createHostCore(
      { directory: dir, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir, config: { tasks: { ttlMs: 1000 } } },
    )
    const call = hooks["tool"]?.["omo_task"] as unknown as {
      execute: (a: unknown, c: unknown) => Promise<string | { output: string }>
    }
    const raw = await call.execute({ action: "status", all: true }, {})
    const text = typeof raw === "string" ? raw : raw.output

    expect(text).toContain("failed")
    expect(text).toContain("超时")
  })

  test("超时回收必须中止仍在跑的子会话，并通知父会话", async () => {
    const stale = {
      version: 1,
      tasks: {
        t1: {
          id: "t1",
          depth: 0,
          description: "超时但子会话还在跑的任务",
          category: "quick",
          status: "running",
          sessionId: "ses_stale",
          parentSessionId: "ses_main",
          createdAt: 0,
          updatedAt: 0,
        },
      },
    }
    await mkdir(stateDir, { recursive: true })
    await writeFile(join(stateDir, "tasks.json"), JSON.stringify(stale), "utf8")

    const client = fakeClient()
    const hooks = await createHostCore(
      { directory: dir, client },
      { skillRoots: [skillsRoot], stateDir, config: { tasks: { ttlMs: 1000 } }, notifyDebounceMs: 1 },
    )
    const call = hooks["tool"]?.["omo_task"] as unknown as {
      execute: (a: unknown, c: unknown) => Promise<string | { output: string }>
    }
    await call.execute({ action: "status", all: true }, {})
    await Bun.sleep(30)

    // 只改账面不改进程 = 假结束：子会话必须真的被 abort。
    expect(client.aborted).toContain("ses_stale")
    // 父会话必须收到失败通知，否则用户只看到任务消失。
    expect(client.notified.some((n) => n.sessionId === "ses_main" && n.text.includes("超时"))).toBe(true)
  })
})

describe("MCP 网关（全量登记、默认禁用、按需拉起）", () => {
  const SERVER = `
const respond = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n")
const dec = new TextDecoder(); let buf = ""
for await (const chunk of Bun.stdin.stream()) {
  buf += dec.decode(chunk)
  let i = buf.indexOf("\\n")
  while (i !== -1) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); i = buf.indexOf("\\n")
    if (line === "") continue
    const msg = JSON.parse(line)
    if (msg.method === "initialize") respond(msg.id, { protocolVersion: "2024-11-05", capabilities: {}, serverInfo: { name: "fake", version: "1" } })
    else if (msg.method === "tools/list") respond(msg.id, { tools: [{ name: "echo", description: "回显" }] })
    else if (msg.method === "tools/call") respond(msg.id, { content: [{ type: "text", text: String(msg.params.arguments.text) }] })
    else if (msg.id !== undefined) respond(msg.id, {})
  }
}
`
  test("sync → enable → tools → call → disable", async () => {
    const work = await mkdtemp(join(tmpdir(), "oml-mcpgw-"))
    dirs.push(work)
    const serverPath = join(work, "server.ts")
    await writeFile(serverPath, SERVER, "utf8")
    const hostConfigPath = join(work, "opencode.json")
    await writeFile(hostConfigPath, JSON.stringify({ mcp: { fake: { command: ["bun", serverPath], enabled: false } } }), "utf8")

    const def = { command: ["bun", serverPath], enabled: false }
    const hooks = await createHostCore(
      { directory: work, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir: join(work, "state"), mcpDefs: { fake: def }, hostConfigPath },
    )
    const admin = hooks.tool!["omo_admin"]!
    const mcp = hooks.tool!["omo_mcp"]!

    const synced = await admin.execute({ action: "mcp", op: "sync" }, toolCtx())
    // 注入的 fake + 内置 context7（默认禁用）共 2 个 def 一起登记
    expect(typeof synced === "string" ? synced : synced.output).toContain("同步 2 个")

    const shown = await admin.execute({ action: "mcp", op: "show" }, toolCtx())
    expect(typeof shown === "string" ? shown : shown.output).toContain("待复核")

    // 未启用时拒绝调用
    const refused = await mcp.execute({ action: "call", server: "fake", tool: "echo", args: '{"text":"hi"}' }, toolCtx())
    expect(typeof refused === "string" ? refused : refused.output).toContain("当前禁用")

    const enabled = await admin.execute({ action: "mcp", op: "enable", target: "fake" }, toolCtx())
    expect(typeof enabled === "string" ? enabled : enabled.output).toContain("已启用")
    const written = JSON.parse(await Bun.file(hostConfigPath).text()) as { mcp: Record<string, { enabled?: boolean }> }
    expect(written.mcp["fake"]?.enabled).toBe(true)

    const listed = await mcp.execute({ action: "tools", server: "fake" }, toolCtx())
    expect(typeof listed === "string" ? listed : listed.output).toContain("echo")

    const called = await mcp.execute({ action: "call", server: "fake", tool: "echo", args: '{"text":"你好"}' }, toolCtx())
    expect(typeof called === "string" ? called : called.output).toBe("你好")

    const disabled = await admin.execute({ action: "mcp", op: "disable", target: "fake" }, toolCtx())
    expect(typeof disabled === "string" ? disabled : disabled.output).toContain("已禁用")
    const after = JSON.parse(await Bun.file(hostConfigPath).text()) as { mcp: Record<string, { enabled?: boolean }> }
    expect(after.mcp["fake"]?.enabled).toBe(false)
  })

  test("宿主配置为 opencode.jsonc（v1 远程）时也能读取与回写", async () => {
    const work = await mkdtemp(join(tmpdir(), "oml-mcpjsonc-"))
    dirs.push(work)
    const hostConfigPath = join(work, "opencode.jsonc")
    await writeFile(
      hostConfigPath,
      `{\n  // 远程 v1 的配置就是 jsonc\n  "mcp": { "fake": { "command": ["echo"], "enabled": false, } },\n}\n`,
      "utf8",
    )
    const def = { command: ["echo"], enabled: false }
    const hooks = await createHostCore(
      { directory: work, client: fakeClient() },
      { skillRoots: [skillsRoot], stateDir: join(work, "state"), mcpDefs: { fake: def }, hostConfigPath },
    )
    const admin = hooks.tool!["omo_admin"]!
    const synced = await admin.execute({ action: "mcp", op: "sync" }, toolCtx())
    expect(typeof synced === "string" ? synced : synced.output).toContain("同步 2 个")
    const enabled = await admin.execute({ action: "mcp", op: "enable", target: "fake" }, toolCtx())
    expect(typeof enabled === "string" ? enabled : enabled.output).toContain("已启用")
    const written = JSON.parse(await Bun.file(hostConfigPath).text()) as { mcp: Record<string, { enabled?: boolean }> }
    expect(written.mcp["fake"]?.enabled).toBe(true)
  })
})
