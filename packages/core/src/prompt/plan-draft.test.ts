import { describe, test, expect } from "bun:test"
import {
  PLAN_DRAFT_HEADING,
  PLAN_DRAFT_GATE_MESSAGE,
  isPlanAgent,
  hasPlanDraftHeading,
  planDraftHint,
  planExitGate,
} from "./plan-draft.ts"

describe("计划草稿阶段", () => {
  test("哪些 agent 需要草稿阶段：plan 与 prometheus", () => {
    expect(isPlanAgent("plan")).toBe(true)
    expect(isPlanAgent("prometheus")).toBe(true)
    expect(isPlanAgent("build")).toBe(false)
    expect(isPlanAgent("sisyphus")).toBe(false)
    expect(isPlanAgent(undefined)).toBe(false)
  })

  test("只认标题级草稿标记，普通提及不算", () => {
    expect(hasPlanDraftHeading(`${PLAN_DRAFT_HEADING}\n目标：x`)).toBe(true)
    expect(hasPlanDraftHeading("# Draft\n- x")).toBe(true)
    expect(hasPlanDraftHeading("### 草稿 阶段")).toBe(true)
    expect(hasPlanDraftHeading("先写草稿再说")).toBe(false)
    expect(hasPlanDraftHeading("")).toBe(false)
  })

  test("未出草稿时规划会话有强制提示，出草稿后不再重复", () => {
    const missing = planDraftHint("plan", false)
    expect(missing).toContain("计划草稿阶段（强制）")
    expect(missing).toContain(PLAN_DRAFT_HEADING)
    expect(planDraftHint("prometheus", false)).toContain("计划草稿阶段")
    expect(planDraftHint("plan", true)).toBe("")
    expect(planDraftHint("build", false)).toBe("")
    expect(planDraftHint(undefined, false)).toBe("")
  })

  test("plan_exit 门禁：无草稿拒绝，有草稿放行，其他工具不拦", () => {
    expect(planExitGate("plan_exit", false)).toBe(PLAN_DRAFT_GATE_MESSAGE)
    expect(planExitGate("plan-exit", false)).toBe(PLAN_DRAFT_GATE_MESSAGE)
    expect(planExitGate("plan_exit", true)).toBeNull()
    expect(planExitGate("read", false)).toBeNull()
  })
})
