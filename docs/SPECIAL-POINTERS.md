# 圆桌会议插件 · 特殊指向文档（给下一轮 AI）

> **最后更新**：2027-01-01
> **适用**：当前工作副本 **`1.0.0-rc.22`**（宿主 `DeepSeek Harness 0.4.0-rc.2`）。v2 升级计划 M1–M7 已全部完成；rc.22 是保存链路修复与界面打磨版。
> **用法**：**先读本文件；需要设计背景时再按功能查升级计划 v2；只在需要时打开具体源码。不要整仓通读。**
> **进度**：rc.21 的 **M1–M7 全部完成**（M1：待确认草案/三栏设置卡/浮层/`plan_id`/schema v3/评审不再自动弹；M2：工具库/子进程协议/guard/审批/审计/工具选择 UI；M3：方向决策开关/`scope` 区分/硬拦截/提示词；M4：官方/用户提示词资产、选择器/预览、合成与冻结、回答格式、红队风格；M5：`routingPreferences` 偏好/设置页规则 UI、单场开关门控的主持人动态提示段、`roundtable_route_expert`；M6：`roundtable_kb_read` 限额/审批/持久化 + 索引检测/模板/`AI-INDEX.md` 草稿与设置卡/知识库面板提醒；M7：SPECIAL-POINTERS/AGENTS/README/HANDOVER/发布说明、版本统一升 `rc.21`、构建/npm 包/tag）。**rc.22** 在 rc.21 之上修复保存链路并打磨 UI。本版发布说明见 `release-notes/v1.0.0-rc.22.md`。

---

## 0. 现在是什么状态（先记住）

- **源码目录**：`F:\AI\DSH\1changyong\maintenance\dsh-plugin-roundtable-main`
- **本机 profile**：`F:\AI\.DSH\home\profiles\web`；其 `node_modules\@y9931666\dsh-plugin-roundtable` 是指向上述源码目录的 junction。
- **当前版本号**：**`1.0.0-rc.22`**（`package.json` 与 `src/version.ts` 同步）；宿主基线 `0.4.0-rc.2`；**368/368 测试通过**；本地构建、compatibility 45/45、verify-package --strict 22/22、本地 npm 包已就绪。2027-01-01 追加 UI：左侧「会议设置」面板底部复用圆桌基础设置（与设置页同一 `RoundTableSettings`），设置页入口开关改名为「在左侧显示「会议设置」」（沿用 `setupEntryEnabled`）；面板内设置宽版铺满，UI 槽位注册加冲突隔离（占用时成对换后缀、单席位失败不拖垮 `apply`）。修复：任务分配偏好的规则新增/编辑/启停/删除改为即时保存（之前只点「保存规则」不落库，必须再点页面底部保存）；保存链路审计把阵容预设也改走串行偏好队列、底部保存改用 ref 最新值，避免互相覆盖。
- **插件图标**：仓库根 `icon.png` 保留用户原 GPT 生成的彩色围桌图（512×512 透明 PNG，158 KB，≤256 KiB）；`package.json` 的 `icon`、`exports["./icon"]`、`files` 均已登记。**左侧导航「圆桌会议」入口**的图标在 `src/client/icons.tsx` 的 `RoundTableSidebarIcon`：六个实心圆球等距围成一圈（16×16 网格，圆心半径 5、球半径 1.9，`currentColor` 跟随主题），与包图标分开维护；「会议设置」入口仍用滑杆图标。**注意**：插件管理器在进程内缓存包元数据/图标，外部修改 `package.json`/图标后，页面上的「刷新」不会重读——需重启 DSH（或完成一次插件管理操作）后再刷新插件页。
- **git**：源码目录已 `git init`，rc.20 基线提交为 `d440d30`；M1 `656e021`；M2 `943bfc3`；M3 `86fcaf2`；M4 `012f885`；M5 `ed45822`；M6 `e1b0faf`；M7 `2112939`；rc.21 后续 UI/保存修复提交（以 `git log` 为准）；本地 tag `v1.0.0-rc.22`（以 `git log`/`git tag` 为准）。**未 push、未 npm publish**。
- **升级计划（已完成记录）**：`F:\AI\DSH\1changyong\maintenance\roundtable-upgrade-plan-v2.md`。v2 是 rc.21 的权威设计记录；旧计划 `F:\AI\DSH\TreeRouteKB\xing\roundtable-upgrade-plan.md` 只作历史参考。
- **旧计划已过时**：它写的是 rc.19 / 宿主 0.3.0-rc.4，且“落款”列表自相矛盾；不要按旧计划判断当前版本或已定事项。
- **HANDOVER.md**：顶部已刷新到 rc.22 并指向本文件；§0.3 起是 rc.16–rc.19 历史存档，只可参考其中的不变量、锁顺序、账本铁律、环境坑，版本号/文件状态以本文件、`package.json`、`src/version.ts` 为准。
- **工作目录改名已完成**：原 `...\1changyong\维护` → `...\1changyong\maintenance`；profile junction、`package.json`、`pnpm-lock.yaml` 已改指向新路径。
  - 旧中文路径 `...\1changyong\维护` 可能被后台进程反复重建为**空目录壳**（无文件），不是源码，也不要从那里读文件；真实内容只在 `maintenance` 下。
