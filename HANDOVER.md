# 交接文档 · RoundTable 插件

> **给下一个对话/接手者的入口**：先读 [docs/SPECIAL-POINTERS.md](docs/SPECIAL-POINTERS.md)（权威现状 / 文件地图 / 命令 / 红线）与仓库根 [AGENTS.md](AGENTS.md)；本文件保留历史演进与坑位记录，带版本号的小节是历史存档。
>
> 最后更新：2027-01-01 · 插件版本 `1.0.0-rc.22` · 宿主基线 `DeepSeek Harness 0.4.0-rc.2`
> 源码目录：`F:\AI\DSH\1changyong\maintenance\dsh-plugin-roundtable-main`（origin: `github.com/9931666/dsh-plugin-roundtable`）

---

## 0. 一句话现状（2027-01-01，rc.22）

- 当前版本 **`1.0.0-rc.22`**，宿主基线 **`DeepSeek Harness 0.4.0-rc.2`**；在 rc.21（v2 计划 M1–M7）之上完成保存链路修复与界面打磨：任务分配偏好规则即时保存、角色/路由/阵容统一串行写入、底部保存使用最新 ref、左侧会议设置面板复用全部圆桌设置、槽位冲突防护、彩色包图标与六球侧栏图标，功能与门禁全绿。
- 验证：双端 `tsc --noEmit` 通过；**368/368** 测试（Windows 沙箱下工具库子进程测试需完整权限，否则 `spawn EPERM`）；生产构建（`lib/index.js` + `lib/client.js` + 声明文件）；compatibility **45/45**；`verify-package --strict` **22/22**；本地 `npm pack` 已生成。
- git：rc.20 基线 `d440d30` → M1 `656e021` → M2 `943bfc3` → M3 `86fcaf2` → M4 `012f885` → M5 `ed45822` → M6 `e1b0faf` → M7 `2112939` → 追加 UI/图标/保存修复提交（以 `git log` 为准）；tag `v1.0.0-rc.22` 指向 rc.22 最终提交。
- 发布状态：**未 push、未 npm publish**（按用户要求由用户自行推送/发布）；本地 tag 已打。
- 权威细节：`docs/SPECIAL-POINTERS.md`、`roundtable-upgrade-plan-v2.md`、`release-notes/v1.0.0-rc.22.md`、`docs/TOOL-ADAPTER-SPEC.md`、`docs/KB-INDEX-TEMPLATE.md`。

> ⚠️ **历史存档说明**：从 §0.3 到 §0.6 及更早的内容写于 rc.16–rc.19 / 宿主 0.3.0-rc.4 时代，其中旧版本号、旧路径和“尚未发布”等表述都不再是现状；需要历史决策与坑位时再读。当前入口以本节与 SPECIAL-POINTERS 为准。

---

## 0.3 rc.16 做了什么（2026-12-18）：适配 DSH 0.3.0-rc.4

> 后续：rc.17 已把这里的「rc.16 之后待办」逐条整改，见下方「0.4 rc.17」。

宿主升级到 **0.3.0-rc.4** 后，本插件因 peer 区间 `^0.2.2-rc.5` 被启动时拒绝（`skipping profile bundle`）。
本版只做**版本适配**，无新功能。

> ⚠️ **重要事故（rc.16 提交）**：`c8ed95e` 把残留目录 `nm-trash-b/`（51 个旧 node_modules 文件）
> 一起提交并 push 到了 `origin/main`。必须在自有终端做一次历史清理，见 §「git 历史清理」。
> 之后的提交/推送**不要 `git add -A`**（该目录不会再被跟踪，但 `git status` 会一直提示 untracked）。

| 层 | 改动 |
| --- | --- |
| 声明 | `compatibility.json` / `package.json` / `src/version.ts` 基线 → `0.3.0-rc.4`；17 个 `@deepseek-ai/dsh-*` devDeps → `0.3.0-rc.4`；peer → `^0.3.0-rc.4`；`cordis`→`4.2.1`、`schemastery`→`3.20.1`；`engines.node` → `^24.22.3 \|\| >=26.13.1`；重建 `pnpm-lock.yaml` |
| 运行时 API | `members.ts`：`prepareContinuable()` 检查改为也认 `continuable === true`；删 `subagents.list()`；`interruptByParent` → 优先 `interruptByUser`。`node-events.ts`：`listChildren` → `listDescendants` |
| 客户端 | React 18 → **19.3.1**（依赖 + 类型）；13 处 `JSX.Element` → `React.JSX.Element` |
| 验证 | `evaluatePluginCompatibility(manifest,'0.3.0-rc.4')` 旧清单拒 17 项 → 新清单接受；双端 tsc 0 错；220/220 测试；45/45 compat；21/21 verify；release 全绿 |

