# OC/dsh —— 让 OML 的强化设计在 dsh 中生效

dsh（DeepSeek Harness）是 Cordis 插件化的编码 agent 宿主。它没有 opencode 的
`omo_admin` / `omo_task` 工具，所以不能照搬 OML 的完整提示；本适配层只移植
**与工具无关**的部分，并把宿主相关的接缝（技能、MCP、模型）配好。

## 做了什么

`bun OC/dsh/apply.ts [--profile acp]` 写三类目标：

1. `$DSH_HOME/profiles/<profile>/cordis.patch.yml`
   - `mcp-client`（insert）：`multi-tools`、`codegraph` 两个 MCP 服务器。
   - `llm-pi-ai`：`neko-olmr` provider（OpenAI Chat Completions 协议，
     `http://127.0.0.1:8100/v1`，key 走 `NEKO_OLMR_KEY`），模型：
     `sensenova-6.8-flash`（默认，视觉）、`deepseek-flash`、`agnes-3.0-flash`（视觉）、
     `sensenova-6.8-flash-lite`。
   - `agent-default-model` 与 `acp`：默认模型设为 `neko-olmr/sensenova-6.8-flash`。
2. `$DSH_HOME/AGENTS.md`
   - 追加 `<!-- OML:CHARTER:BEGIN -->` 块：世界观（light）+ 工作纪律（light）+
     宿主无关的上下文纪律 + dsh 宿主说明。
3. `$DSH_HOME/skills/<neko-*>` 软链
   - 指向 `OC/omo/skills` 下的 8 个技能目录。

**为什么技能走软链而不是 `customSkillDirs`**：dsh 的 `skill-filesystem` 在
`web` / `desktop` profile 顶层是 `disabled: true`，agent 会话由预设条目
（agent-preset）提供技能，而预设只扫默认根（`<dshHome>/skills` 等），不继承
profile 级的 `customSkillDirs`。把技能软链进用户根后，`acp` / `web` / `headless`
/ `sdk` / `desktop` 都能看到，且不会在 ACP 里出现两份。

所有写入都带标记块，**重跑幂等**，不覆盖用户已有条目；首次修改前留 `.oml-bak`。
已存在的同名非软链技能（用户技能）不会被覆盖。

## 用法

```bash
export NEKO_OLMR_KEY=local        # 网关 key；本机 NekoOLMR 用 local

bun OC/dsh/apply.ts               # 默认 profile=acp
bun OC/dsh/apply.ts --profile web # 其他 profile（web/headless/sdk）
bun OC/dsh/apply.ts --check       # 只检查是否漂移（CI 用；漂移 exit 1）
bun OC/dsh/apply.ts --revert      # 移除 OML 块与技能软链，回到用户原配置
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
- 技能改走 `$DSH_HOME/skills` 软链后复验：ACP 与 `dsh headless` 都列出全部 8 个
  `neko-*` 技能（2026-12-05）。
- Desktop（`deepseek-harness-desktop-bin` 0.2.0rc.2）：启动一次成功初始化
  `~/.dsh/profiles/desktop` 并保留我们的 patch；用副本 profile 绕过 Electron
  独占后 `--dump-config` 确认 `llm-pi-ai.providers.neko-olmr`、
  `agent-default-model`、`mcp-multi-tools`、`mcp-codegraph` 均生效。Desktop 自带
  CLI 也拒绝 `--dump-config`（profile 名硬检查），故条目级验证只能走副本 profile。

## Desktop 版（Electron）

Desktop 是 Electron 壳 + 打包好的 dsh Web 运行时，**独占** `$DSH_HOME/profiles/desktop`，
npm 版 `dsh` 不能 boot 该 profile。适配步骤：

```bash
# 1. 装 AUR 包（二选一）
#    deepseek-harness-desktop-bin（0.2.0rc.2，预构建 .deb 重打包）
#    deepseek-harness-desktop（0.2.3alpha.2，源码构建 15–25 分钟）
# 2. 启动一次 Desktop，让它初始化 profile；然后完全退出
# 3. 写适配（--profile desktop 会自动回退到 web 模板探测条目 id）
export NEKO_OLMR_KEY=local
bun OC/dsh/apply.ts --profile desktop
bun OC/dsh/apply.ts --profile desktop --check
# 4. 重新打开 Desktop 生效
```

注意：

- Desktop 的 GUI 启动只继承**登录 shell** 的环境，不读当前终端。把
  `export NEKO_OLMR_KEY=local` 写进 `~/.zshrc`（或 `~/.profile`），否则 provider
  拿不到 key。
- Desktop 的 profile 初始化会保留已存在的 `cordis.patch.yml`，所以先写 patch
  也可以；但**首次启动前**无法验证条目，`--check` 只验证文件内容一致。
- 技能软链必须在 Desktop 退出时写（运行中改 `~/.dsh/skills` 也能被 watcher 发现，
  但稳妥起见退出后改）。
- Desktop 用 `app.asar` 里的 dsh 运行时，不读 `/usr/lib/node_modules`；升级
  Desktop 会整体替换运行时，重跑 `apply.ts` 即可（幂等）。
- Desktop 安装的 CLI（`/opt/DeepSeek Harness/resources/runtime/cli/bin/dsh`）
  可在 Desktop 退出时管理该 profile；npm 版 `dsh` 会拒绝。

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
