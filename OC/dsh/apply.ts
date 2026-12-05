#!/usr/bin/env bun
/**
 * dsh 适配层：把 OML 的章程 / 技能目录 / MCP / 模型 provider 写进 dsh profile。
 *
 * 用法：
 *   bun OC/dsh/apply.ts                 # 默认 profile=acp
 *   bun OC/dsh/apply.ts --profile web
 *   bun OC/dsh/apply.ts --check         # 只检查是否与 OML 生成结果一致
 *   bun OC/dsh/apply.ts --revert        # 移除 OML 写入的标记块
 *
 * 约束：
 * - 只写 profile 级 patch（不写 home 级，避免影响 sdk-minimal 等缺插件的 profile）。
 * - 所有写入带标记块，重跑幂等；不覆盖用户已有条目，只追加/替换我们自己的块。
 * - 原子写（tmp→rename）；首次修改前留 .oml-bak。
 */

import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  renderDshOverlay,
  stripBlock,
  stripYaml,
  upsertBlock,
  upsertYaml,
  type DshOverlayInput,
} from "./lib.ts";
import { CHARTER_BEGIN, CHARTER_END, renderPortableCharter } from "../../packages/core/src/prompt/portable.ts";

const CHARTER_MARK = { begin: CHARTER_BEGIN, end: CHARTER_END };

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

function dshDump(): string | null {
  const res = Bun.spawnSync({
    cmd: ["dsh", "--profile", profile, "--dump-default-config"],
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  });
  if (res.exitCode !== 0) {
    console.error(`dsh --dump-default-config 失败（exit=${res.exitCode}）：${res.stderr.toString().slice(0, 400)}`);
    return null;
  }
  return res.stdout.toString();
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

function overlayFor(dump: string): DshOverlayInput {
  const has = (id: string): boolean => dump.includes(`id: ${id}`);
  const skillFilesystem = has("skill-filesystem");
  const mcpClient = has("mcp-resources");
  const piAi = has("llm-pi-ai");
  const agentDefaultModel = has("agent-default-model");
  const acpModel = has("acp") ? { provider: "neko-olmr", model: "sensenova-6.8-flash" } : undefined;

  return {
    skillDirs: [join(import.meta.dir, "..", "omo", "skills")],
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
    ids: { skillFilesystem, mcpClient, piAi, agentDefaultModel, ...(acpModel !== undefined ? { acpModel } : {}) },
  };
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
  const dump = dshDump();
  if (dump === null) process.exit(2);

  const overlay = overlayFor(dump);
  const overlayBlock = renderDshOverlay(overlay);
  const patchCurrent = await readOr(patchPath, "# OML dsh profile patch\n[]\n");
  const agentsCurrent = await readOr(agentsPath, "");

  if (hasFlag("--check")) {
    const expectedPatch = upsertYaml(patchCurrent, overlayBlock);
    const expectedAgents = mergeCharter(agentsCurrent);
    const patchOk = expectedPatch === patchCurrent;
    const agentsOk = expectedAgents === agentsCurrent;
    console.log(`profile: ${profile}`);
    console.log(`patch : ${patchOk ? "一致" : "漂移"}  ${patchPath}`);
    console.log(`AGENTS: ${agentsOk ? "一致" : "漂移"}  ${agentsPath}`);
    if (!patchOk || !agentsOk) process.exit(1);
    return;
  }

  if (hasFlag("--revert")) {
    await backupOnce(patchPath);
    await backupOnce(agentsPath);
    await writeAtomic(patchPath, stripYaml(patchCurrent));
    await writeAtomic(agentsPath, stripCharter(agentsCurrent));
    console.log(`已移除 OML 块：${patchPath}`);
    console.log(`已移除 OML 块：${agentsPath}`);
    return;
  }

  await backupOnce(patchPath);
  await backupOnce(agentsPath);
  await writeAtomic(patchPath, upsertYaml(patchCurrent, overlayBlock));
  await writeAtomic(agentsPath, mergeCharter(agentsCurrent));

  console.log(`profile: ${profile}`);
  console.log(`已写入：${patchPath}`);
  console.log(`已写入：${agentsPath}`);
  console.log("条目：" + [
    overlay.ids.skillFilesystem ? "skills" : null,
    overlay.ids.mcpClient ? "mcp" : null,
    overlay.ids.piAi ? "provider" : null,
    overlay.ids.agentDefaultModel ? "default-model" : null,
    overlay.ids.acpModel !== undefined ? "acp-model" : null,
  ].filter((x) => x !== null).join(" / "));
  if (process.env.NEKO_OLMR_KEY === undefined) {
    console.log("提示：使用 neko-olmr 前先 export NEKO_OLMR_KEY=local（或你的网关 key）。");
  }
  console.log(`校验：dsh --profile ${profile} --dump-config | grep -A3 'id: llm-pi-ai'`);
}

await main();