- 用户之前明确要求：**直接改当前目录**、**只保证当前宿主 0.4.0-rc.2**、**版本升到 rc.21**、**本地可用后准备 git 和 npm 交付物，由用户自己推送/发布**。不要 push，不要 npm publish。

---

## 1. 最省上下文的读法

### 1.1 如果你是来接手的（rc.21 已完成）

1. 读本文件（你正在读）；需要设计背景时再读 `F:\AI\DSH\1changyong\maintenance\roundtable-upgrade-plan-v2.md`（rc.21 已完成的设计记录，按里程碑章节查即可）。
2. 根据当前任务定位到下面 §2 的少量文件；**先用 grep 找标识符，再读对应片段**。
3. 改代码前确认用户意图；每次改完按 §5 跑 typecheck → 测试 → 构建 → compatibility → verify-package，并同步本文件。
4. 交付状态：版本已升 `1.0.0-rc.22`；本地 commit/tag 与 npm 包已就绪；**不要 push、不要 npm publish**，除非用户明确要求。

### 1.2 不要默认通读的东西

| 文件 | 大小/行数 | 为什么不整读 |
|---|---|---|
| `src/tools.ts` | 约 132 KB，20+ 个工具 | 按工具名 grep，读那一个 `defineTool({...})` 块即可 |
| `src/client/RoundTableView.tsx` | 约 2324 行 | 拓扑画布 + 评审弹窗 + 知识库 + 反馈都在这；按需读片段 |
| `src/client/RoundTableSettings.tsx` | 约 1000 行 | 偏好/预设/阵容设置；按字段/函数名 grep |
| `src/client/RoundTableView.module.css` | 大 | 只在改样式时查选择器 |
| `src/client/brand-logos.generated.ts` | 约 424 KB | 生成的品牌 logo，别读 |
| `HANDOVER.md` | 约 28 KB | 内容陈旧；只看 §3-4、§6 的坑 |
| `lib/`、`node_modules/`、`.pnpm-store*` | — | 构建产物/依赖，别读 |

---

## 2. 功能 → 文件速查表