> **本机环境坑（rc.16 新增）**：
> - 升级依赖必须用 **hoisted** 安装：`pnpm install --no-frozen-lockfile --config.node-linker=hoisted --store-dir <临时可写目录> --package-import-method=copy`（默认 `.pnpm` 符号链接布局会让 Windows 上 Node ESM 解析找不到嵌套传递依赖，报 `ERR_MODULE_NOT_FOUND`）。
> - `node_modules` 被沙箱加了"拒绝删除子项"权限 → 先 `Rename-Item node_modules node_modules.prev` 再重装。
> - 判断兼容性别只靠 `tsc`：用 `dsh-app-boot` 导出的 `evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.4')` 调真实判定做前后对照。

### rc.16 之后待办（已由 rc.17 整改，保留原文作核对）

1. ✅ **`interruptByUser` 语义变化** —— rc.17 已核对 0.3.0-rc.4 宿主实现并修：尊重收据 `accepted`，语义写入 doc，4 项测试覆盖。
2. ✅ **`listDescendants` 返回整棵子树** —— rc.17 已改为只认 `depth === 1` 直接子级（diagnostic 仍保留、旧 `listChildren` 兜底），4 项测试覆盖。
3. ✅ **`ui-slots-anchor.d.ts` 注释过时** —— rc.17 已更新（0.3.0 已发布 ui-slots、真实 SlotRegistry 成员面、owner props 未变）。
4. ◐ **React 19 运行时警告** —— rc.17 全量静态扫描两个插件 `src/client`，已移除 API / 常见警告模式**零命中**；真机浏览器警告仍需人工刷新确认。
5. ⚠️ 本机残留 `nm-trash-b`（且已被误提交并推送，见上）—— 清理见下节。

### git 历史清理（rc.16 误提交的 nm-trash-b/）

`c8ed95e`（v1.0.0-rc.16）把 51 个 `nm-trash-b/` 文件提交并推送到了 GitHub。
在自有终端执行（先确认无人依赖这个 commit 的哈希）：

```powershell
cd F:\AI\DSH\1changyong\dsh-plugin-roundtable
git branch backup-before-cleanup-rc16        # 留一个本地备份分支
git rm -r --cached nm-trash-b                 # 只取消跟踪，不删磁盘
git commit -m "chore: remove accidentally committed nm-trash-b (node_modules residue)"
# 此后 nm-trash-b 不再被跟踪；若要连历史一并清掉（强推需谨慎）：
#   git rebase -i HEAD~2 → 把 c8ed95e 标 edit → git rm -r nm-trash-b → git commit --amend → git rebase --continue → git push --force-with-lease
# 立刻删除磁盘残留（权限允许时）：
Remove-Item nm-trash-b -Recurse -Force
```

> 如果远端还没有收到 `c8ed95e`，重写本地提交再普通 push 即可（无需强推）。
> 如果已经收到（reflog 显示 `update by push`，大概率已收到），只能 `--force-with-lease`；或保留历史、只做上面的 `git rm -r --cached` 新增一个清理提交（更安全，但垃圾文件仍留在历史里）。

---

## 0.4 rc.17 做了什么（2026-12-18）：适配后续整改

| 事项 | 改动 | 关键文件 |
| --- | --- | --- |
| `listDescendants` 深度过滤 | 只认 `depth === 1`；diagnostic 直接子级仍算认识；旧 `listChildren` 兜底 | `src/node-events.ts` |
| `interruptByUser` 收据 | 尊重 `accepted` 收据（`accepted === false` 返回 false）；语义变化写入 doc | `src/members.ts` |
| slot shim 文档 | 0.3.0 已发布 ui-slots、真实 SlotRegistry 成员面、owner props 未变 | `src/client/ui-slots-anchor.d.ts` |
| React 19 静态扫描 | `ReactDOM.render`/`findDOMNode`/`defaultProps`/`propTypes`/无参 `useRef()`/全局 `JSX.Element`/字符串 ref/legacy 生命周期：**零命中** | 扫描脚本 `维护/scan-react19.mjs`（一次性） |
| 回归测试 | 圆桌 +11 项（members 7、node-events 4） | `test/members.test.mjs`、`test/node-events.test.mjs` |

**验证**：`tsc` 双端 0 错误 · 测试 **231/231**（rc.16 为 220）· 产物 `PLUGIN_VERSION = "1.0.0-rc.17"`。

---

## 0.5 rc.18 做了什么（2026-12-19）：全局面板选择器归一 + 界面观感升级

