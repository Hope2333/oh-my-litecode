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
bun OC/dsh/apply.ts --profile web-desktop --with-mcp   # EAC：基础预设无 mcp-resources
bun OC/dsh/apply.ts --profile web-desktop --with-mcp --with-pet  # 同时启用桌宠
```

不想把 key 存进 dsh 凭据文件时，仍可在启动前 `export NEKO_OLMR_KEY=...`；启动环境
优先于凭据文件。NekoOLMR 本机网关用 `local` 即可。

`--with-mcp` 只影响「dump 里没有 `mcp-resources` 条目」的精简内核（典型是 EAC 的
`web-desktop`）：插件包在资源根可解析，但基础预设没挂客户端；显式插入后 MCP 才能用。
默认不加，避免给不支持的 profile 造出无法加载的条目。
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

## EAC Desktop（推荐，已真机验证 2026-12-06）

[EAC-Desktop](https://github.com/Ebony-Vinyl/EAC-Desktop)（揽尽万象，MIT，~4k★）是
基于 dsh 的 Tauri 桌面工作台：随包 Node/dsh 运行时、插件目录与启停、皮肤、DPX
环境、快照/体检/回滚。它比官方 Electron 壳更轻，且插件生态是它的主线，不是“核心壳”。

安装（AUR，重打包上游 Debian 构建）：

```bash
yay -S deepseek-harness-eac-bin   # 5.3.6；Linux 最新版，上游 Windows 更新更快
```

适配要点：

- EAC 5.3.6 内置 dsh **0.1.2-alpha.1**，桌面 profile 名是 **`web-desktop`**；
  Linux 上实际使用宿主 `~/.dsh`（`DSH_HOME=/home/miao/.dsh`），不是 README 描述的
  DPX 隔离目录。
- 首次启动 EAC 会生成 `~/.dsh/profiles/web-desktop`（patch 含 EAC 自己的插件树），
  退出后再写 OML；重跑 apply 幂等，不会覆盖 EAC 条目。
- 基础预设里没有 `mcp-resources` 条目（但有 `@deepseek-ai/dsh-mcp-client` 插件包），
  所以必须加 `--with-mcp`。
- EAC 升级/迁移会重写 `profiles/web-desktop/cordis.patch.yml`（OML 块会被清空）。
  因此 `web-desktop` 的 **模型与默认模型同时写进 `$DSH_HOME/settings.yaml` 用户层**
  （`llm-pi-ai.providers.neko-olmr` + `agent-default-model`），该文件不会被 EAC 重置；
  patch 仍保留一份用于当次启动与 MCP 挂载。

```bash
/usr/bin/dsh-eac-shell            # 首次启动 → 看到界面后完全退出
bun OC/dsh/apply.ts --profile web-desktop --with-mcp --with-pet
bun OC/dsh/apply.ts --profile web-desktop --with-mcp --with-pet --check
/usr/bin/dsh-eac-shell            # 重新打开生效（凭据已写入，无需 export）
```

### 娱乐插件（桌宠）

EAC 自带但默认不挂载的 `dsh-pet`（页面右下角浮动桌宠，28 个手绘动画、可拖拽、
点击互动）与 `dsh-pet-settings`（设置页「桌宠」分区）。`--with-pet` 会在
`cordis.patch.yml` 追加独立的 `EAC:ENTERTAINMENT` 块；它与 OML 块互不覆盖，
`--revert --with-pet` 只移除该块。

已真机验证（2026-12-06）：Web 页面 modulepreload 含 `dsh-pet/client.js`；
headless Chromium 截图右下角出现蓝发女仆桌宠及关闭按钮。桌宠大小/位置可在页面
齿轮面板调整；启用/停用开关在 设置 → 桌宠。另有 `dsh-whale-widget`（余额小鲸鱼）
同为 EAC 自带资产，需要时可照同样方式加一条 insert。

验证证据（2026-12-06）：

- `dsh --profile web-desktop --dump-config`（EAC 自带 node + dsh）含
  `llm-pi-ai.providers.neko-olmr`、`agent-default-model`、`mcp-multi-tools`、
  `mcp-codegraph`；无插件加载错误。
- `dsh --profile headless "只回复两个字母：OK"`（EAC 内置 0.1.2-alpha.1）真实返回
  `OK`，证明 settings 用户层的 provider 路由与默认模型可用。
- 桌宠：页面预加载含 `dsh-pet/client.js`，headless Chromium 渲染确认右下角出现桌宠。
- 真机启动 EAC：dsh 子进程 `DSH_HOME=/home/miao/.dsh`；`NEKO_OLMR_KEY` 由
  `~/.dsh/.credentials.yaml` 的 `refs` 解析（不再依赖 GUI 继承登录 shell 环境）；
  子进程树里实际出现 `mcp_server.py`（multi-tools）与 `codegraph serve --mcp`。
- 8 个 `neko-*` 技能软链在 `~/.dsh/skills`，EAC 自带的 `eac-desktop-tips` 用户技能
  不被覆盖。
- Web UI 正常 `web-ready`，无 page-error（EAC 自身的 `remote.session` 页面告警与
  OML 无关）。

注意：

- GUI 的启动环境不一定继承登录 shell；因此 key 默认存 dsh 凭据文件
  `~/.dsh/.credentials.yaml` 的 `refs.NEKO_OLMR_KEY`（apply 自动补，权限 600）。
  若报 `llm-pi-ai: no credential for provider route "neko-olmr"`，先跑
  `apply.ts --check`；缺凭据就重跑 apply，或通过 Web「模型」页保存 key。
- EAC 升级可能重写 `web-desktop` 的 patch 或迁移 profile；升级后重跑
  `apply.ts --profile web-desktop --with-mcp` 即可（`--check` 会同时检查 patch、
  AGENTS、技能软链与 `settings.yaml` 的用户层段）。
- 若 UI 里模型突然消失：先跑 `--check`；漂移就重跑 apply。EAC 迁移只清 patch，
  settings 用户层通常仍在，重跑后立即恢复。
- 若启动报 `credentials-local: .../.credentials.yaml is readable beyond its owner
  (mode 644)`，执行 `chmod 600 ~/.dsh/.credentials.yaml`（这是 dsh 凭据层的安全检查，
  不是 OML 写入的；EAC 退出码 1、日志在 `~/.config/deepseek-harness-eac/logs/dsh-web.log`）。
- 当前 Linux 包（5.3.6）落后 Windows（6.0.1）。等上游发新 Linux deb 时升级 AUR 包，
  并复跑 `--check`。

## 官方 Desktop（Electron，备选）

`deepseek-harness-desktop`（源码版，0.2.3alpha.4）是官方 Electron 壳；**不要用**
`deepseek-harness-desktop-bin 0.2.0rc.2`（旧、仅核心壳，用户已否决并卸载）。它与
EAC 不冲突，但两者各自带运行时；一般选 EAC 即可。若确需官方版：

- Desktop 独占 `$DSH_HOME/profiles/desktop`，npm 版 `dsh` 拒绝对该 profile
  `--dump-config`；验证时复制 profile 为 `desktop-oml-probe` 绕过名字检查，测完删除。
- 步骤：启动一次 → 完全退出 → `bun OC/dsh/apply.ts --profile desktop` →
  `--check` → 重开。
- 官方 Desktop 的 profile 初始化保留已有 `cordis.patch.yml`；每次升级替换运行时后
  重跑 apply。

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