| 想改什么 | 先看哪里 |
|---|---|
| 宿主插件入口、inject、web 路由装配 | `src/index.ts`、`src/harness-compat.ts` |
| 所有 `roundtable_*` 工具的定义 | `src/tools.ts`（grep `name: 'roundtable_`） |
| 开会前设置卡（当前实现） | `src/plan.ts`、`src/tools.ts` 的 `roundtable_plan_meeting` |
| 开会前设置卡（v2 新实现，M1 已完成） | `src/plan-session.ts`、`src/client/SetupCard.tsx` / `SetupOverlay.tsx` / `SetupPanel.tsx` / `setup-store.ts`，见 §2.1；`SetupPanel.tsx` 底部直接复用 `RoundTableSettings.tsx` 的全部设置分组（传 `wide` 铺满），入口开关沿用 `setupEntryEnabled`（`test/setup-panel-settings.test.mjs`）；UI 槽位冲突隔离在 `src/client/index.ts`（`guardUiSeat` / `pickFreePanelId`，`test/client-entries.test.mjs`） |
| 工具库（M2 已完成） | `src/tool-library.ts`、`src/tool-policy.ts`、`src/client/ToolLibrarySettings.tsx`；适配器协议见 `docs/TOOL-ADAPTER-SPEC.md` |
| 会议创建 | `src/tools.ts` 的 `roundtable_create`、`src/state.ts` |
| 专家节点 / 子代理启动 | `src/members.ts`、`src/node-events.ts`、`src/routing.ts` |
| 偏好（主要设置）读写 | `src/preferences.ts`、`src/client/RoundTableSettings.tsx` |
| 客户端入口注册 | `src/client/index.ts`（conversation.view / settings.section / sidebar.panellist / main） |
| 全局拓扑页 | `src/client/RoundTableView.tsx`（节点、边、右侧面板、评审弹窗、知识库面板） |
| 全局面板（侧边栏入口） | `src/client/RoundTablePanel.tsx` |
| RPC 通道 | `src/rpc.ts`、`src/rpc-endpoints.ts`、`src/client/wire.ts` |
| 提示词三层 | `src/prompt.ts`（usage 段 / nodePersona）、`src/charter.ts`（会议总纲） |
| 提示词系统（M4 已完成） | 服务端 `src/prompt-assets.ts`（官方/用户资产、用户副本/恢复）、`src/prompt-compose.ts`（合成/预览/快照）；客户端 `src/client/PromptSettings.tsx` + `PromptSettings.module.css`；官方片段 `prompts/official/manifest.json` + `*.md`；选择/预览 RPC `roundtable/prompts.*` |
| 路由偏好（M5 已完成） | 纯数据模块 `src/routing-preferences.ts`（`RoutingPreference`、`sanitizeRoutingPreferences`、`renderRoutingPreferencesPrompt` / `renderRoutingPreferencesDetailed`、单条 1600 字符预算截断）；主持人动态提示段 `src/index.ts` 的 `roundtable:routing`（由 `ToolPolicyRegistry.routingEnabledFor` 按单场 `advanced.routing.enabled` 门控，规则实时读偏好）；显式切模型工具 `src/tools.ts` 的 `roundtable_route_expert`（宿主 `ctx.subagents.selectModel`，锁外调用，成功后更新节点 + `MeetingNode.routeHistory`，失败不改旧路由；已加入专家 `NODE_DENIED_TOOLS`）；设置页 `src/client/RoutingPreferencesSettings.tsx`，偏好/RPC 字段 `routingPreferences` |
| 红队评审 / 针锋相对 | `src/review-split.ts`、`src/tools.ts` 的 review 工具、`RoundTableView.tsx` 评审弹窗 |
| 知识库打开/列表/缓存摘要 | `src/kb-digest.ts`、`src/tools.ts` 的 `roundtable_kb_digest`、`src/client/RoundTableView.tsx` KB 面板 |
| 知识库受控读取（M6 已完成） | `src/kb-read.ts`（`readKbFile`：真实路径包含校验、小文件/信任夹判定、会议共享计数 `kb-reads.json`、审批回调、按行流式读取）；`src/tools.ts` 的 `roundtable_kb_read` + `askKbReadApproval`（宿主 `userQuestions`，60s 超时/离线拒绝）；`src/prompt.ts` 的 usage 与专家 persona KB 读取指引；专家 `NODE_ALLOWED_TOOLS` 已加入该工具。仅中介工具受约束，**不对 `read/grep/glob/pwsh` 做硬拦截** |
| 知识库索引提醒（M6 已完成） | 服务端 `src/kb-index.ts`（`detectKbIndex`/`hasKbIndex`/`buildKbIndexDraft`/`generateKbIndexDraft`：识别 `AI-INDEX.md`/`INDEX.md`/`index.json`，流式扫描路径/大小/行数/首个标题，只写 `AI-INDEX.md`）、`src/kb-index-template.ts`（纯模板与文件名约定）、`docs/KB-INDEX-TEMPLATE.md`；RPC `roundtable/kb.indexDraft`（`meetingId` 或 `kbPath` + `confirm`，未确认只预览）；客户端 `src/client/KbIndexReminder.tsx` + CSS，接入 `SetupCard.tsx` 中栏与 `RoundTableView.tsx` 右栏 KB 面板/知识库弹窗；快照 `kbReminder` 字段 |
| 决策账本 | `src/claims.ts`、`src/claim-verdict.ts`、`src/authority.ts`、`src/tools.ts` |
| 方向决策开关（M3 已完成） | `src/tools.ts` 的 `roundtable_request_decision`（`scope`/gate）、`src/prompt.ts`（主持人 usage）、`src/types.ts`（`DecisionScope`）、`src/preferences.ts`（`meetingDefaults.directionGate`） |
| 预算/活动回合 | `src/budget.ts` |
| 导出（brief/full） | `src/decision-brief.ts`、`src/tools.ts` 的 export 工具 |
| 客户端类型 / wire 格式 | `src/client/wire.ts`、`src/types.ts`、`src/client/ui-slots-anchor.d.ts` |
| 国际化 | `src/client/locales.ts` |
| 测试 | `test/*.test.mjs`（按功能名 grep） |

### 2.1 v2 计划新增（进度）