| 事项 | 改动 |
| --- | --- |
| 去掉重复会议选择器 | 全局面板（侧边栏入口）不再渲染标题行会议下拉，左侧列表是唯一选择入口；会话标签页保留下拉 |
| 受控选中态 | `RoundTableView` 以 `controlledMeetingId` / `onMeetingDeleted` 取代 `initialMeetingId`；`RoundTablePanel` 用 `visible` 结算选中，删除成功才本地移除，旧轮询快照因 `deletionEpoch` 作废 |
| 状态如实显示 | `muted` 不再显示为进行中：左列表与标题徽标显示「已闭麦」；标题行状态中文化 |
| 观感升级 | `RoundTablePanel.module.css` 重做头部/清单卡/焦点环；`RoundTableView.module.css` 统一令牌、面版层次、节点/画布/发言排版/断点；`icons.tsx` 新增 folder/refresh/trash |
| 回归 | `test/panel-selection.test.mjs` 15 项契约测试；总测试 246/246；`verify-package --strict` 21/21；`compatibility` 45/45 |

> 现状提醒：npm `next` 上仍是 `1.0.0-rc.17`，本版 rc.18 已升版并生成 `release-notes/v1.0.0-rc.18.md`，**尚未 git commit / push / npm publish**。
> 另：本环境无法启动浏览器截图，亮/暗主题与窄屏观感仍需刷新页面后人工确认一次。

---

## 0.6 rc.19 做了什么（2026-12-19）：信任闭环与决策收口报告

> 这是对代码审查“亮点停留在展示层”的整改，**行为有变更**，未提交 git / 未发布 npm。

| 项 | 改动 | 关键文件 |
| --- | --- | --- |
| 账本权限 | `roundtable_adjudicate` 仅主持人可调用；移除 `adjudged_by` 参数（旧客户端传了也拒绝）；`user` 裁决只能由真实决策卡结算写入 | `src/authority.ts`、`src/tools.ts` |
| 账本只前进 | `adjudicateClaim` 持久化层拒绝覆盖已裁决主张 | `src/state.ts` |
| 多选结算 | 逐选项匹配各主张，不再整段拼串猜；冲突/无指向保持未决 | `src/claim-verdict.ts` |
| 拓扑路由 | 系统通道始终可用；egalitarian 下专家互发需匹配的边（forward 单向 / bidirectional 双向）；统筹/红队仍由主持人中转 | `src/routing.ts`、`src/tools.ts` |
| 活动回合额度 | `usedRounds` 每条落盘发言/消息/代理思考 +1（`beginActivity`），专家互发不可绕过；`meeting.round` 仅作讨论轮次编号 | `src/budget.ts`、`src/tools.ts` |
| 文案诚实化 | 设置卡/界面/状态/导出：“Token 预算” → “发言文本估算额度”；回到“活动回合”口径 | `src/plan.ts`、`src/locales.ts`、`src/tools.ts` |
| 决策收口报告 | `roundtable_export_meeting` 默认 `format="brief"`，写出 `export-brief.md`；`format="full"` 保留 `export.md` 完整档案 | `src/decision-brief.ts`、`src/tools.ts` |
| 证据卡 | 总纲/persona 增 `[证据]/[假设]/[反证]` 约定；报告渲染“证据卡”章节；`evidenceCards` 只认正式发言，不从自述猜 | `src/evidence-card.ts`、`src/decision-brief.ts`、`src/charter.ts`、`src/prompt.ts` |

**验证（rc.19 实测）**：双端 `tsc --noEmit` 0 错 · 测试 **266/266** · compatibility **45/45** · `verify-package --strict` **21/21** · 构建成功（`lib/index.js` ≈256.6 kB 含新模块）。
**运行态**：profile junction 仍指向本仓库；`lib/` 已重建，但**宿主要重启 / 刷新才会加载新的宿主半体**（本轮没有重启宿主）。

**明确未做（后续候选）**：
1. **按需加载低频工具**未启用——宿主 `deferLoading` 只在部分模型路由原生生效，其余会退化为常驻，未逐路由实测前不冒进；
2. 圆桌 `redteam` 与相邻 Crossfire 的评审职责收敛、旧宿主兼容分支清理（属架构后续）；
3. 代理思考仍只返回模板并把任务摘要记入转录，尚未做成“推理 → 参数 → 产物”的可追溯记录。

## 0.7 rc.20 / rc.21 做了什么（2027-01-01）

### rc.20（基线）

- 适配 DeepSeek Harness `0.4.0-rc.2`（workspace 目录、Web 路由鉴权、`agent/request-finish`、`MessageSourceMap` 落点、RPC `error.details`、cordis 4.3）；rc.20 基线提交 `d440d30`，各版发布说明见 `release-notes/v1.0.0-rc.20.md` 与更早文件。

### rc.21（v2 计划 M1–M7）

