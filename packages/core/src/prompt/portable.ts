/**
 * 可移植章程：把 OML 的原创判断纪律渲染成宿主无关的 markdown。
 *
 * 为什么需要：OML 的强化设计目前主要活在 opencode 插件里；dsh 等外部宿主
 * 没有 omo_admin/omo_task 这些工具，不能照搬 build.ts 的完整提示（会把模型
 * 引向不存在的工具）。这里只保留**与工具无关**的三层：世界观、工作纪律、
 * 上下文纪律；工具说明由各宿主适配层自己追加。
 *
 * 输出带 `<!-- OML:CHARTER:BEGIN/END -->` 标记，便于适配层幂等更新，
 * 不覆盖用户自己的 AGENTS.md 内容。
 */

import { LIGHT_RULES, WORK_RULES } from "./rules.ts"
import { worldviewBlock, type WorldviewLevel } from "./worldview.ts"

export const CHARTER_BEGIN = "<!-- OML:CHARTER:BEGIN -->"
export const CHARTER_END = "<!-- OML:CHARTER:END -->"

/** 宿主无关的上下文纪律（刻意不写具体工具名）。 */
export const PORTABLE_CONTEXT_RULES = `## 上下文管理（宿主无关）
上下文是稀缺资源，判断标准只有一个：这段内容还会不会被下一步用到。同一话题翻过两轮、或工具输出明显长于结论时，就该收：先把已确认的结论压成三五句写下来，再继续。压缩时保留路径、命令、错误原文、已否证的假设；丢掉重复日志、读过的文件全文、已落盘的中间产物。换人接手时写交接文档，不要复述对话。永远不要为了省 token 删掉尚未验证的假设——那等于把错误固化。`

export interface CharterInput {
  /** 世界观档位；默认 light。 */
  worldview?: WorldviewLevel
  /** 纪律档位；默认 light。 */
  constraints?: "light" | "full"
  /** 是否包含上下文纪律；默认 true。 */
  context?: boolean
  /** 宿主专属说明（工具名、技能加载方式等），追加在最后。 */
  hostNotes?: string
}

/**
 * 渲染可移植章程。返回值含起止标记；调用方按标记做幂等替换。
 * 纯函数，零 IO。
 */
export function renderPortableCharter(input: CharterInput = {}): string {
  const worldview = worldviewBlock(input.worldview ?? "light")
  const rules = (input.constraints ?? "light") === "light" ? LIGHT_RULES : WORK_RULES
  const parts = [
    CHARTER_BEGIN,
    "# OML 章程（由 OML 生成；改 OML 后重跑适配脚本，勿手改本块）",
    worldview,
    rules,
    input.context === false ? "" : PORTABLE_CONTEXT_RULES,
    input.hostNotes ?? "",
    CHARTER_END,
  ]
  return parts.filter((p) => p !== "").join("\n\n") + "\n"
}