- ✅ **M1 已实现**：服务端 `src/plan-session.ts`；客户端 `src/client/SetupCard.tsx`、`SetupOverlay.tsx`、`SetupPanel.tsx`、`setup-store.ts`、`SetupCard.module.css`；schema v3 与 `meetingDefaults` / `setupEntryEnabled` 偏好。
- ✅ **M2 已实现**：服务端 `src/tool-library.ts`、`src/tool-policy.ts`，`roundtable_tool_call` / `roundtable_tool_save` 工具与 tools.* RPC；客户端 `src/client/ToolLibrarySettings.tsx` + 会议卡工具选择/逐专家覆盖；`toolDefaults` 偏好；`docs/TOOL-ADAPTER-SPEC.md`。
- ✅ **M3 已实现**：`meetingDefaults.directionGate` 默认开、单场 `Meeting.advanced.directionGate` 可覆盖（M1 已预置）；`roundtable_request_decision` 新增可选 `scope`（`direction` 默认 / `review`）并记录到 `MeetingDecision.scope`；单场关闭时硬拒方向类且不写待处理决策/不弹卡，`scope=review` 强制人工审批照常放行；主持人 usage 与工具说明补齐关键方向边界。旧会议缺失 `advanced` 仍按开启处理；测试 `test/m3-decision-gate.test.mjs`。
- ✅ **M4 已实现**：官方/用户双文件夹（`prompts/official/manifest.json` + `*.md`，用户目录 `<DSH_HOME>/roundtable/prompts/user/`），首次修改自动生成用户副本、恢复初始/删除、自定义片段；`promptDefaults` 偏好与 `meetingDefaults.prompts` 同步；会议创建时冻结 `Meeting.promptSnapshot`（片段正文 + 回答格式/红队风格正文）；角色/任务、协作、证据输出等柔性规则由官方默认片段承载，硬基线不可取消；`PromptSettings` 选择器/预览、会议卡本场选择与逐专家覆盖；回答格式标准/精简/证据加强/自定义；红队默认客观、情绪化有自定义提醒且只在 redteam 生效；`roundtable/prompts.list/preview/save/restore/delete`；测试 `test/m4-prompt-assets.test.mjs`。
- ✅ **M5 已实现**：全局偏好 `routingPreferences: Array<{ id, tag, description, provider, model, reasoningEffort?, enabled? }>`（默认空列表，缺字段丢弃 / id 去重 / `enabled` 缺省开 / 最多 50 条，读侧与非数组输入保留旧值）；`roundtable/prefs.get/set` 往返并净化该字段。设置页「任务分配偏好（给主持人）」可增删改、启停规则并从宿主 `roundtable/models.list` 选 provider/model，实时显示提示预算截断警告。主持人提示段只在本场 `advanced.routing.enabled === true` 时注入且只注入启用规则（默认关、旧会议按关、专家不可见），超 1600 字符整行截断并给出条数提示。`roundtable_route_expert`（主持人专属）调用 `ctx.subagents.selectModel(childId, selection, { kind:'ancestor', agent: captain }, signal)`，外呼发生在会议锁外；成功后更新 `node.provider/model/reasoningEffort` 并追加 `routeHistory`（含 `from`/`to`/`reason`/`ruleTag`，保留最近 50 条），失败/宿主不支持/节点缺失/未启动/非主持人时旧路由不变。测试 `test/m5-routing-preferences.test.mjs`。
- ✅ **M6 已实现**：`roundtable_kb_read`（主持人与专家均可用）按 v2 §2.7.2 顺序判定：KB 内真实路径（防 `..`/符号链接逃逸）→ 小于阈值（默认 1 MiB）→ 信任文件夹（相对 KB，递归）→ 会议共享计数（默认每文件 5 次，`<meeting>/kb-reads.json` 持久化，并发由专用 KB 锁串行）；超额经 `userQuestions` 审批（允许这一次 / 本场该文件不再询问 / 拒绝；60 秒超时、无审批服务、离线默认拒绝，方向开关不影响）。只有成功读取才计数；限额关闭时仍可正常读取。`roundtable/prompts` 之外的 RPC 新增 `roundtable/kb.indexDraft`（登记为 `meeting-write`、`requireActive:false`，设置卡阶段会议未创建也能按草案 kbPath 预览/写入）；索引草稿只由插件扫描生成（不调用 LLM、零 token），只新增/覆盖 `AI-INDEX.md`，已有索引时按钮为「重新生成」并需二次确认。测试 `test/m6-kb-guard.test.mjs`、`test/m6-kb-index.test.mjs`。
- ✅ **M7 已交付**：`README.md` / `README.zh.md` / `HANDOVER.md` 顶部指向本文件并刷新 rc.21 内容；`AGENTS.md` 已指向本文件；新增 `release-notes/v1.0.0-rc.21.md`；版本统一升 `1.0.0-rc.21`；本地构建、`npm pack`、commit 与 tag `v1.0.0-rc.21` 已准备（不 push、不 publish）。

---

## 3. 关键文件怎么用（少读的提示）

### 3.1 `src/tools.ts`（大头）

每个工具是一个 `ctx.tools.register(defineTool({ name: 'roundtable_xxx', ... execute(args, exec) ... }))` 块。**按工具名 grep**：

- 开会：`roundtable_plan_meeting`、`roundtable_create`、`roundtable_add_node`、`roundtable_remove_node`、`roundtable_close`
- 拓扑：`roundtable_connect`、`roundtable_disconnect`
- 发言/通信：`roundtable_speak`、`roundtable_send_message`、`roundtable_summarize`、`roundtable_proxy_think`
- 决策/账本：`roundtable_request_decision`、`roundtable_claim`、`roundtable_adjudicate`
- 状态/预算：`roundtable_status`、`roundtable_set_budget`、`roundtable_actions_clear`
- 知识库：`roundtable_kb_digest`
- 评审：`roundtable_start_review`、`roundtable_collect_review`、`roundtable_finish_review`、`roundtable_export_review`、`roundtable_export_meeting`

当前 `roundtable_plan_meeting`（M1 已完成）**优先走插件自己的待确认草案 + 三栏卡**，无 Web 心跳时保留 `userQuestions` Markdown 卡兜底。确认标签常量在 `src/plan.ts`：`PLAN_APPROVE_LABEL = '确定开始'`、`PLAN_REVISE_LABEL = '仍需修改'`。

### 3.2 `src/client/RoundTableView.tsx`