| 里程碑 | 内容 | 关键落点 |
| --- | --- | --- |
| M1 三栏卡 | 待确认草案、`plan_id`、全局 `shell.overlay` + 侧边栏「会议设置」入口、中/右栏只读、评审不再自动弹、schema v3 | `src/plan-session.ts`、`src/client/SetupCard.tsx` / `SetupOverlay.tsx` / `SetupPanel.tsx`、`src/client/RoundTableView.tsx` |
| M2 工具库 | 自定义/对接适配器（不接 MCP）、manifest + 子进程 JSON、保存/列表/验证 UI、guard、审批、审计、对接提示文档 | `src/tool-library.ts`、`src/tool-policy.ts`、`src/client/ToolLibrarySettings.tsx`、`docs/TOOL-ADAPTER-SPEC.md` |
| M3 方向开关 | `scope=direction/review`、单场与全局开关、关闭时硬拒方向类、强制审批例外 | `src/tools.ts`（`roundtable_request_decision`）、`src/prompt.ts`、`src/preferences.ts` |
| M4 提示词/红队 | 官方只读 + 用户副本、选择器/合成预览、冻结快照、回答格式、红队客观/情绪化 | `src/prompt-assets.ts`、`src/prompt-compose.ts`、`src/client/PromptSettings.tsx`、`prompts/official/` |
| M5 路由偏好 | `routingPreferences` 规则 UI、单场门控的主持人动态提示段、`roundtable_route_expert`（`selectModel` + `routeHistory`） | `src/routing-preferences.ts`、`src/index.ts`（`roundtable:routing`）、`src/client/RoutingPreferencesSettings.tsx`、`src/tools.ts` |
| M6 KB 限额 + 索引提醒 | `roundtable_kb_read`、阈值/信任夹/会议共享计数/审批/`kb-reads.json`、索引检测/模板/`AI-INDEX.md` 草稿、设置卡与知识库面板提醒 | `src/kb-read.ts`、`src/kb-index.ts`、`src/kb-index-template.ts`、`src/client/KbIndexReminder.tsx`、`docs/KB-INDEX-TEMPLATE.md`、`src/rpc.ts`（`roundtable/kb.indexDraft`） |
| M7 文档与发布 | SPECIAL-POINTERS/AGENTS/README/HANDOVER 刷新、rc.21 发布说明、版本号统一升 rc.21、构建/npm 包/tag | `docs/SPECIAL-POINTERS.md`、`README.md`、`README.zh.md`、`release-notes/v1.0.0-rc.21.md`、`package.json`、`src/version.ts` |

**当前边界**：拓扑图工作路线增强暂缓；不接 MCP；不做蓝队/专家四分类；KB 限额只约束 `roundtable_kb_read`、不硬拦 `read/grep/glob/pwsh`；提示词硬约束基线不可取消。完整风险与不变量见 `docs/SPECIAL-POINTERS.md`。


---

## 0.0 rc.14 做了什么（2026-12-13）

| 板块 | 内容 | 关键文件 |
| --- | --- | --- |
| **代理思考可见** | `kind` 此前**没穿过快照边界**，代理思考在界面上与普通发言混排。现穿过（含 `messages`），界面独立呈现（虚竖线/斜体/标签） | `snapshot.ts` / `wire.ts` / `RoundTableView.tsx` |
| **思考路径展开** | 快照 `recent[]` 新增 `full`（原文，**保留换行**）；新增解析器把发言拆成 状态/推理/结论/下一步；右栏可展开 | `src/client/speech.ts` |
| **决策账本面板** | 右栏新增可开关面板（id `ledger`），逐条列未裁决主张 | `RoundTableView.tsx` / `preferences.ts` / `RoundTableSettings.tsx` |
| **端到端回归** | 「kind 穿过边界 / full 保留换行 / 能解析出推理」固化为测试 | `test/snapshot-contract.test.mjs` |

**两个必须记住的坑**（都真实发生过，都只有端到端能抓到）：
1. `compactText()` 会把 `\s+` 压成空格 —— **`full` 绝不能用它**，否则解析器按行认不出任何一段；
2. `[当前状态]` 在解析时必须**只占一行**，否则紧跟其后的推理会被吞进状态段。

**验证**：测试 **220/220** · compatibility **45/45** · verify **21/21** · release 全绿。

---

## 0.1 rc.13 做了什么（2026-12-13）

