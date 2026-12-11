/**
 * 后台任务完成通知 —— 纯函数，零 IO。
 *
 * 为什么需要：`omo_task action=run background=true` 是 fire-and-forget，父代理回合结束后
 * 子任务才完成。若不唤醒父会话，用户只能干等或手动问。
 *
 * 通知纪律（2026-11-23 按用户反馈收紧）：
 * - **成功不逐条报**：同批还有任务在跑时保持静默，只在同批全部结束时发一条汇总。
 * - **失败立即报**：失败必须马上知道，且只带 id + 错误首行，不带任务描述。
 * - 通知只是提醒，不替父代理下结论；失败不粉饰。
 * 合批/去重与延迟窗口由宿主 `HostState.notifyParent` 负责，这里只产文本。
 */

export type NotifyTaskStatus = "done" | "failed"

/** 人类可读耗时：3m12s / 1h2m3s / 0s。 */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}h${m}m${s}s`
  if (m > 0) return `${m}m${s}s`
  return `${s}s`
}

/** 压成单行并截断，避免把整份任务 brief 塞进上下文。 */
export function oneLine(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, " ").trim()
  if (flat.length <= max) return flat
  return `${flat.slice(0, max)}…`
}

/**
 * 失败通知：立即发，短。`remaining` = 同父下仍在跑的任务数。
 * 刻意不带任务描述（那通常是整份 brief），只给 id 与错误首行。
 */
export function buildFailureNotice(input: { task: { id: string; error?: string }; remaining: number }): string {
  const err = oneLine(input.task.error ?? "未知错误")
  const tail = input.remaining > 0 ? `（还有 ${input.remaining} 个在跑）` : "（同批已结束）"
  return `<system-reminder>[后台失败] ${input.task.id} · ${err}${tail}</system-reminder>`
}

/**
 * 同批全部结束时的汇总通知：一条，不带描述。
 * `ids` 建议由调用方按「近期完成」过滤后传入，避免列出历史任务；
 * 超过 8 个只报数量，不列 id。
 */
export function buildBatchCompleteNotice(input: {
  ids: string[]
  failedIds: string[]
  /** 取消是终态但不是「完成」；不单列会把取消粉饰成成功。 */
  cancelledIds?: string[]
  durationMs?: number
}): string {
  const cancelledIds = input.cancelledIds ?? []
  const done = input.ids.length - input.failedIds.length - cancelledIds.length
  const ids = input.ids.length > 8 ? "" : `（${input.ids.join(" ")}）`
  const fail =
    input.failedIds.length > 0 ? `，失败 ${input.failedIds.length}（${input.failedIds.join(" ")}）` : ""
  const cancel =
    cancelledIds.length > 0 ? `，取消 ${cancelledIds.length}（${cancelledIds.join(" ")}）` : ""
  const dur = input.durationMs === undefined ? "" : ` · 用时 ${formatDuration(input.durationMs)}`
  const next =
    input.failedIds.length > 0
      ? `；取失败结果 omo_task action=status taskId=${input.failedIds[0] ?? ""}，可 action=resume`
      : "；取结果 omo_task action=status"
  return `<system-reminder>[后台完成] 同批结束：完成 ${done}${fail}${cancel}${ids}${dur}${next}</system-reminder>`
}