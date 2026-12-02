import { describe, expect, test } from "bun:test"
import { buildCompletionNotice, formatDuration, mergeNotices, type NotifyTask } from "./notify.ts"

const done = (over: Partial<NotifyTask> = {}): NotifyTask => ({
  id: "t55",
  description: "研究主题 005：赤拟谷盗成虫神经发生",
  status: "done",
  durationMs: 192_000,
  ...over,
})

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

describe("buildCompletionNotice", () => {
  test("完成 + 仍有剩余：含 id/描述/用时/不要轮询", () => {
    const text = buildCompletionNotice({ task: done(), remaining: 2 })
    expect(text).toContain("[后台任务完成]")
    expect(text).toContain("t55")
    expect(text).toContain("研究主题 005")
    expect(text).toContain("用时：3m12s")
    expect(text).toContain("仍有 2 个后台任务在跑")
    expect(text).toContain("不要轮询")
    expect(text).toContain("omo_task action=status taskId=t55")
    expect(text.startsWith("<system-reminder>")).toBe(true)
    expect(text.endsWith("</system-reminder>")).toBe(true)
  })

  test("全部完成：明确提示下一步", () => {
    const text = buildCompletionNotice({ task: done(), remaining: 0 })
    expect(text).toContain("所有后台任务已完成")
    expect(text).toContain("action=resume")
  })

  test("失败：显式列出错误，不粉饰", () => {
    const text = buildCompletionNotice({
      task: done({ status: "failed", error: "模型不可用" }),
      remaining: 1,
    })
    expect(text).toContain("[后台任务失败]")
    expect(text).toContain("失败：模型不可用")
  })

  test("失败无 error 时给出「未知错误」", () => {
    const text = buildCompletionNotice({ task: done({ status: "failed" }), remaining: 0 })
    expect(text).toContain("失败：未知错误")
  })
})

describe("mergeNotices", () => {
  test("同一 taskId 只保留最新，不修改入参", () => {
    const existing = [
      { taskId: "t1", text: "old-t1" },
      { taskId: "t2", text: "t2" },
    ]
    const next = mergeNotices(existing, { taskId: "t1", text: "new-t1" })
    expect(next).toEqual([
      { taskId: "t2", text: "t2" },
      { taskId: "t1", text: "new-t1" },
    ])
    expect(existing[0]?.text).toBe("old-t1") // 未修改
  })

  test("新 taskId 追加在末尾", () => {
    const next = mergeNotices([{ taskId: "t1", text: "a" }], { taskId: "t2", text: "b" })
    expect(next.map((n) => n.taskId)).toEqual(["t1", "t2"])
  })
})
