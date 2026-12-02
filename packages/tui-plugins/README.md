# OML TUI 插件 fork（A 路线）

用户决策（2026-11-17，走 A）：把 `opencode-subagent-magazine` 与 `opencode-visual-cache`
两个 TUI 侧栏插件 fork 进 OML 仓，纳入维护枝，复活 subagent 树面板 + 完整 session 跳转。
B（OML 自有 TUI 外壳）作为实验分支，A 之后再谈。

## 为什么 fork

- 上游插件的 `subagent_magazine.session_data` 是 2026-11-12 TUI「Session not found」
  幽灵会话残留的源头；隶属判定全靠宿主 `SessionLike.parentID`。
- OML 需要可控的 KV 命名空间 + 可审计的补丁，而不是随 npm 升级漂移的黑盒。

## fork 形态（重要）

仓库 `bundle/tui.js` 是**上游原样 prebuilt bundle**（只读基线，来自本机运行版本）。
`patch.ts` 是纯函数补丁（`patchMagazine` / `patchVisualCache`）。
`sync.ts` 做：`读 bundle/tui.js → apply patch → verify → 回放到每个 live cache 副本 dist/tui.js`。仓库是唯一真源（内部维护分支），宿主缓存只是回放目标。

- **不改** slot `id` / npm 名 → `~/.config/opencode/tui.json` 与宿主 loader 原样认得；
  `third.test.ts` 的名字断言、`third.ts` 的升级命令都不动。
- `.gitignore` 已忽略 `dist/`，故 bundle 放在 `bundle/`（纳入版本控制）。
- 上游升级后需重新 `cp` 一份 bundle 并跑测试调整补丁锚点（`sync.ts --check` 会报锚点漂移）。

## 补丁内容

| 插件 | 变更 |
|---|---|
| magazine | `KV_PREFIX` → `oml_subagent_magazine`；tui 入口注入「仅迁移用户设置、不迁 session_data」块；toast 标 fork；clearedIds / id 原样 |
| visual-cache | `KV_PREFIX`（3 处）+ `.session` key → `oml_cache_panel`；id / API key 逻辑原样 |

仓库基线：magazine **1.7.4** / visual-cache **1.7.5**（本机两个安装副本 `@latest` 与普通目录都是这两个版本）。`sync.ts` 回放到**所有**已安装副本（`<npm>` 与 `<npm>@*`），不再只补一个目录——否则 @latest 会覆盖普通目录，出现「补了却没生效」。
故不做 dbSync 默认关。

## 使用

```bash
bun packages/tui-plugins/sync.ts --check   # 只校验补丁可落地 + 目标当前状态，不写盘
bun packages/tui-plugins/sync.ts            # 应用到 live cache（写前自动备份 .oml-orig）
bun packages/tui-plugins/sync.ts --revert   # 从 .oml-orig 还原上游
```

写盘后需**重启 opencode** 才加载新 bundle。TUI 真实渲染本机无 TTY 无法自动验证，
需用户目视确认：侧栏出现 subagent 树 + cache 面板，且标题带隶属链（`omo t1←t5 · ...`，U1 已做）。

## 面板显示规则（OML fork）

- **标题**：有会话标题时原样（OML 生成 `exp t64` / `gen t70←t64` / `tsk t5`）；标题为空时不再显示裸 agent 名，改为 `前缀 + 会话尾 4 位`（`omlDisplayTitle`）。
- **时长**：只有真实起止（≥2s）才显示。上游对「扫描补出的完成条目」用 `now` 同时填 `startedAt/endedAt`，会显示 0.0Xs 假时长——已改为不显示。
- **KV 隔离**：`oml_subagent_magazine` / `oml_cache_panel` 新前缀，旧 `*.session_data` 永不读取（幽灵会话修复）；只迁移用户偏好设置。

## 全局多语言 / 本地化

两个面板都是 OML 自维护分支，内置 **zh / en / ja / ko** 四语言。语言解析优先级：

1. 插件自己的 KV 覆盖（`oml_subagent_magazine.lang` / `oml_cache_panel.lang`，由**唯一的全局命令 `OML: Language`** 同时写入两个面板）
2. `~/.config/opencode/oml.json` 的 `language`（CLI `omo settings` 改一处，两个面板同时跟随；支持 `en-US` 这类带地区的值，取主语言）
3. 系统 `Intl` locale
4. 兜底 `en`

helper 用 `process.getBuiltinModule("node:fs")` 读配置，不新增顶层 import；配置缺失/损坏静默回退，不影响面板启动。

## 能改内置面板吗？能力边界与兼容

**不能替换内置面板本体。** 宿主只开放具名 slot 扩展点（`@opencode-ai/plugin/dist/tui.d.ts` 的 `TuiHostSlotMap`）：

| slot | 用途 |
|---|---|
| `app` / `app_bottom` | 全局覆盖层（顶/底） |
| `home_logo` / `home_prompt` / `home_prompt_right` / `home_bottom` / `home_footer` | 首页各区域 |
| `session_prompt` / `session_prompt_right` | 输入框上方/右侧 |
| `sidebar_title` / `sidebar_content` / `sidebar_footer` | 会话侧栏（magazine/visual-cache 面板挂在 `sidebar_content`） |

想放更多显示内容，走公开 API：

- `api.route.register()`：注册整页自有面板（不挤占内置页面，`navigate` 进入）
- `api.keymap.registerLayer()`：加带修饰键的快捷键层（不抢裸键）
- `api.ui.dialog` / `DialogSelect` / `toast`：弹窗与提示
- `api.theme` / `renderer`：主题色与宽度，禁止硬编码颜色

**与其他 UI 插件兼容的硬规则**（OML fork 遵守，也建议新插件遵守）：

1. 只碰公开 slot/API，不 monkey-patch 宿主内部对象；
2. KV 前缀、命令 id、路由名全部命名空间化（`oml_*` / `oml.*`），不占用通用名；
3. 不抢裸键；快捷键必须带修饰键或走 keymap layer；
4. 主题色走 `ctx.theme`，宽度按 `renderer` 自适应，窄屏可折叠；
5. slot 顺序留空档（magazine 60），面板可关、失败降级不影响其它插件；
6. 不写别的插件的 KV（语言只读 `oml.json`，不反向改）。
