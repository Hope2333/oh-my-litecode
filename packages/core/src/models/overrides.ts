/**
 * 运行中模型分配（热分配）。
 *
 * 层次（后者覆盖前者）：config.models → config 的 category/agent → 运行中 override（agent/category 级）。
 * 例外：热分配 default 只是 catch-all，压过 config.models，但不压过更具体的 config agent/category。
 * override 落 stateDir/model-overrides.json，只影响**之后新建**的子会话；
 * 已经在跑的子会话不会被改名——那会破坏它自己的上下文。
 */

import { existsSync } from "node:fs"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import type { AgentOverride, ModelSpec, OmlConfig } from "../config/index.ts"
import {
  CATEGORY_ALIASES,
  LEGACY_AGENT_ALIASES,
  agentConfigEntry,
  canonicalAgent,
  canonicalCategory,
  categoryConfigEntry,
} from "../agents/registry.ts"
import { statePath } from "../paths.ts"

export type ModelTarget = `agent:${string}` | `category:${string}` | "default"

export interface ModelOverrides {
  readonly version: 1
  readonly default?: string
  readonly agents: Readonly<Record<string, string>>
  readonly categories: Readonly<Record<string, string>>
}

export const EMPTY_OVERRIDES: ModelOverrides = { version: 1, agents: {}, categories: {} }

export function overridesPath(): string {
  return statePath("model-overrides.json")
}

export async function loadOverrides(path = overridesPath()): Promise<ModelOverrides> {
  if (!existsSync(path)) return EMPTY_OVERRIDES
  try {
    const raw: unknown = JSON.parse(await readFile(path, "utf8"))
    if (typeof raw !== "object" || raw === null) return EMPTY_OVERRIDES
    const o = raw as Record<string, unknown>
    const agents = sanitize(o["agents"])
    const categories = sanitize(o["categories"])
    return typeof o["default"] === "string" && o["default"] !== ""
      ? { version: 1, default: o["default"], agents, categories }
      : { version: 1, agents, categories }
  } catch {
    return EMPTY_OVERRIDES
  }
}

function sanitize(v: unknown): Record<string, string> {
  if (typeof v !== "object" || v === null) return {}
  const out: Record<string, string> = {}
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val === "string" && val.trim() !== "") out[k] = val
  }
  return out
}

export async function saveOverrides(next: ModelOverrides, path = overridesPath()): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, "utf8")
  await rename(tmp, path)
}

/** 返回新对象；model 为 null 表示删除该层 override。非法 target 返回原对象。 */
export function setOverride(
  prev: ModelOverrides,
  target: string,
  model: string | null,
): { overrides: ModelOverrides; ok: boolean; reason?: string } {
  const value = model === null ? null : model.trim()
  if (value !== null && !/^[\w.-]+\/[\w.:@-]+$/.test(value)) {
    return { overrides: prev, ok: false, reason: `模型 id 形状应为 provider/model，收到：${model ?? ""}` }
  }
  if (target === "default") {
    const { default: _drop, ...rest } = prev
    return {
      overrides: value === null ? rest : { ...rest, default: value },
      ok: true,
    }
  }
  const m = /^(agent|category):(.+)$/.exec(target)
  if (m === null) return { overrides: prev, ok: false, reason: `target 应为 agent:<id> / category:<id> / default，收到：${target}` }
  const isAgent = m[1] === "agent"
  const field = isAgent ? "agents" : "categories"
  const raw = m[2] ?? ""
  // 键归一化：写入用规范名；删除时清掉规范名与全部旧名键
  // （旧版本 setOverride 按原文写表，可能残留 hephaestus/artistry 等旧名键）。
  const canonical = isAgent ? canonicalAgent(raw) : canonicalCategory(raw)
  const aliases = isAgent ? LEGACY_AGENT_ALIASES : CATEGORY_ALIASES
  const keys = new Set<string>([canonical])
  for (const [legacy, targetId] of Object.entries(aliases)) {
    if (targetId === canonical) keys.add(legacy)
  }
  const table = { ...prev[field] }
  for (const k of keys) delete table[k]
  if (value !== null) table[canonical] = value
  return { overrides: { ...prev, [field]: table }, ok: true }
}

