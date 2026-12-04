import { describe, expect, test } from "bun:test"
import { EMPTY_OVERRIDES, effectiveModel, setOverride } from "./overrides.ts"

describe("effectiveModel 配置别名", () => {
  test("热分配用旧名 agent 键也生效", () => {
    const r = effectiveModel({
      overrides: { version: 1, agents: { hephaestus: "p/hot" }, categories: {} },
      config: {},
      agentId: "sisyphus-junior",
    })
    expect(r.model).toBe("p/hot")
    expect(r.note).toContain("hephaestus")
  })

  test("热分配规范键优先于旧名", () => {
    const r = effectiveModel({
      overrides: { version: 1, agents: { hephaestus: "p/old", "sisyphus-junior": "p/new" }, categories: {} },
      config: {},
      agentId: "sisyphus-junior",
    })
    expect(r.model).toBe("p/new")
  })

  test("热分配用旧名 category 键也生效", () => {
    const r = effectiveModel({
      overrides: { version: 1, agents: {}, categories: { artistry: "p/art" } },
      config: {},
      categoryId: "visual-engineering",
    })
    expect(r.model).toBe("p/art")
  })

  test("配置层旧名 agents 也生效", () => {
    const r = effectiveModel({
      overrides: EMPTY_OVERRIDES,
      config: { agents: { metis: { model: "p/metis" } } },
      agentId: "momus",
    })
    expect(r.model).toBe("p/metis")
    expect(r.source).toBe("agent")
  })

  test("agents model 为空串视为未配置，回退 category", () => {
    const r = effectiveModel({
      overrides: EMPTY_OVERRIDES,
      config: { agents: { momus: { model: "" } }, categories: { ultrabrain: { model: "p/cat" } } },
      agentId: "momus",
      categoryId: "ultrabrain",
    })
    expect(r.source).toBe("category")
    expect(r.model).toBe("p/cat")
  })

  test("热分配写入归一化为规范键；按旧名删除也能清掉", () => {
    const a = setOverride(EMPTY_OVERRIDES, "agent:hephaestus", "p/x")
    expect(a.overrides.agents["sisyphus-junior"]).toBe("p/x")
    expect(a.overrides.agents["hephaestus"]).toBeUndefined()
    const b = setOverride(a.overrides, "agent:sisyphus-junior", null)
    expect(b.overrides.agents["sisyphus-junior"]).toBeUndefined()
    // 旧版本按原文写过表：用规范名删除时也要清掉残留的旧名键
    const legacy = { version: 1 as const, agents: { hephaestus: "p/old" }, categories: {} }
    const c = setOverride(legacy, "agent:sisyphus-junior", null)
    expect(c.overrides.agents["hephaestus"]).toBeUndefined()
  })
})