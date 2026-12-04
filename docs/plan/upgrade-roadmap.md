# OML 功能升级实施计划（neko roadmap）

> 目标：把已确认缺位的强化设计排成可委派、可验收、可回滚的实施单元。每项都是独立交付物，派子代理执行，主代理（Sisyphus）只验收不全部自己实现。
> 哲学取舍：只做解决真实矛盾的项；每项写明消灭什么矛盾，写不出就不做。反修——star/指标不冒充真理，外部依赖记账。

## 全局约束（所有单元共用）
- 仓库根 `/home/miao/Projects/OML`，TS + Bun，零运行时依赖，禁 any/ts-ignore/空 catch。
- 验收统一：typecheck 干净 + 全量 `bun test` + `bun run check` 8/8 + `bun run manifest` 刷新；改动含文件则 BUDGET.md 记账。
- 提交到 `master`，推 `origin/main`（直连超时用 `env https_proxy=http://127.0.0.1:7890 http_proxy=... git -c http.version=HTTP/1.1 push origin master:main`）。
- 回滚：`git revert <commit>` 或回到该单元前一提交；manifest 重新生成即可。

---

## P0-1 上下文管理重做（对齐 billion-context/ACP 原理，最大项）
消灭的矛盾：OML 的上下文压缩依赖上游 provider/harness 的 ACP（bili proxy 注入），本地没有自主的消息级管理；一旦上游不压缩就没有保护（这正是"删检查点"事故暴露的缺口）。
- 现状证据：V1 存在 `experimental.chat.messages.transform` 钩子（`@opencode-ai/plugin/dist/index.d.ts:258`，签名 `output:{messages:{info:Message;parts:Part[]}[]}`），可改写消息列表；现有压缩在 `packages/core/src/compress/`（区间折叠 store.ts + 工具输出分块 tool-result.ts），但只作用于 system prompt，未作用于消息列表。
- 范围：`packages/core/src/compress/`、`OC/omo/src/host.ts`（新增 messages.transform hook）。不碰：上游 ACP 相关、现有 system.transform。
- 步骤：
  1. 消息锚点：给每轮消息/工具输出分配 `@mN`/`@tN` 锚点 → 验收：单测能从锚点定位原文。
  2. 预算分配：messages 侧独立 token 预算（与现有 prompt 8192 分开记账）→ 验收：超预算触发折叠，BUDGET.md 记账。
  3. 区间替换：messages.transform 内把旧区间替换为折叠占位 + KEEP/REF → 验收：长会话注入后输入 token 下降可测（ab-task 复测）。
  4. 工具输出自动折叠：超阈值工具结果走现有 `foldToolResult` → 验收：大输出被折叠、锚点可展开。
  5. 代码门守卫：gateDiscipline 哨兵钉死该 hook，删除即 check 失败 → 验收：负向测试（删 hook 文本后 check FAIL）。
- 依赖顺序：1→2→3→4→5。
- 风险：messages.transform 在 1.19.3 真机的实际触发时机未验证（可能不触发或触发点与预期不符）。失败信号：真机长会话输入 token 不下降。→ 先做步骤 0 真机探针确认钩子触发再排后续。

## P1-1 团队/嵌套面板标签真实渲染验证（B 路线收尾）
消灭的矛盾：`[队:role]`/`[嵌]` 标签代码与单测已就绪，但本机无 team 实例，没有真机画面证据（上一轮如实标注为未验证）。
- 现状证据：标签逻辑在 `packages/tui-plugins/patch.ts`（`omlTaskTag`，读 `~/.local/state/oml/tasks.json` 3s 缓存）。
- 范围：造一个真实 team（`omo_task action=team` 派 2 成员），用 tmux PTY 打开面板抓屏。不碰：渲染代码本身（除非验证发现 bug）。
- 验收：PTY 截图含 `[队:...]` 与父任务嵌套标签；`omo-admin status` 的 ## 路由 段与该 team 一致。
- 风险：TUI 需重启加载新 bundle；tmux 必须在会话项目目录起、stdout 不重定向（已知踩坑）。

## P1-2 面板历史条目修复窗口可配置
消灭的矛盾：一次性修复硬编码最近 80 条消息（`patch.ts` runSessionScan limit），更老的脏条目（0.00s/空标题）不修复。
- 现状证据：`patch.ts` 注入 `setTimeout(() => runSessionScan(props.sessionId,false,80),1500)`。
- 范围：`packages/tui-plugins/patch.ts`。不碰：bundle 基线。
- 验收：窗口值可经 KV/常量配置，默认 80；patch 幂等、verifyPatch 通过；patch.test 断言更新。