| 板块 | 内容 | 关键文件 |
| --- | --- | --- |
| **决策账本** | 新模块：主张的类型/拆解/去重/账本渲染 | `src/claims.ts`、`src/claim-verdict.ts` |
| | 存储：`claims.jsonl` + schema v2（恒等迁移） | `src/state.ts` |
| | 工具：`roundtable_claim` / `roundtable_adjudicate`；`request_decision` 加 `claim_ids` 自动结算 | `src/tools.ts` |
| | 自动派生：**在 `recordUtterance` 唯一入口**派生，不可能漏；失败不阻断发言 | `src/tools.ts` |
| | 可见性：`status.open_claims`、拓扑页提醒条、导出独立章节 | `tools.ts` / `RoundTableView.tsx` |
| **发布通道** | 重建 lockfile；把 lock 检查**并入 `compatibility.mjs` 第 6 组**（43→45 项） | `scripts/compatibility.mjs` |
| | `check-lockfile.mjs` 标 `@deprecated`（判定逻辑不再在此） | `scripts/check-lockfile.mjs` |
| **成本认知** | `meetingRealUsage` 补主持人（`captain_total`，**并列不合并**） | `src/token-usage.ts` |
| | 接上死代码 `liveSessionPressure` → `status` 每节点 `context_pressure`，≥80% 给动作指令 | `token-usage.ts` / `tools.ts` |
| **轮询开销** | 通用 `readJsonCached`（stat 失效键）；页面隐藏降频 + 回前台立即补拉；面板补退避 | `state.ts` / `RoundTableView.tsx` / `RoundTablePanel.tsx` |
| **提示词** | charter 加主张标记协议；usage 第 9 条（原 9/10 顺延 10/11）；描述上限 11,200→12,900 | `charter.ts` / `prompt.ts` |

**验证**：`tsc` 双端 0 错误 · 测试 **209/209** · `compatibility` **45/45** · `verify-package` **21/21**。

---

## 0.2 rc.14 做了什么（2026-12-13）

| 板块 | 内容 | 关键文件 |
| --- | --- | --- |
| **代理思考可见** | `kind` 此前**没穿过快照边界**，代理思考在界面上与普通发言混排。现穿过（含 `messages`），界面独立呈现（虚竖线/斜体/标签） | `snapshot.ts` / `wire.ts` / `RoundTableView.tsx` |
| **思考路径展开** | 快照 `recent[]` 新增 `full`（原文，**保留换行**）；新增解析器把发言拆成 状态/推理/结论/下一步；右栏可展开 | `src/client/speech.ts` |
| **决策账本面板** | 右栏新增可开关面板，逐条列未裁决主张 | `RoundTableView.tsx` / `preferences.ts` / `RoundTableSettings.tsx` |
| **端到端回归** | 「kind 穿过边界 / full 保留换行 / 能解析出推理」固化为测试 | `test/snapshot-contract.test.mjs` |

**两个必须记住的坑**（都真实发生过）：
1. `compactText()` 会把 `\s+` 压成空格 —— **`full` 绝不能用它**，否则解析器按行认不出任何一段；
2. `[当前状态]` 在解析时必须**只占一行**，否则紧跟其后的推理会被吞进状态段。

**验证**：测试 **220/220** · compatibility **45/45** · verify **21/21** · release 全绿。

---


## 1. 最近这一轮做了什么（2026-11-15 审查整改）

起因是一次全面只读审查（6 个维度、4 路并行）。整改分三批落地，**没有新增功能**。

### 1.1 发布链路（原来是断的）

| 问题 | 后果 | 修法 |
| --- | --- | --- |
| `pnpm-lock.yaml` 停在 `0.1.5-rc.3` 时代，还残留已删除的 `dsh-settings` | CI 的 `pnpm install --frozen-lockfile` 直接失败 → **官方发布通道是死的**，且四道门禁一个都不报 | 新增 `scripts/check-lockfile.mjs`，挂进 `publish:guard` 第一位 |
| CI `npm publish` 缺 `--tag` | npm 11 起不再按 `-rc.N` 推断渠道，直接失败；或在旧 npm 上把预发布错误推进 `latest` | 按版本后缀显式计算 tag（`-` → next，否则 latest），与 `release.mjs` 一致 |
| `latest` 停在旧版无人提示 | 默认安装与插件市场长期拿到旧版本 | `release.mjs` 增加“latest 停滞”检查（不阻断，只提示 + 给出 `dist-tag add` 命令） |
| 产物级测试硬依赖 `lib/`，干净 clone 上必挂 | 6 个测试红，看着像代码坏了；而 `verify-package` 非 strict 又静默跳过 | 缺 `lib/` 时显式 skip 并写明原因；`verify-package` 记 skip 而非 ok |
| README 版本徽章长期漂移 | 第一眼信息就错 | `verify-package` 新增“徽章 == package.json / compatibility.json”两项检查 |

### 1.2 高优先级缺陷