export interface EffectiveModel {
  readonly model: string | null
  /** 推理等级（宿主 variant）；缺省=宿主默认 */
  readonly variant?: string
  readonly source: "override" | "agent" | "category" | "default" | "none"
  readonly chain: readonly string[]
  readonly note?: string
}

/**
 * 热分配表查键：规范 id 优先，其次 OMO 旧名。
 * 与 config 查表同一规则——否则用户按旧名设的热分配永远不生效。
 */
function canonicalOverride(
  table: Readonly<Record<string, string>>,
  id: string,
  canonical: string,
  aliases: Readonly<Record<string, string>>,
): { model: string; key: string } | undefined {
  const direct = table[canonical]
  if (direct !== undefined) return { model: direct, key: canonical }
  for (const [legacy, target] of Object.entries(aliases)) {
    if (target !== canonical) continue
    const value = table[legacy]
    if (value !== undefined) return { model: value, key: legacy }
  }
  return undefined
}

/**
 * 决定一个子任务该用哪个模型。
 * chain 是「依次尝试」的候选列表（首个即 model）；空表示交给宿主默认。
 */
export function effectiveModel(input: {
  readonly overrides: ModelOverrides
  readonly config: OmlConfig
  readonly agentId?: string
  readonly categoryId?: string
  readonly explicit?: string
}): EffectiveModel {
  const { overrides, config, agentId, categoryId, explicit } = input
  if (explicit !== undefined && explicit !== "") {
    return { model: explicit, source: "override", chain: [explicit], note: "调用方显式指定" }
  }
  if (agentId !== undefined) {
    const hit = canonicalOverride(overrides.agents, agentId, canonicalAgent(agentId), LEGACY_AGENT_ALIASES)
    if (hit !== undefined) {
      return { model: hit.model, source: "override", chain: [hit.model], note: `热分配 agent:${hit.key}` }
    }
  }
  if (categoryId !== undefined) {
    const hit = canonicalOverride(overrides.categories, categoryId, canonicalCategory(categoryId), CATEGORY_ALIASES)
    if (hit !== undefined) {
      return { model: hit.model, source: "override", chain: [hit.model], note: `热分配 category:${hit.key}` }
    }
  }
  const agent: AgentOverride | undefined = agentId === undefined ? undefined : agentConfigEntry(config, agentId)
  // `model: ""` 视为未配置（与 resolveModel 一致，registry.test 钉死）；
  // 否则空串会在这里截断，导致更具体的 category 配置被绕过。
  if (agent?.model !== undefined && agent.model !== "") {
    return {
      model: agent.model,
      ...(agent.variant === undefined ? {} : { variant: agent.variant }),
      source: "agent",
      chain: [agent.model, ...(agent.fallback ?? [])],
    }
  }
  const cat: ModelSpec | undefined = categoryId === undefined ? undefined : categoryConfigEntry(config, categoryId)
  if (cat?.model !== undefined && cat.model !== "") {
    return {
      model: cat.model,
      ...(cat.variant === undefined ? {} : { variant: cat.variant }),
      source: "category",
      chain: [cat.model, ...(cat.fallback ?? [])],
    }
  }
  if (overrides.default !== undefined) {
    return { model: overrides.default, source: "override", chain: [overrides.default], note: "热分配 default" }
  }
  if (config.models?.model !== undefined && config.models.model !== "") {
    return {
      model: config.models.model,
      ...(config.models.variant === undefined ? {} : { variant: config.models.variant }),
      source: "default",
      chain: [config.models.model, ...(config.models.fallback ?? [])],
    }
  }
  return {
    model: null,
    source: "none",
    chain: [],
    note: '未配置：请在 oml.json 设 models.model、categories["deep-low"].model 或 agents.<id>.model',
  }
}
