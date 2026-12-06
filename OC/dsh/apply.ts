#!/usr/bin/env bun
/**
 * dsh 适配层：把 OML 的章程 / 技能目录 / MCP / 模型 provider 写进 dsh profile。
 *
 * 用法：
 *   bun OC/dsh/apply.ts                 # 默认 profile=acp
 *   bun OC/dsh/apply.ts --profile web
 *   bun OC/dsh/apply.ts --check         # 只检查是否与 OML 生成结果一致
 *   bun OC/dsh/apply.ts --revert        # 移除 OML 写入的标记块
 *   bun OC/dsh/apply.ts --with-mcp      # dump 里没有 mcp-resources 时也插入 MCP 客户端
 *                                       # （EAC 等精简内核：插件包在资源根，需显式开启）
 *   bun OC/dsh/apply.ts --with-pet      # EAC 桌宠：挂载 dsh-pet + dsh-pet-settings
 *
 * EAC（profile=web-desktop）额外写 $DSH_HOME/settings.yaml 的用户层：
 * EAC 升级/迁移会重写 profile patch，用户层不会被清；模型与默认模型放这里更耐久。
 *
 * 约束：
 * - 只写 profile 级 patch（不写 home 级，避免影响 sdk-minimal 等缺插件的 profile）。
 * - 所有写入带标记块，重跑幂等；不覆盖用户已有条目，只追加/替换我们自己的块。
 * - 原子写（tmp→rename）；首次修改前留 .oml-bak。
 */

import { existsSync } from "node:fs";
import { chmod, copyFile, lstat, mkdir, readFile, readdir, readlink, rename, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  credentialConfigured,
  renderDshOverlay,
  stripBlock,
  stripYaml,
  upsertBlock,
  upsertYaml,
  withCredentialRef,
  type DshOverlayInput,
} from "./lib.ts";
import { CHARTER_BEGIN, CHARTER_END, renderPortableCharter } from "../../packages/core/src/prompt/portable.ts";

const CHARTER_MARK = { begin: CHARTER_BEGIN, end: CHARTER_END };
const PET_MARK = { begin: "# EAC:ENTERTAINMENT:BEGIN", end: "# EAC:ENTERTAINMENT:END" };

/** EAC 自带资产插件：页面桌宠与设置分区；其他 profile 无此资产，不写。 */
function petBlock(): string {
  return [
    PET_MARK.begin,
    "# 桌宠：dsh-pet（页面右下角浮动宠物）+ 设置分区（设置 → 桌宠）",
    "- insert:",
    "    - id: pet",
    "      name: 'dsh-pet'",
    "      config:",
    "        size: 260",
    "        position: bottom-right",
    "- insert:",
    "    - id: pet-settings",
    "      name: 'dsh-pet-settings'",
    PET_MARK.end,
  ].join("\n");
}

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(name);
}

const profile = argValue("--profile") ?? "acp";
if (!/^[a-z0-9][a-z0-9-]*$/.test(profile)) {
  console.error(`profile 名非法：${profile}`);
  process.exit(2);
}

const dshHome = process.env.DSH_HOME ?? join(homedir(), ".dsh");
const profileDir = join(dshHome, "profiles", profile);
const patchPath = join(profileDir, "cordis.patch.yml");
const agentsPath = join(dshHome, "AGENTS.md");
const settingsPath = join(dshHome, "settings.yaml");
const credentialsPath = join(dshHome, ".credentials.yaml");
const CREDENTIAL_REF = "NEKO_OLMR_KEY";
const skillsSrcDir = join(import.meta.dir, "..", "omo", "skills");
const skillsRoot = join(dshHome, "skills");

function dshDump(name: string): { out: string | null; err: string } {
  const res = Bun.spawnSync({
    cmd: ["dsh", "--profile", name, "--dump-default-config"],
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  });
  return {
    out: res.exitCode === 0 ? res.stdout.toString() : null,
    err: res.stderr.toString(),
  };
}

function resolveDump(): string | null {
  const direct = dshDump(profile);
  if (direct.out !== null) return direct.out;
  // desktop profile 由 Electron 独占，npm 版 dsh 无法 boot 它。desktop 首次启动时
  // 用 Web 模板的 bundles 初始化，所以条目 id 与 web 一致；这里回退到 web 探测。
  if (profile === "desktop" && direct.err.includes("managed exclusively")) {
    const web = dshDump("web");
    if (web.out !== null) {
      console.log("提示：desktop profile 由 Electron 独占，条目探测改用 web 模板。");
      return web.out;
    }
  }
  console.error(`dsh --dump-default-config 失败（${profile}）：${direct.err.slice(0, 400)}`);
  return null;
}