| 编号 | 问题 | 修法 |
| --- | --- | --- |
| H1 | `create` 是全仓唯一“captain 锁 → meeting 锁”嵌套，无顺序约定 | 抽 `withCaptainMeetingLock()`，把方向钉在一处 |
| H2 | `collect_review` **在会议锁内**串行跑 N 次 LLM（最坏 20 分钟） | 拆三段：持锁取快照 → **锁外**调 LLM → 持锁合并 |
| H3 | 观点拆分两层 `catch {}` 全静默 | 记日志 + `splitFailures` 计数并在输出显示 |
| H4 | 导出物“真实用量”把“没测到”渲染成 0，且不含主持人 | 三态（不可测 / 覆盖 N/M 位专家 / 不含主持人） |
| H5 | `kb.list` 缺 `requireActive`，其余 5 个变更端点都有 | 补齐（根因是“闸门靠每个 case 手抄”，见 §5 的 H9） |
| H6 | 快照 `viewpoints` 类型只声明 5 字段、实现写 13 个，`tsc` 不报错 | 补全，多写少写都编译失败 |
| H7 | `subagent/end` 回调里两行在 try 外 + `void` → **unhandled rejection 会杀进程** | 移进 try，回调补 `.catch` |
| H8 | 反馈条关掉后 1s 内被重新打开 | 加 `feedbackAutoShown` ref，一会议只弹一次 |

### 1.3 中/低优先级

| 编号 | 问题 | 修法 |
| --- | --- | --- |
| M1 | 切会话后选中回落到**别的对话的会议**，删除按钮直接作用于它 | 监听 `sessionId` 变化清空选中 |
| M2 | 错误原因被 `catch {}` 吞光，失败条 render 在 `return` 之后**永不显示** | 保留并显示原因 + 退避 5s/15s |
| M3 | 全局面板“2s 全量 + 1s 全量”双轮询 | 面板单点轮询，`providedMeetings` 下传 |
| M4 | `as` 强转枚举，非法 `kind` 进 transcript 后被网关**静默丢弃** | `normalizeUtteranceKind` / `normalizeEdgeDirection` |
| M5 | 设置页三个写入口整份提交，并发互相覆盖 | 串行写队列 + `prefsRef` 单一基准 |
| M7 | `kb.path.set` 用 `join` 不折叠 `..`；错误回显服务端绝对路径 | 改 `resolve()`；错误只回显用户输入。**绝对路径仍允许**（产品决定） |
| M8 | RPC 靠“遍历工作区猜归属”，与工具的 `session.cwd` 是两套 → 同名会议改错对象 | 前端回传 `workspace`，服务端只认它 |
| M9 | 评审弹窗 15 处 `meeting.review!` | 局部别名收窄，断言清零 |
| M10 | 入口布尔锁插件重载后不复位 → 服务热替换后路由不再注册 | 改存 disposer，服务替换时先撤销再重挂 |
| M12 | 快照内联的 `live ? status : 'ready'` 与 `reconcileNodeLiveness` 分叉，死节点永远显示“就绪” | 快照接入 `reconcileNodeLiveness`（含 `missing`） |
| L7 | `set_budget` 收 0/负数/NaN，**`NaN` 会让预算永不熔断** | 校验轮数 ≥1、token ≥1000 |
| M6 | 快照每 1s 对每场会议全量读盘+解析 | `stat(size+mtimeMs)` 缓存。实测 1.5ms → 0.4ms/轮 |

**有意的行为变更**：`test/export.test.mjs` 里“没有真实用量时给 0”这条断言被改成“不可测”——
旧语义正是 H4 要修的错误。改测试是因为**需求变了**，不是为了凑绿。

---

## 2. 当前状态与固定验证流程

### 2.1 基线（2026-11-15 实测，宿主 0.2.2-rc.1）

| 门禁 | 命令 | 当前结果（2026-12-13 实测，宿主 0.2.2-rc.5） |
| --- | --- | --- |
| 类型 | `pnpm typecheck` | **0 错误**（host + client 双端） |
| 测试 | `node --test --test-isolation=none "test/*.test.mjs"` | **209/209** |
| 构建 | `pnpm build` | 通过（`lib/index.js` ≈241 kB / `lib/client.js` ≈705 kB） |
| 矩阵 | `pnpm compatibility` | **45/45**（含两项 lockfile 检查） |
| 产物 | `pnpm verify:package --strict` | **21/21**（含 README 徽章两项） |
| 锁定 | `pnpm guard:lockfile` | ✅ 已转绿（已改为调用 `compatibility.mjs`） |
| 发布 | `pnpm release` | 11 项，0 阻断 |

> **本机环境坑（2026-12 实测）**：
> - PowerShell 禁止 `.ps1` → `pnpm`/`npm` 包装脚本不可用。改用 `cmd /c "pnpm ..."` 或直接
>   `node node_modules/typescript/bin/tsc`、`node node_modules/tsdown/dist/run.mjs`。
> - pnpm store 的 SQLite 打不开（`ERR_SQLITE_ERROR`）→ 加 `--store-dir <临时目录>`。
> - 沙箱拒写 `lib/` → 构建/emitDeclarationOnly 需提权运行。
> - npm 查版本会因缓存目录 EPERM 失败 → 用 `web_fetch` 查 `registry.npmjs.org`。


