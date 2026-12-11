import { describe, expect, test } from "bun:test"
import { buildBatchCompleteNotice, buildFailureNotice, formatDuration, oneLine } from "./notify.ts"

describe("formatDuration", () => {
  test("秒/分/时", () => {
    expect(formatDuration(0)).toBe("0s")
    expect(formatDuration(9_000)).toBe("9s")
    expect(formatDuration(61_000)).toBe("1m1s")
    expect(formatDuration(3_723_000)).toBe("1h2m3s")
  })
  test("负数归零", () => {
    expect(formatDuration(-5)).toBe("0s")
  })
})

describe("oneLine", () => {
  test("压空白并截断", () => {
    expect(oneLine("a\n\n b\tc")).toBe("a b c")
    const long = "x".repeat(200)
    expect(oneLine(long, 120).length).toBe(121)
    expect(oneLine(long, 120).endsWith("…")).toBe(true)
  })
})

describe("buildFailureNotice", () => {
  test("短告警：id + 错误首行 + 剩余，不含任务描述", () => {
    const text = buildFailureNotice({
      task: { id: "t112", error: "模型不可用\n第二行不该出现" },
      remaining: 5,
    })
    expect(text).toBe("<system-reminder>[后台失败] t112 · 模型不可用 第二行不该出现（还有 5 个在跑）</system-reminder>")
  })
  test("无 error 时给「未知错误」；同批结束提示", () => {
    const text = buildFailureNotice({ task: { id: "t3" }, remaining: 0 })
    expect(text).toContain("未知错误")
    expect(text).toContain("同批已结束")
  })
})

describe("buildBatchCompleteNotice", () => {
  test("全部成功：一条汇总，含数量与 id", () => {
    const text = buildBatchCompleteNotice({ ids: ["t1", "t2", "t3"], failedIds: [] })
    expect(text).toContain("[后台完成]")
    expect(text).toContain("完成 3")
    expect(text).toContain("t1 t2 t3")
    expect(text).not.toContain("失败")
  })
  test("含失败：列出失败 id 并给 resume 指引", () => {
    const text = buildBatchCompleteNotice({ ids: ["t1", "t2"], failedIds: ["t2"] })
    expect(text).toContain("完成 1")
    expect(text).toContain("失败 1（t2）")
    expect(text).toContain("action=resume")
  })
  test("超过 8 个只报数量不列 id", () => {
    const ids = Array.from({ length: 9 }, (_, i) => `t${i + 1}`)
    const text = buildBatchCompleteNotice({ ids, failedIds: [] })
    expect(text).toContain("完成 9")
    expect(text).not.toContain("t1 t2")
  })
  test("取消单列，不粉饰成完成", () => {
    const text = buildBatchCompleteNotice({ ids: ["t1", "t2"], failedIds: [], cancelledIds: ["t1"] })
    expect(text).toContain("完成 1")
    expect(text).toContain("取消 1（t1）")
  })
  test("带总用时", () => {
    const text = buildBatchCompleteNotice({ ids: ["t1"], failedIds: [], durationMs: 192_000 })
    expect(text).toContain("用时 3m12s")
  })
})