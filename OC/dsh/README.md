# OC/dsh —— 让 OML 的强化设计在 dsh 中生效

dsh（DeepSeek Harness）是 Cordis 插件化的编码 agent 宿主。它没有 opencode 的
`omo_admin` / `omo_task` 工具，所以不能照搬 OML 的完整提示；本适配层只移植
**与工具无关**的部分，并把宿主相关的接缝（技能、MCP、模型）配好。

## 做了什么

`bun OC/dsh/apply.ts [--profile acp]` 写两个文件：

1. `$DSH_HOME/profiles/<profile>/cordis.patch.yml`
   - `skill-filesystem`：`customSkillDirs` 加 `OC/omo/skills`（8 个 neko-* 技能）。
   - `mcp-client`（insert）：`multi-tools`、`codegraph` 两个 MCP 服务器。
   - `llm-pi-ai`：`neko-olmr` provider（OpenAI Chat Completions 协议，
     `http://127.0.0.1:8100/v1`，key 走 `NEKO_OLMR_KEY`），模型：
     `sensenova-6.8-flash`（默认，视觉）、`deepseek-flash`、`agnes-3.0-flash`（视觉）、
     `sensenova-6.8-flash-lite`。
   - `agent-default-model` 与 `acp`：默认模型设为 `neko-olmr/sensenova-6.8-flash`。
2. `$DSH_HOME/AGENTS.md`
   - 追加 `<!-- OML:CHARTER:BEGIN -->` 块：世界观（light）+ 工作纪律（light）+
     宿主无关的上下文纪律 + dsh 宿主说明。

所有写入都带标记块，**重跑幂等**，不覆盖用户已有条目；首次修改前留 `.oml-bak`。

## 用法

```bash
export NEKO_OLMR_KEY=local        # 网关 key；本机 NekoOLMR 用 local

bun OC/dsh/apply.ts               # 默认 profile=acp
bun OC/dsh/apply.ts --profile web # 其他 profile（web/headless/sdk）
bun OC/dsh/apply.ts --check       # 只检查是否漂移（CI 用；漂移 exit 1）
bun OC/dsh/apply.ts --revert      # 移除 OML 块，回到用户原配置
```

改完 OML 的章程/纪律后重跑 `apply.ts` 即可同步；`--check` 可放进门禁。

## 已验证（2026-12-05，真机）

- `dsh --profile acp --dump-config`：`skill-filesystem.customSkillDirs`、
  `llm-pi-ai.providers.neko-olmr`、`agent-default-model`、`acp` 均生效；
  MCP insert 条目存在（`mcp-multi-tools` / `mcp-codegraph`）。
- ACP 握手（initialize + session/new + session/prompt）：
  - 模型选择器列出 4 个 `neko-olmr` 模型，当前值 `sensenova-6.8-flash`；
  - 回答自报模型 = SenseNova，且列出全部 8 个 `neko-*` 技能；
  - 上下文里出现 MCP 服务器名 `codegraph`、`multi-tools`；
  - stderr 有 `[CodeGraph] v1.6.7 is available` —— MCP 服务器确实启动了。
- 冒烟后 `--check` 一致，幂等成立。

## 没有移植什么（诚实缺口）

- `omo_task` / `omo_channel` / `omo_admin` / PA 权限队列 / compress 账本 /
  SubAgent 面板：这些是 opencode 插件能力，dsh 没有对应工具。dsh 自带的
  `subagent` / `agent-team` 可覆盖委托与并行，但不共享 OML 的任务账本。
- 视觉路由提示、能力目录、技能索引：dsh 有原生 skill 机制与 MCP 资源工具，
  本轮只接技能目录与 MCP，未注入 OML 的能力目录文本。
- EigenFlux、Context7 的 OML 封装：dsh 侧未接。

## 约束

- 只写 profile 级 patch，不写 `$DSH_HOME/cordis.patch.yml`（home 级会影响
  `sdk-minimal` 等缺 `llm-pi-ai` / `skill-filesystem` 的 profile）。
- 新增条目必须走 `- insert:`；直接写 `- id:` 是覆盖已有条目，dsh 会报
  `patch: entry "..." not found`。
- Cordis 的 config 覆盖是**整块替换**：本块拥有 `llm-pi-ai` 的 providers 配置；
  用户若在 dsh UI 里加 provider，重跑 `apply.ts` 会覆盖回本块内容。
