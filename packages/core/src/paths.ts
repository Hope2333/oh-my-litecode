/**
 * 宿主路径解析。所有模块共用，避免「预算日志在 omo/、任务状态在别处」，
 * 也避免自拼 ~/.config/opencode 写回默认宿主（OpenCode v1/v2 并存时会互相污染）。
 *
 * 解析规则（与 OpenCode 自身一致）：
 *   configDir = OPENCODE_CONFIG_DIR || (XDG_CONFIG_HOME || ~/.config)/opencode
 *   dataDir   = (XDG_DATA_HOME || ~/.local/share)/opencode
 *   cacheDir  = (XDG_CACHE_HOME || ~/.cache)/opencode
 *   stateDir  = OML_STATE_DIR || (XDG_STATE_HOME || ~/.local/state)/oml
 *
 * 环境变量为空串时视同未设置。默认值保持与历史完全一致。
 */

import { homedir } from "node:os"
import { join } from "node:path"

export type EnvMap = Record<string, string | undefined>

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value !== "" ? value : undefined
}

function xdgBase(env: EnvMap, key: string, fallback: readonly string[]): string {
  return nonEmpty(env[key]) ?? join(homedir(), ...fallback)
}

export function hostConfigDir(env: EnvMap = process.env): string {
  return nonEmpty(env["OPENCODE_CONFIG_DIR"]) ?? join(xdgBase(env, "XDG_CONFIG_HOME", [".config"]), "opencode")
}

export function hostDataDir(env: EnvMap = process.env): string {
  return join(xdgBase(env, "XDG_DATA_HOME", [".local", "share"]), "opencode")
}

export function hostCacheDir(env: EnvMap = process.env): string {
  return join(xdgBase(env, "XDG_CACHE_HOME", [".cache"]), "opencode")
}

/** 宿主插件缓存目录：<cacheDir>/packages/<name>@<version>/… */
export function hostPackagesDir(env: EnvMap = process.env): string {
  return join(hostCacheDir(env), "packages")
}

/** 宿主 CLI 二进制名（远程 v1 包装器可设 OML_OPENCODE_BIN=opencode1）。 */
export function opencodeBinary(env: EnvMap = process.env): string {
  return nonEmpty(env["OML_OPENCODE_BIN"]) ?? "opencode"
}

export function stateDir(env: EnvMap = process.env): string {
  return (
    nonEmpty(env["OML_STATE_DIR"]) ??
    join(xdgBase(env, "XDG_STATE_HOME", [".local", "state"]), "oml")
  )
}

/** OMO 遗留目录，只读。 */
export function legacyStateDir(env: EnvMap = process.env): string {
  return join(xdgBase(env, "XDG_STATE_HOME", [".local", "state"]), "omo")
}

export function statePath(...parts: string[]): string {
  return join(stateDir(), ...parts)
}

export interface HostPaths {
  readonly configDir: string
  readonly dataDir: string
  readonly cacheDir: string
  readonly stateDir: string
}

export function hostPaths(env: EnvMap = process.env): HostPaths {
  return {
    configDir: hostConfigDir(env),
    dataDir: hostDataDir(env),
    cacheDir: hostCacheDir(env),
    stateDir: stateDir(env),
  }
}