### 2.2 改完任何东西后的验证顺序

```sh
pnpm typecheck && node --test --test-isolation=none "test/*.test.mjs"
pnpm build          # 改源码必须重建，否则界面跑的还是旧 lib/
pnpm doctor         # 若报混装或 cordis 不同副本，先解决环境再怀疑代码
```

> **宿主半体的改动（`inject` / 事件 / RPC 通道 / script）需要重启 DSH**；
> 浏览器半体重建后刷新页面即可。

> ⚠️ 在 DSH 的文件沙箱里跑 `pnpm build` / `pnpm release` 会被拒（写 `lib/`、写临时目录）。
> 提权运行一次即可；只读门禁（typecheck / test / compatibility / verify）不受影响。

---

## 3. 关键约定（改代码前必读）

1. **`inject` 是加载门禁**。写进去的服务缺一个，整个插件静默不加载（界面直接消失、无报错）。
   可选能力一律走 `ctx.get(...)`。清单在 `src/harness-compat.ts` 的
   `REQUIRED_CAPABILITIES` / `OPTIONAL_CAPABILITIES`，`test/inject.test.mjs` 守着。
2. **改宿主基线时四处一起改**：`compatibility.json.recommendedHost`、
   `package.json.roundtable.hostBaseline`、devDependencies、`src/version.ts.HARNESS_RANGE`。
   `pnpm compatibility` 会验证。
3. **cordis 必须是同一个物理副本**：否则 `declare module` 合并失效，编译期一片
   `Property 'subagents' does not exist on type 'Context'`。这不是 API 破坏，`pnpm doctor` 会告诉你。
4. **锁顺序**：全仓只有 `create` 需要同时持有 captain 锁与 meeting 锁，方向固定为
   `captain → meeting`，由 `withCaptainMeetingLock()` 唯一承载。**别处只取一把锁**；
   新增嵌套必须沿用这个方向，否则进程内单链锁互等 = host 挂死且无法自愈。
5. **锁内不做外呼**：LLM 调用、网络请求、大文件扫描都不能占着会议锁（H2 的教训）。
6. **RPC 闸门**：写入类端点必须 `{ requireActive: true }`；会议级端点建议带上
   前端传回的 `workspace`，否则同名会议跨工作区时会定位错对象（M8）。
7. **偏好不再是宿主的 settings 命名空间**（0.2.0-rc.2 起）。住在
   `src/preferences.ts` → `<DSH_HOME>/roundtable/preferences.json`。
   `prefs.get` / `prefs.set` 是客户端设置页的唯一契约，改动必须两端同步。
8. **数据格式改动有固定动作**：递增 `CURRENT_MEETING_SCHEMA_VERSION` → 在
   `MEETING_MIGRATIONS` 加一条 → 补测试。`meeting.json` 有 schemaVersion 与迁移通道。
   当前是 **2**（rc.13 账本）；1→2 是**恒等迁移**（纯追加形状，老文件不改写）。
9. **产物级测试读 `lib/`**：干净 clone 上没有 `lib/`，这些测试会 skip 并打印原因。
   要强制校验，先 `pnpm build` 再跑，或跑 `publish:guard`（`--strict`）。
10. **账本的三条铁律（改任何相关代码前必读）**：
    - **不编造**：没有 `[核心产出]` 就一条主张都不产；
    - **不替人决定**：读不懂的回答一律留 `open`，`adjudged_by='user'` 只能用于人真的说过的话；
    - **不越界**：主张 ≠ 针锋的缺陷。针锋评"方案哪里站不住"，账本追"结论去哪了"，**不要互相代替**。
    - 主张的在途派生**只在 `recordUtterance` 里**做（唯一入口），并且必须包在 try 里不阻断发言。

---

## 4. 提示词与限定：三层结构

改 AI 行为时先看这一节，别直接改 `persona`。

| 层 | 位置 | 谁看到 | 改它的代价 |
| --- | --- | --- | --- |
| 主持人 usage 段 | `src/prompt.ts::usageSectionText()` | **每个会话、每次请求**（包括不开会时） | 最高。体积极限由 `test/prompt-budget.test.mjs` 断言 |
| 会议总纲 | `src/charter.ts::buildCharter()` | 每位专家 | 中。跟着专家的每次请求付费 |
| 节点 persona | `src/prompt.ts::nodePersona()` | 单个专家 | 低 |
| 工具 description | `src/tools.ts` 各 `defineTool` | 模型按需读 | 低，但**是模型判断"什么时候用"的唯一依据** |
| 专家补充定位 | `MeetingNode.expertPrompt` → persona 段 | 单个专家 | 用户/模型可填，**只放宽专长不放宽红线** |

