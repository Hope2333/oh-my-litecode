/**
 * 计划草稿阶段（Draft）：规划工作流的强前置。
 *
 * 由来：模型有时直接给最终计划/退出 plan mode，跳过草稿。草稿是把
 * 目标、证据、未决问题、候选方案、边界先摊开的阶段——跳过它，后面
 * 的「定稿」就是猜。这里把规则集中成纯函数，便于测试与门禁复用。
 */

export const PLAN_DRAFT_HEADING = "## 草稿（Draft）"

export const PLAN_DRAFT_GATE_MESSAGE =
  "计划草稿阶段未完成：先输出以「## 草稿（Draft）」开头的草稿（目标、已读证据、未决问题、候选方案、边界），再调用 plan_exit。跳过草稿视为未完成。"

const DRAFT_HEADING_RE = /(?:^|\n)\s{0,3}#{1,4}\s*(?:草稿|draft)(?![a-z])/i

/** 哪些 agent 必须走草稿阶段：OpenCode 内置 plan 与 OML 的 Prometheus。 */
export function isPlanAgent(agent: string | undefined): boolean {
  return agent === "plan" || agent === "prometheus"
}

/** 助手文本里是否已出现草稿标题（标题级，普通提及不算）。 */
export function hasPlanDraftHeading(text: string): boolean {
  return DRAFT_HEADING_RE.test(text)
}

/** 规划会话的系统提示追加段：未出草稿时强制提醒，出过则不再打扰。 */
export function planDraftHint(agent: string | undefined, drafted: boolean): string {
  if (!isPlanAgent(agent) || drafted) return ""
  return (
    `\n## 计划草稿阶段（强制）\n` +
    `- 先出草稿、再定稿：草稿必须以「${PLAN_DRAFT_HEADING}」开头，写明目标、已读证据、未决问题、候选方案、边界。\n` +
    `- 未出草稿不得直接给最终计划；调用 plan_exit 会被门禁拒绝。`
  )
}

/** 工具门禁：未完成草稿阶段时拒绝 plan_exit；其他工具放行。 */
export function planExitGate(toolName: string, drafted: boolean): string | null {
  if ((toolName === "plan_exit" || toolName === "plan-exit") && !drafted) {
    return PLAN_DRAFT_GATE_MESSAGE
  }
  return null
}