## P2-1 PA write（改写固有会话）execute 接通
消灭的矛盾：PA 队列的 delete 已接通 `client.session.delete`，但"改写固有会话"的 execute 未接（"改写"语义未定义）。
- 现状证据：`packages/core/src/permission/pa.ts` + `OC/omo/src/tools.ts` 的 pa action；TaskClient 已有 `renameSession`（`OC/omo/src/client.ts`）。
- 前置依赖：用户定义"改写"的具体语义（改标题？改内容？改哪些字段？）。**需确认**——未定义前不实现。
- 验收：isAuthorized 复查 + 高价值缺说明拦截，与 delete 同标准。

## P2-2 N≥5 benchmark 均值/标准差
消灭的矛盾：性能声明是单跑（方差大），只有量级意义没有置信区间。
- 现状证据：`bench/ab-task.ts` 已加 `--repeat` + `report.ts`；OML 侧 18/25 已测，OMO 基线不可得（记 N/A）。
- 范围：`bench/`。验收：report 输出 N 次均值±标准差；OMO 基线补齐或明确标注不可得的原因。
- 风险：每轮 ~30min、消耗模型调用额度。

## P2-3 OC2 V2 完整迁移
消灭的矛盾：V1→V2 断层；恒等映射已被真机证伪，client-v2 已修（commit 4c205ac）但完整 Plugin.define 迁移未完成。
- 现状证据：`docs/plan/oc2-v2-plugin.md`、`docs/design/oc2-status.md`；真机 API 是 `ctx.session.*`（create/update/prompt/get/list/remove/interrupt，无 messages/abort/delete）。
- 范围：`OC2/omo/src/`。验收：真机 2.3.0 加载 + 5 hook 注册 + prompt 兜底生效。
- 依赖：P0 与 OC1 稳定后做，避免双线分叉。

## P3-1 EigenFlux stream 常驻交互
- 现状：systemd user 单元已 enable --now、WebSocket connected、`--once` 实测收到 pm_push；但未做常驻实时交互。
- 决策：用户未明确要求，先做探针再定。

## P3-2 视频蒸馏/逆向骨架推到可用
- 现状：第三批只做了 `neko-video-distill`/`neko-reverse` 按需骨架 + 发现指引；外部模型/工具未内置（诚实标注不假装可用）。视频链路（ffmpeg/whisper/yt-dlp）本机齐全。
- 决策：选视频蒸馏落地（链路完整、有本地素材）；需 owner 授权外部模型。

---

## 排序依据（抓主要矛盾）
P0 是当前唯一卡"完全生效"的结构性缺口（上游依赖=命脉交给外部，违反自力更生）；P1 是刚交付功能的收尾确认；P2/P3 是增强。不并行铺开，一次一个单元。

## 待用户拍板
1. P0 是否现在启动？（建议先做步骤 0 真机探针确认 messages.transform 触发时机）
2. P2-1 的"改写"语义定义。
3. P3 两项是否纳入本期。

---

## 缺陷盘点（2026-12-04 质量探测）

来源：t702 momus（4 文件）+ 主代理独立探针（patch.ts）。**已核对再修**，momus 的原始结论有两处被证伪。

### 已修（本轮）
- **P1 后台完成通知永久丢失**：同批最后一个完成者是前台任务/团队根时，后台任务的通知先被 `remaining≠0` 静默、之后无人补发。修法：`HostState.pendingBatch` 记账，任何任务终态只要 `remaining==0` 就补发。
- **P2 `model: ""` 截断路由**：`effectiveModel` 三处只判 `!== undefined`，空串会截断、绕过更具体的 category/agent 配置。已与 `resolveModel` 对齐为「空串=未配置」。
- **P2 热分配键未归一化**：写入按原文存键、删除按另一拼写静默落空。修法：写入用规范 id，删除清掉规范名+全部旧名键。
- **P2 慢兄弟漏出汇总**：批窗口曾用 `now-10min`，25 分钟的兄弟会被漏。改用 TTL（默认 30min）量级。
- **P3 prune 悬空 parentId**：只保护活后代，终态子被保留时父仍可能被删。改为「保护所有被保留任务的所有祖先」。
- **P3 `omlTaskIndex` 读失败连累 linked 数据**：tasks.json 缺失/损坏时整段抛错，已解析出的 status 数据也丢失。加 try/catch 退回旧缓存。
- **P3 注释与代码分层不一致**：`overrides.ts` 头部层次说明改为实际语义（热 default 是 catch-all，不压过更具体的 config agent/category）。

### 证伪（不改）
- 「热 category 覆盖不了 config agent」不成立：override category 在 `overrides.ts` 中先于 config agent 返回，能覆盖。
- 「面板 failed 无前缀」不成立：面板 `entry.status` 是上游词表 done/error/running，不是 OML 的 `failed`；失败走 `error→失败`（PTY 已见「完成」前缀生效）。

### 暂缓（记入本路线图，未修）
- **P3 expire × transition 竞态**：`expire` 把 running 直接置 failed 后，子任务真完成时 `running→done` 被拒，真实结果丢失。修法需改状态机（允许带结果的 failed→done 收尾）或让 expire 只扫父会话已死的任务；影响面小、需设计判断，留待 P0 后。