两条硬规矩：
- 同一条约束**只写一处**。总纲写共同红线，persona 写"你这个节点怎么做"。
- `expertPrompt` 进入 persona 时必须带不可覆盖声明（"只放宽专长，不放宽总纲红线/拍板边界"），
  否则确认卡就成了绕过红线的后门。

---

## 5. 下一步：结构拆分（唯一剩下的大活）

这几处**都能正常工作、都有测试**，拆是为了下一版好改。风险从低到高：

### 5.1 `tools.ts`（2012 行 / 21 个工具）

建议按域拆成 5–6 个模块，**先搬不改逻辑**：

| 新模块 | 内容 |
| --- | --- |
| `tools/lifecycle.ts` | create / plan_meeting / add_node / remove_node / close |
| `tools/topology.ts` | connect / disconnect |
| `tools/speech.ts` | speak / send_message / summarize / proxy_think |
| `tools/status.ts` | status / set_budget / actions_clear |
| `tools/review.ts` | start / collect / finish / export ×2 |
| `tools/render.ts` | renderStatus / renderMeetingMarkdown / renderReviewMarkdown |
| `tools/guard.ts` | **唯一的共享层**：`requireCaptain` + `stateRootOf` + `locate*` + `withCaptainLock` + `withCaptainMeetingLock` + `assertUsablePersisting` + `requireNode` |

那 7 个守卫函数已经是天然抽象层，只是还没被收敛到一个文件。搬完 `tools.ts` 应从 2012 行降到
200 行以内的注册骨架。

### 5.2 `rpc.ts` 的 dispatch（约 350 行 switch）

拆成按域分组的 handler 表，**`requireActive` 变成描述符字段而不是每个 case 里手抄一句**。
H5 的漏项就是这么来的；表结构能让"同域端点要不要闸门"一眼横向比对。

### 5.3 `RoundTableView.tsx`（2044 行）

沿"自包含 UI 块 + 显式 props"拆——props 只有 4 个**并没有膨胀**，膨胀的是 31 个 useState：

| 可拆块 | 行号区间（拆分前） |
| --- | --- |
| 拓扑画布 | `1012-1200` + `1291-1372` |
| 评审弹窗 | `1816-1985` |
| 右栏 Sidebar | `1379-1582`（已按 section 分好，拆解成本最低） |

### 5.4 拆分时的护栏

- 每搬一个模块跑一次 `pnpm typecheck && node --test`；
- 产物级测试（`inject.test.mjs` / `client-entries.test.mjs`）依赖 `lib/`，搬完记得 `pnpm build`；
- **不要在同一个提交里既搬文件又改逻辑**——那样出问题时无法区分是搬家还是改错了。

---

## 6. 已知坑

- **`internal/service` 监听器**（`src/index.ts`）：作用是弥补 `inject` 只含
  tools/subagents/agents/systemPrompt、不含 `webServer`/`workspaceRegistry` ——
  宿主晚挂载 webServer 时靠它补注册。它**不是死代码**，别删。
- **`NODE_ALLOWED_TOOLS`（`members.ts`）在 0.2.2 上走不到**：宿主的 `startActivation` 契约去掉了
  per-child `toolFilter`，专家工具边界退化为 persona 里的文字约束。清单保留给旧宿主与将来的落点。
- **测试假失败**：`node --test ... | Select-Object -Last N` 在 PowerShell 里可能因管道提前关闭
  让退出码变 1。把输出重定向到文件再读。
- **`repair-links.mjs`** 会写 `node_modules/` 并硬编码上游私有路径。它只在"手工接线"的机器上
  有意义，正常 `pnpm install` 的机器不需要。
- **`doctor.mjs` 硬编码作者本机 npx 缓存路径**，非作者机器需显式传参数。
- **prerelease 的 `^`**：`^0.2.0-rc.2` 不覆盖 `0.2.1-rc.2`。跨 minor 升级必须改 peer 区间。

---

## 7. 快速索引

| 想做什么 | 看哪里 |
| --- | --- |
| 了解用户怎么用 | `README.md` |
| 改宿主版本基线 | `compatibility.json` + `src/harness-compat.ts` 文末「宿主契约变更实录」 |
| 改 AI 行为/措辞 | 本文 §4 |
| 改数据格式 | §3 第 8 条 + `src/state.ts` 的 `MEETING_MIGRATIONS` |
| 发布 | `README.md` 的「发布」节 + `pnpm publish:guard` |
| 排查"界面不见了" | §3 第 1 条 + `pnpm doctor` + 浏览器控制台的 `[roundtable]` 日志 |