async function readOr(path: string, fallback: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return fallback;
  }
}

async function backupOnce(path: string): Promise<void> {
  const bak = path + ".oml-bak";
  if (existsSync(path) && !existsSync(bak)) await copyFile(path, bak);
}

async function writeAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = path + ".oml-tmp";
  await writeFile(tmp, content, "utf8");
  await rename(tmp, path);
}

async function omlSkillNames(): Promise<string[]> {
  const entries = await readdir(skillsSrcDir, { withFileTypes: true });
  const names: string[] = [];
  for (const e of entries) {
    if (e.isDirectory() && existsSync(join(skillsSrcDir, e.name, "SKILL.md"))) names.push(e.name);
  }
  return names.sort();
}

interface LinkState {
  name: string;
  link: string;
  ok: boolean;
  note?: string;
}

async function inspectSkillLinks(): Promise<LinkState[]> {
  const out: LinkState[] = [];
  for (const name of await omlSkillNames()) {
    const target = join(skillsSrcDir, name);
    const link = join(skillsRoot, name);
    let st;
    try {
      st = await lstat(link);
    } catch {
      st = undefined;
    }
    if (st === undefined) {
      out.push({ name, link, ok: false, note: "缺失" });
      continue;
    }
    if (!st.isSymbolicLink()) {
      out.push({ name, link, ok: false, note: "已存在非软链条目（用户技能优先，跳过）" });
      continue;
    }
    const cur = await readlink(link);
    out.push(cur === target ? { name, link, ok: true } : { name, link, ok: false, note: `指向 ${cur}` });
  }
  return out;
}

async function syncSkillLinks(): Promise<void> {
  await mkdir(skillsRoot, { recursive: true });
  for (const s of await inspectSkillLinks()) {
    if (s.ok) continue;
    if (s.note === "缺失") {
      await symlink(join(skillsSrcDir, s.name), s.link);
      console.log(`技能软链：${s.link}`);
    } else {
      console.warn(`技能软链跳过：${s.link}（${s.note}）`);
    }
  }
}

async function removeSkillLinks(): Promise<void> {
  for (const s of await inspectSkillLinks()) {
    if (s.ok) {
      await rm(s.link);
      console.log(`已移除技能软链：${s.link}`);
    }
  }
}

function overlayFor(dump: string, withMcp: boolean): DshOverlayInput {
  const has = (id: string): boolean => dump.includes(`id: ${id}`);
  // 部分精简内核（如 EAC 的 web-desktop）基础预设不含 mcp-resources，但插件包在资源根可解析。
  const mcpClient = has("mcp-resources") || withMcp;
  const piAi = has("llm-pi-ai");
  const agentDefaultModel = has("agent-default-model");
  const acpModel = has("acp") ? { provider: "neko-olmr", model: "sensenova-6.8-flash" } : undefined;

  return {
    mcpServers: [
      {
        serverName: "multi-tools",
        command: "/home/miao/.venvs/oxr/bin/python",
        args: [join(homedir(), "Projects", "NekoOLMR", "ocr", "mcp_server.py")],
      },
      { serverName: "codegraph", command: "codegraph", args: ["serve", "--mcp"] },
    ],
    provider: {
      route: "neko-olmr",
      displayName: "NekoOLMR",
      baseURL: "http://127.0.0.1:8100/v1",
      apiKeyEnv: "NEKO_OLMR_KEY",
      defaultInput: ["text", "image"],
      models: [
        {
          id: "sensenova-6.8-flash",
          name: "SenseNova 6.8 Flash",
          contextWindow: 1048576,
          maxTokens: 65536,
          input: ["text", "image"],
        },
        {
          id: "deepseek-flash",
          name: "DeepSeek Flash",
          contextWindow: 1048576,
          maxTokens: 65536,
          input: ["text"],
        },
        {
          id: "agnes-3.0-flash",
          name: "Agnes 3.0 Flash",
          contextWindow: 524288,
          maxTokens: 65536,
          input: ["text", "image"],
        },
        {
          id: "sensenova-6.8-flash-lite",
          name: "SenseNova 6.8 Flash Lite",
          contextWindow: 262144,
          maxTokens: 65536,
          input: ["text"],
        },
      ],
    },
    agentModel: { provider: "neko-olmr", model: "sensenova-6.8-flash" },
    ids: { mcpClient, piAi, agentDefaultModel, ...(acpModel !== undefined ? { acpModel } : {}) },
  };
}