- 顶部组件 `RoundTableView`，包含大量 `useState`；节点渲染 `renderNode`，连线 `renderEdge`，消息光点由 `meeting.messages` 近 3 秒驱动，评审弹窗是 `reviewOpen`。
- **评审自动弹出**在当前实现里的位置：一个 `useEffect`，条件是 `meeting.review.status === 'ready'`，然后 `reviewAutoShown` 防重复、`setReviewOpen(true)`。**v2 要求删除这个自动弹逻辑及 `reviewAutoShown` ref，保留手动入口**（评审徽标、按钮、右侧卡片）。搜索 `reviewAutoShown` / `reviewOpen` 即可定位。
- 右侧面板：专家列表、任务、KB、技能、账本、活动、评审、文件；根 CSS 模块 `RoundTableView.module.css`。
- 反馈条（会议结束）当前会自动出现；v2 只改评审窗口自动弹，不改反馈。

### 3.3 客户端入口 `src/client/index.ts`

当前注册：
- `conversation.view` id=`roundtable`（会话标签页）
- `settings.section` id=`roundtable`（设置页）
- `sidebar.panellist` id=`roundtable` + `main` key=`roundtable`（全局面板）
- `tool.call.toolview` key=`roundtable_status`

v2 将新增（宿主 0.4.0-rc.2 已确认存在这些槽）：
- `shell.overlay`：`kind: 'list', scope: 'root'`，全框浮层，本身 click-through；用来挂全局三栏卡浮窗。
- 侧边栏新增 `roundtable-setup` 入口 + 同名 `main` 面板。
- `src/client/ui-slots-anchor.d.ts` 是全局 ambient shim，**不能加 import/export**；需要把 `shell.overlay` 声明补进去。

### 3.4 偏好 `src/preferences.ts`

- 存储：`<DSH_HOME>/roundtable/preferences.json`；`dshHomeDir()` 读 `$DSH_HOME` 或 `~/.dsh`。本机实际 `DSH_HOME=F:\AI\.DSH\home`。
- 写：`normalizePreferences(layer, base)` 逐字段净化，新增字段必须同时加进接口、`defaultPreferences`、`normalizePreferences`（以及必要的 sanitize）。
- 客户端设置页走 RPC `roundtable/prefs.get` / `prefs.set`。
- 当前已有字段包括：`defaultMode`、`maxRounds`、`maxTokens`、`showAllMeetings`、`expertMaxTokens`、`expertMaxOpinions`、`feedbackEnabled`、`skillDelivery`、`hiddenPanels`、`legendHidden`、`sidebarEntryEnabled`、`conversationTabEnabled`、`setupEntryEnabled`、`meetingDefaults`、`toolDefaults`、`promptDefaults`、`routingPreferences`、`rolePresets`、`squads`。
- M1 预置、M6 已实际消费的 KB 字段：`meetingDefaults.kbGuard`（`enabled` / `smallFileBytes` / `defaultLimit` / `trustedFolders`）与单场 `Meeting.advanced.kbGuard`；`Meeting.advanced.kbReminder`（默认开，关闭后设置卡/知识库面板不再提醒）。`meetingDefaults`（M1，其中 `directionGate` 在 M3 接入实际拦截）与 `toolDefaults`（M2）、`promptDefaults`（M4，与 `meetingDefaults.prompts` 同步，会议卡保存默认时不会丢掉逐专家覆盖）、`routingPreferences`（M5；单场 `advanced.routing.enabled` 决定是否把规则注入主持人提示，手动 `roundtable_route_expert` 始终可用）均已落地。

### 3.5 会议状态 `src/state.ts` / `src/types.ts`

