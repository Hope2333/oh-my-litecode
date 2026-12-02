/**
 * 后台任务完成通知 —— 纯函数，零 IO。
 *
 * 为什么需要：`omo_task action=run background=true` 是 fire-and-forget，父代理回合结束后
 * 子任务才完成。若不唤醒父会话，用户只能干等或手动问。原版 OMO 用「事件检测 + 去重合并 +
 * 短延迟批量唤醒」解决（分组响应，不是逐条立即响应）：完成通知先入队，短窗口内多条合并成
 * 一次父会话唤醒。这里只保留必要模板与合并逻辑，宿主接线在 OC/omo/src/host.ts。
 *
 * 纪律：通知只是提醒，不替父代理下结论；失败任务必须显式列出错误，不粉饰。
 */

export type NotifyTaskStatus = "done" | "failed"

export interface NotifyTask {
  id: string
  description: string
  status: NotifyTaskStatus
  /** 失败原因（status=failed 时通常有）。 */
  error?: string
  /** 本次执行耗时（毫秒）。 */
  durationMs: number
}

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

/**
 * 单条完成通知。`remaining` = 同一父任务下仍在跑的任务数（0 = 全部完成）。
 * 通知里明确「不要轮询」，把节奏判断交还模型。
 */
export function buildCompletionNotice(input: { task: NotifyTask; remaining: number }): string {
  const { task, remaining } = input
  const ok = task.status === "done"
  const header = ok ? "[后台任务完成]" : "[后台任务失败]"
  const statusLine = ok ? "完成" : `失败：${task.error ?? "未知错误"}`
  const tail =
    remaining === 0
      ? "所有后台任务已完成。下一步：用 `omo_task action=status` 查看结果，或 `action=resume` 续接失败任务。"
      : `仍有 ${remaining} 个后台任务在跑，全部完成后会再通知；不要轮询，继续干别的。`
  return [
    "<system-reminder>",
    `${header} ${task.id} · ${task.description}`,
    `- 状态：${statusLine}`,
    `- 用时：${formatDuration(task.durationMs)}`,
    `- ${tail}`,
    `- 取结果：\`omo_task action=status taskId=${task.id}\``,
    "</system-reminder>",
  ].join("\n")
}

/**
 * 合并待发通知：同一 taskId 只保留最新一条（resume 可能重复完成），
 * 其余按入队顺序保留。返回新数组，不修改入参。
 */
export function mergeNotices(
  existing: ReadonlyArray<{ taskId: string; text: string }>,
  next: { taskId: string; text: string },
): Array<{ taskId: string; text: string }> {
  const kept = existing.filter((n) => n.taskId !== next.taskId)
  return [...kept, next]
}