function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** 用户层 settings 里的 provider 段（与 profile patch 同形，但会被 dsh 用户层优先合并）。 */
function settingsProvider(overlay: DshOverlayInput): Record<string, unknown> {
  return {
    displayName: overlay.provider.displayName,
    apiKeyEnv: overlay.provider.apiKeyEnv,
    api: "openai-completions",
    baseURL: overlay.provider.baseURL,
    ...(overlay.provider.defaultInput !== undefined ? { defaultInput: overlay.provider.defaultInput } : {}),
    models: overlay.provider.models.map((m) => ({
      id: m.id,
      name: m.name,
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      ...(m.input !== undefined ? { input: m.input } : {}),
    })),
  };
}

function parseSettings(current: string): Record<string, unknown> {
  if (current.trim() === "") return {};
  const parsed: unknown = Bun.YAML.parse(current);
  return asRecord(parsed);
}

function mergeSettings(current: string, overlay: DshOverlayInput): string {
  const doc = parseSettings(current);
  const piAi = asRecord(doc["llm-pi-ai"]);
  const providers = asRecord(piAi.providers);
  providers[overlay.provider.route] = settingsProvider(overlay);
  doc["llm-pi-ai"] = { ...piAi, providers };
  if (overlay.agentModel !== undefined) {
    doc["agent-default-model"] = { provider: overlay.agentModel.provider, model: overlay.agentModel.model };
  }
  return Bun.YAML.stringify(doc, null, 2);
}

function settingsDrift(current: string, overlay: DshOverlayInput): string[] {
  const doc = parseSettings(current);
  const actual = asRecord(asRecord(doc["llm-pi-ai"]).providers)[overlay.provider.route];
  const drift: string[] = [];
  if (!Bun.deepEquals(actual, settingsProvider(overlay))) drift.push("llm-pi-ai.providers." + overlay.provider.route);
  if (overlay.agentModel !== undefined) {
    const expected = { provider: overlay.agentModel.provider, model: overlay.agentModel.model };
    if (!Bun.deepEquals(doc["agent-default-model"], expected)) drift.push("agent-default-model");
  }
  return drift;
}

function stripSettings(current: string, route: string): string {
  const doc = parseSettings(current);
  const piAi = asRecord(doc["llm-pi-ai"]);
  const providers = asRecord(piAi.providers);
  if (!(route in providers)) return current;
  delete providers[route];
  if (Object.keys(providers).length === 0) delete piAi.providers;
  else piAi.providers = providers;
  if (Object.keys(piAi).length === 0) delete doc["llm-pi-ai"];
  else doc["llm-pi-ai"] = piAi;
  const dm = asRecord(doc["agent-default-model"]);
  if (dm.provider === route) delete doc["agent-default-model"];
  return Bun.YAML.stringify(doc, null, 2);
}

async function ensureCredentialRef(): Promise<"present" | "written"> {
  const current = await readOr(credentialsPath, "");
  if (credentialConfigured(current)) return "present";
  await backupOnce(credentialsPath);
  await writeAtomic(credentialsPath, withCredentialRef(current, process.env[CREDENTIAL_REF] ?? "local"));
  await chmod(credentialsPath, 0o600);
  return "written";
}

function charter(): string {
  return renderPortableCharter({
    worldview: "light",
    constraints: "light",
    hostNotes: [
      "## 宿主说明（dsh）",
      "- 本宿主没有 omo_admin / omo_task / omo_channel；需要检查点或交接时写文件，不要调用不存在的工具。",
      "- 技能用 skill 工具按需加载；MCP 工具名形如 mcp__<server>__<tool>。",
      "- 并行/委派用 dsh 原生的 subagent / agent-team 工具。",
    ].join("\n"),
  });
}

function mergeCharter(current: string): string {
  return upsertBlock(current, charter(), CHARTER_MARK);
}

function stripCharter(current: string): string {
  const out = stripBlock(current, CHARTER_MARK).replace(/\s+$/, "");
  return out === "" ? "" : out + "\n";
}