- 状态根：`<工作区>\.roundtable\<meetingId>\`（`stateDir` 默认 `.roundtable`）。
- 文件：`meeting.json`（核心记录）、`transcript.jsonl`（追加发言）、`claims.jsonl`（账本）、`review.json`（评审）、`kb-digest.json`、`user-actions.jsonl`、`export*.md`。
- `CURRENT_MEETING_SCHEMA_VERSION` 当前是 **3**（M1 已升，2→3 恒等迁移）；`normalizeMeeting()` 读取时迁移；改数据形状要递增版本 + 加迁移 + 测试。M3 只新增可选的 `MeetingDecision.scope`（旧记录缺失按 `direction`，不补写业务字段；非法值读时清理）；M4 填充已有的可选 `Meeting.promptSnapshot`（启用标志、模式、片段正文快照、回答格式/红队风格正文与合成预览），未再升 schema，旧会议缺失仍走旧 persona 路径；M5 填充已有的可选 `MeetingNode.routeHistory`（`roundtable_route_expert` 成功后追加）；M6 新增会议目录辅助文件 `kb-reads.json`（不是 `meeting.json` 字段，未升 schema），并让快照携带 `kbReminder`（默认开）。旧会议缺失 `advanced`/`kbGuard`/`kbReminder` 时按「限额关 / 提醒开」处理。
- 会议读写/锁在 `src/state.ts`；账本/claims 读写也在 `src/state.ts`。

### 3.6 RPC

- 服务端 `src/rpc.ts` 的 `dispatch` 是一个大 switch，每个端点通常有 `{ requireActive: true }` 之类的闸门参数。
- **每个端点必须在 `src/rpc-endpoints.ts` 的 `ENDPOINTS` 声明**；未声明会被拒绝。声明表还做审计（全局端点不能 requireActive 等）。新增端点必须登记并补测试。
- 客户端调用走 `src/client/wire.ts` 的 `callRpc` / `RpcEnvelope`。
- 路由注册在 `src/index.ts`（0.4 用 connection.fetch，旧版本 fallback）；服务热替换时 disposer 逻辑别破坏。
- M4 提示词资产端点：`roundtable/prompts.list`、`prompts.preview`、`prompts.save`、`prompts.restore`、`prompts.delete`，均登记为 global（不需要会议闸门）；写入只落用户提示词目录，官方目录只读。M5 未新增 RPC 端点：路由规则经现有 `roundtable/prefs.get` / `prefs.set` 读写，两端都返回并净化 `routingPreferences`。M6 新增 `roundtable/kb.indexDraft`：登记为 `meeting-write`、`requireActive:false`（设置卡阶段会议尚未创建，按草案 `kbPath`+`workspace` 生成；知识库面板按 `meetingId`+`workspace`），`confirm!==true` 只返回预览，确认后只写 `AI-INDEX.md`。

### 3.7 提示词三层（改 AI 行为前必读）

| 层 | 位置 | 影响面 |
|---|---|---|
| 主持人 usage 段 | `src/prompt.ts::usageSectionText()` | 每个会话、每次请求（包括不开会）；最贵，受 `test/prompt-budget.test.mjs` 体积护栏约束 |
| 会议总纲 | `src/charter.ts::buildCharter()` | 每位专家；跟每次专家请求走 |
| 节点 persona | `src/prompt.ts::nodePersona()` | 单个专家 |
| 工具描述 | `src/tools.ts` 各 `defineTool` | 模型按需读；决定“何时用工具” |

硬规矩：同一条约束只写一处；`expertPrompt` 只能放宽专长，不能放宽总纲红线/拍板边界；不要为了新功能把大段说明塞进主持人 usage 段。M6 已在 usage 段第 8 条加入「KB 文件用 roundtable_kb_read，不要直接用 read/grep/glob/pwsh」，并在配置了 `meeting.kbPath` 的专家 persona 中加入同一要求；没有 KB 时不注入。当前实测 usage 3185 字符（上限 3200），工具 description 总量 16221 字符（上限已随 M6 调到 16400，见 `test/prompt-budget.test.mjs`）。

M4 提示词自定义系统（已完成）：官方/用户双文件夹（`src/prompt-assets.ts`）、片段选择/合成预览（`src/prompt-compose.ts`、`PromptSettings.tsx`）、会议创建时冻结 `Meeting.promptSnapshot`、回答格式与红队风格；不可取消的协议基线和红队只读规则仍保留在 `prompt.ts`/`charter.ts`。旧会议缺失 `promptSnapshot` 时继续走旧 `nodePersona` 路径。

### 3.8 `src/members.ts`（专家子代理）

- `spawnNode()` 启动 continuable subagent；当前 0.4 走 `ctx.subagents.startActivation({ provider, label, prompt, parent, agentOptions, ... })`。
- **0.4 的 `startActivation` 契约没有 per-child `toolFilter`**；`NODE_ALLOWED_TOOLS` 只是旧宿主/未来落点，不要以为当前已硬限制专家工具。
- `agentOptions` 可带 `provider/model/reasoningEffort/maxTokens`。
- v2 路由显式切换（M5 已落地）使用宿主 `ctx.subagents.selectModel(childId, selection, { kind: 'ancestor', agent: captain }, signal)`：调用在会议锁外，成功后才在锁内复核节点并更新记录 + `routeHistory`；`roundtable_route_expert` 已加入 `NODE_DENIED_TOOLS`（专家不可调用）。新路由从下一步生效，已准备好的当前步骤仍用旧模型。
- v2 工具库权限使用插件自己的 `ctx.tools.guard`（`ToolGuard(execution)`，能看到工具名、参数、发起 agent，同步返回拒绝理由）；不要误以为文件读取也做了硬拦截。

---

## 4. 运行时目录（本机）

- `DSH_HOME`：`F:\AI\.DSH\home`
- 偏好：`F:\AI\.DSH\home\roundtable\preferences.json`
- 用户提示词（M4 已落地）：`F:\AI\.DSH\home\roundtable\prompts\user\`（`manifest.json` + 片段 `*.md`；修改官方片段时自动生成用户副本）
- 官方提示词（只读）：源码/插件包内 `prompts/official/manifest.json` + `*.md`（M4；已加入 `package.json.files`）
- 用户工具（M2 已落地）：`F:\AI\.DSH\home\roundtable\tools\`
- 知识库读取计数（M6）：`<工作区>\.roundtable\<meetingId>\kb-reads.json`（会议共享计数/豁免；只统计成功的中介读取）
- Profile：`F:\AI\.DSH\home\profiles\web`；插件 junction 在 `node_modules\@y9931666\dsh-plugin-roundtable`
- 会议：`F:\AI\DSH\1changyong\.roundtable\<meetingId>\`（工作区级）
- 注意：工作区里的会议是用户真实数据，**不要为了测试去改写/删除真实会议**；用测试临时目录或新建独立测试数据。

---

## 5. 常用命令（当前环境）

PowerShell 可能禁止执行 `.ps1`（`pnpm`/`npm` 包装脚本不可用），优先直接调 `node`：

```powershell
# 在源码目录
node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit
node node_modules/typescript/bin/tsc -p tsconfig.client.json --noEmit
node --test --test-isolation=none "test/*.test.mjs"

