import { describe, expect, test } from "bun:test"
import { EMPTY_OVERRIDES, effectiveModel } from "./overrides.ts"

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
})