async function main(): Promise<void> {
  const dump = resolveDump();
  if (dump === null) process.exit(2);

  const overlay = overlayFor(dump, hasFlag("--with-mcp"));
  const overlayBlock = renderDshOverlay(overlay);
  const withPet = profile === "web-desktop" && hasFlag("--with-pet");
  const patchCurrent = await readOr(patchPath, "# OML dsh profile patch\n[]\n");
  const agentsCurrent = await readOr(agentsPath, "");
  // EAC 会重写 web-desktop 的 patch；用户层 settings.yaml 不会被清，模型/默认模型双写。
  const withSettings = profile === "web-desktop";
  const settingsCurrent = withSettings ? await readOr(settingsPath, "") : "";
  const credentialsCurrent = await readOr(credentialsPath, "");

  if (hasFlag("--check")) {
    const expectedPatchBase = upsertYaml(patchCurrent, overlayBlock);
    const expectedPatch = withPet ? upsertBlock(expectedPatchBase, petBlock(), PET_MARK) : expectedPatchBase;
    const expectedAgents = mergeCharter(agentsCurrent);
    const patchOk = expectedPatch === patchCurrent;
    const agentsOk = expectedAgents === agentsCurrent;
    const links = await inspectSkillLinks();
    const linksOk = links.every((l) => l.ok);
    console.log(`profile: ${profile}`);
    console.log(`patch : ${patchOk ? "一致" : "漂移"}  ${patchPath}`);
    console.log(`AGENTS: ${agentsOk ? "一致" : "漂移"}  ${agentsPath}`);
    console.log(`技能  : ${linksOk ? "一致" : "漂移"}  ${skillsRoot}（${links.length} 个）`);
    for (const l of links) if (!l.ok) console.log(`  漂移：${l.name} — ${l.note ?? "未知"}`);
    const sDrift = withSettings ? settingsDrift(settingsCurrent, overlay) : [];
    if (withSettings) {
      console.log(`settings: ${sDrift.length === 0 ? "一致" : "漂移"}  ${settingsPath}`);
      for (const d of sDrift) console.log(`  漂移：${d}`);
    }
    const credOk = credentialConfigured(credentialsCurrent);
    console.log(`凭据  : ${credOk ? "已配置" : "缺失"}  ${credentialsPath}（${CREDENTIAL_REF}）`);
    if (!patchOk || !agentsOk || !linksOk || sDrift.length > 0 || !credOk) process.exit(1);
    return;
  }

  if (hasFlag("--revert")) {
    await backupOnce(patchPath);
    await backupOnce(agentsPath);
    const stripped = stripYaml(patchCurrent);
    await writeAtomic(patchPath, withPet ? stripBlock(stripped, PET_MARK) : stripped);
    await writeAtomic(agentsPath, stripCharter(agentsCurrent));
    if (withSettings) {
      await backupOnce(settingsPath);
      await writeAtomic(settingsPath, stripSettings(settingsCurrent, overlay.provider.route));
      console.log(`已移除 OML settings 段：${settingsPath}`);
    }
    await removeSkillLinks();
    console.log(`已移除 OML 块：${patchPath}`);
    console.log(`已移除 OML 块：${agentsPath}`);
    return;
  }

  await backupOnce(patchPath);
  await backupOnce(agentsPath);
  const nextPatch = upsertYaml(patchCurrent, overlayBlock);
  await writeAtomic(patchPath, withPet ? upsertBlock(nextPatch, petBlock(), PET_MARK) : nextPatch);
  await writeAtomic(agentsPath, mergeCharter(agentsCurrent));
  if (withSettings) {
    await backupOnce(settingsPath);
    await writeAtomic(settingsPath, mergeSettings(settingsCurrent, overlay));
  }
  await syncSkillLinks();
  const credential = await ensureCredentialRef();

  console.log(`profile: ${profile}`);
  console.log(`已写入：${patchPath}`);
  console.log(`已写入：${agentsPath}`);
  if (withSettings) console.log(`已写入用户层：${settingsPath}`);
  console.log(`凭据：${credential === "written" ? "已写入" : "已存在"} ${credentialsPath}（${CREDENTIAL_REF}）`);
  console.log(`已写入技能软链：${skillsRoot}`);
  console.log("条目：" + [
    "skills",
    overlay.ids.mcpClient ? "mcp" : null,
    overlay.ids.piAi ? "provider" : null,
    overlay.ids.agentDefaultModel ? "default-model" : null,
    overlay.ids.acpModel !== undefined ? "acp-model" : null,
    withPet ? "pet" : null,
  ].filter((x) => x !== null).join(" / "));
  console.log(`校验：dsh --profile ${profile} --dump-config | grep -A3 'id: llm-pi-ai'`);
}

await main();
