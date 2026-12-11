# OC/dsh —— 让 OML 的强化设计在 dsh 中生效

dsh（DeepSeek Harness）是 Cordis 插件化的编码 agent 宿主。它没有 opencode 的
`omo_admin` / `omo_task` 工具，所以不能照搬 OML 的完整提示；本适配层只移植
**与工具无关**的部分，并把宿主相关的接缝（技能、MCP、模型）配好。

## 做了什么

`bun OC/dsh/apply.ts [--profile acp]` 写三类目标：

1. `$DSH_HOME/profiles/<profile>/cordis.patch.yml`
   - `mcp-client`（insert）：`multi-tools`、`codegraph` 两个 MCP 服务器。
   - `llm-pi-ai`：`neko-olmr` provider（OpenAI Chat Completions 协议，
     `http://127.0.0.1:8100/v1`，key 引用 `NEKO_OLMR_KEY`），模型：
     `sensenova-6.8-flash`（默认，视觉）、`deepseek-flash`、`agnes-3.0-flash`（视觉）、
     `sensenova-6.8-flash-lite`。
   - `agent-default-model` 与 `acp`：默认模型设为 `neko-olmr/sensenova-6.8-flash`。
   - `$DSH_HOME/.credentials.yaml` 的 `refs.NEKO_OLMR_KEY`：apply 发现缺失时自动写入
     （优先启动环境的值，否则 `local`；权限 600）。dsh 的凭据服务按引用解析，
     桌面 GUI 不依赖登录 shell 的 `export`。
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
bun OC/dsh/apply.ts               # 默认 profile=acp；会补 NEKO_OLMR_KEY 凭据 ref
bun OC/dsh/apply.ts --profile web # 其他 profile（web/headless/sdk）
bun OC/dsh/apply.ts --check       # 只检查是否漂移（CI 用；漂移/缺凭据 exit 1）
bun OC/dsh/apply.ts --revert      # 移除 OML 块与技能软链，回到用户原配置
bun OC/dsh/apply.ts --profile desktop --with-mcp   # 官方桌面（当前）
bun OC/dsh/apply.ts --profile desktop --with-mcp --check
```

不想把 key 存进 dsh 凭据文件时，仍可在启动前 `export NEKO_OLMR_KEY=...`；启动环境
优先于凭据文件。NekoOLMR 本机网关用 `local` 即可。

`--with-mcp` 只影响「dump 里没有 `mcp-resources` 条目」的精简内核。官方 desktop 的基础
预设需要显式挂 MCP 客户端；加上后 multi-tools / codegraph 才会启动。默认不加，避免给
不支持的 profile 造出无法加载的条目。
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
- 官方 Desktop 0.2.3alpha.4 的真机验证见下一节（2026-12-12）。

## 官方 Desktop（当前默认，已真机验证 2026-12-12）

`deepseek-harness-desktop`（源码版 0.2.3alpha.4）是官方 Electron 壳；**不要用**旧的
`deepseek-harness-desktop-bin 0.2.0rc.2`（仅核心壳，已否决并卸载），也不再用 EAC。

安装（AUR 源码构建，约 15–25 分钟）：

```bash
yay -S deepseek-harness-desktop   # 或 makepkg -f -e --noconfirm
/usr/bin/deepseek-harness-desktop # 首次启动，看到界面后完全退出
bun OC/dsh/apply.ts --profile desktop --with-mcp
bun OC/dsh/apply.ts --profile desktop --with-mcp --check
/usr/bin/deepseek-harness-desktop # 重新打开
```

要点：

- 官方内核 `deepseek-harness 0.2.3.alpha4-1` 与 desktop 包必须同版本。Desktop 自带
  runtime（Node/Python/Electron），不依赖系统 node。
- Desktop 独占 `$DSH_HOME/profiles/desktop`，npm 版 `dsh` 拒绝对该 profile
  `--dump-config`；`apply.ts` 的 `resolveDump()` 自动回退到 `web` 模板做条目探测。
- 官方 desktop 的 provider/默认模型写在 `profiles/desktop/cordis.patch.yml`；当前
  **不读** `~/.dsh/settings.yaml`（该文件不存在）。apply 对 desktop 写 patch、AGENTS、
  技能软链与凭据 ref，重跑幂等。
- `--with-mcp` 后 `multi-tools` / `codegraph` MCP 子进程真实启动；不加则基础预设
  不挂 MCP 客户端。
- 真机验证（2026-12-12）：桌面 UI 正常；`新会话 → 工作区 tmp → 只回复两个字母：OK`，
  7 秒返回 `OK`，用量 24.1K tok，模型 SenseNova 6.8 Flash；provider、凭据、MCP、
  8 个 `neko-*` 技能均生效。
- 构建坑：系统 `/usr/bin/node` 缺 `libcrypto.so.4`，构建需 PATH 前置 `/usr/local/bin`；
  pnpm 走 npmjs 极慢，需 `DSH_DESKTOP_NPM_REGISTRY=https://registry.npmmirror.com`；
  Node tarball 用 npmmirror，Python standalone 用 `gh-proxy.com`；运行时缓存放到
  `apps/desktop/.desktop-build/downloads`，`makepkg -C` 会清掉，需在解包后重放。
- KWin 阴影规则：新窗口 class 是 `deepseek-ai-dsh-desktop`（resourceName
  `deepseek-harness`），规则需 `wmclasscomplete=false`，`decorationpolicy=shadow`
  才会匹配（KWin 6.8 的 complete 模式会拼成 `name class`，精确匹配必失败）。

### EAC（历史，已卸载）

EAC 5.3.6 内置 dsh 0.1.2-alpha.1，桌面 profile 为 `web-desktop`，曾用
`--with-mcp --with-pet`。2026-12-12 已卸载并切换到官方桌面；旧 `dsh-eac-shell`
窗口规则不再匹配。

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
