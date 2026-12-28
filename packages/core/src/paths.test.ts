import { describe, test, expect } from "bun:test"
import { homedir } from "node:os"
import { join } from "node:path"
import {
  hostConfigDir,
  hostDataDir,
  hostCacheDir,
  hostPackagesDir,
  hostPaths,
  stateDir,
  legacyStateDir,
  opencodeBinary,
} from "./paths.ts"

const HOME = homedir()

describe("host paths (OpenCode v1 isolation)", () => {
  test("默认值与历史完全一致", () => {
    const env = {}
    expect(hostConfigDir(env)).toBe(join(HOME, ".config", "opencode"))
    expect(hostDataDir(env)).toBe(join(HOME, ".local", "share", "opencode"))
    expect(hostCacheDir(env)).toBe(join(HOME, ".cache", "opencode"))
    expect(stateDir(env)).toBe(join(HOME, ".local", "state", "oml"))
    expect(legacyStateDir(env)).toBe(join(HOME, ".local", "state", "omo"))
  })

  test("XDG_CONFIG_HOME / OPENCODE_CONFIG_DIR 优先", () => {
    expect(hostConfigDir({ XDG_CONFIG_HOME: "/x/cfg" })).toBe("/x/cfg/opencode")
    expect(hostConfigDir({ XDG_CONFIG_HOME: "/x/cfg", OPENCODE_CONFIG_DIR: "/custom/oc" })).toBe("/custom/oc")
  })

  test("data/cache/state 跟随 XDG 隔离", () => {
    const env = {
      XDG_DATA_HOME: "/x/data",
      XDG_CACHE_HOME: "/x/cache",
      XDG_STATE_HOME: "/x/state",
    }
    expect(hostDataDir(env)).toBe("/x/data/opencode")
    expect(hostCacheDir(env)).toBe("/x/cache/opencode")
    expect(hostPackagesDir(env)).toBe("/x/cache/opencode/packages")
    expect(stateDir(env)).toBe("/x/state/oml")
    expect(legacyStateDir(env)).toBe("/x/state/omo")
  })

  test("显式覆盖优先（OPENCODE_CONFIG_DIR / OML_STATE_DIR）", () => {
    const paths = hostPaths({
      XDG_CONFIG_HOME: "/x/cfg",
      OPENCODE_CONFIG_DIR: "/oc1/config",
      OML_STATE_DIR: "/oc1/state",
    })
    expect(paths.configDir).toBe("/oc1/config")
    expect(paths.stateDir).toBe("/oc1/state")
  })

  test("空串视同未设置", () => {
    expect(hostConfigDir({ OPENCODE_CONFIG_DIR: "", XDG_CONFIG_HOME: "" })).toBe(
      join(HOME, ".config", "opencode"),
    )
    expect(stateDir({ OML_STATE_DIR: "", XDG_STATE_HOME: "" })).toBe(join(HOME, ".local", "state", "oml"))
  })

  test("宿主 CLI 二进制可由 OML_OPENCODE_BIN 覆盖", () => {
    expect(opencodeBinary({})).toBe("opencode")
    expect(opencodeBinary({ OML_OPENCODE_BIN: "opencode1" })).toBe("opencode1")
  })
})