# 生产构建（改完源码必须重建，否则界面/产物测试还用旧 lib）
node node_modules/tsdown/dist/run.mjs -c tsdown.config.ts
node node_modules/typescript/bin/tsc -p tsconfig.json --emitDeclarationOnly
node node_modules/typescript/bin/tsc -p tsconfig.client.json --emitDeclarationOnly

node scripts/compatibility.mjs
node scripts/verify-package.mjs --strict
npm pack
```

- 改完源码的校验顺序：typecheck → 测试 → 构建 → 产物检查。
- 客户端改动：构建后刷新页面；宿主半体（`inject`/事件/RPC 通道/script）改动需要重启 DSH。
- 当前基线：368/368 测试通过（rc.21 基线 356 项 + 2027-01-01 左侧会议设置面板追加 `test/setup-panel-settings.test.mjs` 3 项 + 槽位冲突/失败隔离 2 项 `test/client-entries.test.mjs` + 品牌图标 2 项 `test/brand-icon.test.mjs` + 路由偏好即时保存 2 项 `test/routing-prefs-autosave.test.mjs` + 保存链路审计 3 项 `test/settings-save-audit.test.mjs`；M6 为 `test/m6-kb-guard.test.mjs` 10 项 + `test/m6-kb-index.test.mjs` 6 项）。在 Windows 沙箱下工具库适配器测试会因 `spawn EPERM` 无法起子进程，需在允许子进程管道的环境（完整权限）跑全量测试。
- 本机 `DSH_HOME`/profile 可能在别处，先读 `package.json` / `src/version.ts`，别信旧文档里的路径。

---

## 6. 红线 / 不变量（违反会出事故）

1. **`inject` 是加载门禁**：写进 `inject` 的服务缺一个，整个插件静默不加载；可选能力一律 `ctx.get(...)`。清单看 `src/harness-compat.ts` + `test/inject.test.mjs`。
2. **锁顺序**：全仓只有 `create` 需要同时持有 captain + meeting 锁，方向固定 `captain → meeting`（`withCaptainMeetingLock`）；不要新增嵌套或反向。
3. **锁内不做外呼**：LLM 调用、网络请求、大扫描不能占着会议锁。
4. **RPC 闸门**：所有端点必须登记 `src/rpc-endpoints.ts`；写入类端点按规则；会议级端点注意 workspace 参数，避免同名会议跨工作区错对象。
5. **数据格式改动有固定动作**：类型 + `CURRENT_MEETING_SCHEMA_VERSION` + 迁移 + 测试；读失败/迁移失败不能把会议读没。
6. **账本三铁律**：不编造（没有 `[核心产出]` 不产主张）；不替人决定（读不懂的回答留 open，`adjudged_by='user'` 只能来自真实用户回答）；主张 ≠ 针锋缺陷，不要互相代替。账本派生只在 `recordUtterance` 入口做，且包 try 不阻断发言。
7. **提示词红线**：主持人 usage 体积受 `test/prompt-budget.test.mjs` 守；安全/格式基线不可被自定义片段取消；`expertPrompt` 不能放松红线。
8. **评审**：rc.21 已删除评审窗口自动弹（`reviewAutoShown` 等）；不要无意加回来。反馈条自动提示逻辑暂保持。
9. **版本同步**：`package.json.version` 与 `src/version.ts::PLUGIN_VERSION` 必须一致；发布需要 `release-notes/v<version>.md`；版本基线相关文件同步（见 `scripts/compatibility.mjs` / `test/version.test.mjs`）。不要手改 `lib/` 代替源码重建。
10. **不要 push / npm publish**；不要碰用户真实会话/会议数据；只读/写自己测试用的东西。
11. **UI 席位注册必须防空位冲突**：`main`（keyed）与 `sidebar.panellist`（list）同 key/id、同优先级重复注册会直接抛错；任何单个席位冲突或宿主契约变化都不能冒泡到整个客户端插件 `apply`。用 `guardUiSeat` 隔离失败、`pickFreePanelId` 成对探测并换后缀；`main` 注册失败时不要放侧栏行（`test/client-entries.test.mjs` 守）。

---

## 7. rc.22 交付状态（已完成）——开始前必须知道

> **进度更新（2027-01-01）**：rc.21 的 M1–M7 全部完成；rc.22 完成保存链路修复与界面打磨。最终验证：双端 typecheck、**368/368** 测试（完整权限下；Windows 沙箱内工具库子进程测试会 `spawn EPERM`）、构建（`lib/index.js` + `lib/client.js` + 声明）、compatibility 45/45、verify-package --strict 22/22。版本 `1.0.0-rc.22`，本地 commit 与 tag `v1.0.0-rc.22` 已准备；**未 push、未 npm publish**。
>
> **2027-01-01 追加 UI**：左侧「会议设置」面板底部复用设置页 `RoundTableSettings` 的全部设置分组（默认模式/预算、入口、面板、工具库、提示词、路由偏好、角色预设、阵容、反馈、保存设置）；设置页入口开关文案改为「在左侧显示「会议设置」」，偏好键仍为 `setupEntryEnabled`，关掉后侧边栏入口与面板一起消失。左侧面板与设置页共用同一实现和保存逻辑，改完点「保存设置」即生效；客户端改动构建后刷新页面即可。
>
> **2027-01-01 追加 UI（二）**：左侧面板内的基础设置改传 `wide` 铺满面板宽度（设置页仍保持 620px 阅读宽度）；`main`/`sidebar.panellist`/`conversation.view`/`settings.section`/`shell.overlay` 注册前用 `entries()` 探测占用，冲突时成对加 `-2`/`-3` 后缀；任何单席位注册抛错被 `guardUiSeat` 隔离，`main` 失败时不放对应侧栏行；另嵌套注入保证 `main` 先于侧栏行注册。已核对当前 profile 其他插件占用：`trkb`（TreeRouteKB）、`zcode-start-plan`、`plugins`（插件市场），与本插件 `roundtable` / `roundtable-setup` 不冲突。

- **权威计划**：`F:\AI\DSH\1changyong\maintenance\roundtable-upgrade-plan-v2.md`。
- **范围**：提升 1（三栏卡 + 评审不自动弹）、2（工具库，自定义 / 对接适配器，**不接 MCP**）、3（方向开关）、5（提示词/回答格式）、6（路由偏好）、7（KB 读取限额，A+B 软约束）、8（仅红队风格，**不做蓝队、不做专家四分类**，保留角色预设/阵容预设）、9（KB 索引提醒）、11（特殊指向文档）。
- **不做**：提升 4 拓扑增强（下周单独做）、提升 10 界面细化（后续）、MCP、蓝队、专家四分类。
- **实现顺序**（v2 §5）：M1 三栏卡基础 → M2 工具库 → M3 方向开关 → M4 提示词+红队 → M5 路由 → M6 KB 限额+提醒 → M7 文档/发布。
- **版本/交付**：已升 `1.0.0-rc.22`；本地提交链 rc.20 基线 → M1…M6 → M7 → rc.22 修复/打磨提交，tag `v1.0.0-rc.22`；本地 `npm pack` 已生成 tarball（`*.tgz` 被 `.gitignore` 忽略，不提交）。**不推送、不发布**；用户自行执行 push/tag push/npm publish（预发布用 `--tag next`）。用户之前明确：“做完之后你发我代码，我自己推送。”
- **用户已拍板、不要重复问**：
  - 直接改当前目录；只保证当前宿主 0.4.0-rc.2；本地可用 + 准备 git/npm 材料。
  - 三栏卡：左栏基础参数可改 + 高级开关；中栏只读；右栏目标只读；单场默认 + “保存为默认”。
  - 核心必要项不设开关；其余重功能进高级区、默认值见 v2 §0.3。
  - 工具库：自定义适配器（manifest + 脚本子进程 JSON），不接 MCP；“对接其他工具”= 把对接提示文档交给外部 AI/插件生成同格式转换器，和自定义最终走同一流程。
  - 工具注入默认共享，可逐专家覆盖；工具库用 guard；KB 限额不用 guard。
  - 方向开关默认开；关闭时硬拦截方向类 request_decision；但强制人工审批（如评审启动）不拦（v2 §2.3）。
  - 提示词：官方只读 + 用户副本；创建时冻结；回答格式/片段自定义；主持人 usage/工具说明/安全红线不开放。
  - 路由偏好：只走宿主模型目录；创建节点时参考；会议中显式切换工具，不自动每消息切模型。
  - KB：小文件（阈值默认 1 MiB）→ 信任文件夹 → 其他按文件读取次数计数（默认 5 次、会议共享）；超额弹审批；离线拒绝。
  - 红队：不做蓝队/辩论；默认客观，情绪化可提醒去自定义；不做四分类。
  - KB 提醒：检测无索引才提醒；可复制模板 + 插件扫描生成 `AI-INDEX.md` 草稿；写入前确认；不阻断。
- **v2 §8 有 7 条实现前默认假设**（默认 5 次/1 MiB、方向 scope 例外、索引草稿不调 LLM、设置卡浮层自动弹、保存为默认范围、路由工具始终可用、rc.21/git 基线）。用户审阅时若没反对，按它们实现；有修改则以用户最新回复为准。

---

## 8. 一句话上手

> rc.21 已完成。接手新任务 → 先读本文件 → 按功能 grep 少量文件 → 每次改完跑 typecheck/测试/构建/门禁 → 同步 `docs/SPECIAL-POINTERS.md` 与 `AGENTS.md` → 不 push、不 publish（除非用户明确要求）。
