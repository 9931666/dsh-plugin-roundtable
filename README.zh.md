[English](README.md) | **中文**

> **维护 / 继续开发先看：** [docs/SPECIAL-POINTERS.md](docs/SPECIAL-POINTERS.md) 与 [AGENTS.md](AGENTS.md)。本版发布说明：[release-notes/v1.0.0-rc.22.md](release-notes/v1.0.0-rc.22.md)。

<p align="center">
  <h1 align="center">dsh-plugin-roundtable 圆桌会议</h1>
  <p align="center">把一个 DeepSeek Harness 会话，变成一场可视化、可辩论、可拍板的圆桌会议。</p>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/DeepSeek%20Harness-plugin-202724" alt="DeepSeek Harness 插件">
<img src="https://img.shields.io/badge/version-v1.0.0--rc.22-blue" alt="v1.0.0-rc.22">
  <img src="https://img.shields.io/badge/host-0.4.0--rc.2-202724" alt="Harness 0.4.0-rc.2">
  <img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license">
</p>

<!-- 主图占位：把「圆桌会议」Tab 截图放到 docs/screenshot.png 后启用下面这行 -->
<!-- <p align="center"><img src="docs/screenshot.png" alt="圆桌会议拓扑图" width="720"></p> -->

## 一句话

> 你只负责抛出议题。DeepSeek 成为主持人，在拓扑图上拉起一圈专家节点，用带箭头的连线组织协作，经过汇聚网关汇总，遇到分歧时把决策权交还给你。

## v1.0.0-rc.22 新特性

rc.22 是在同一 **DeepSeek Harness 0.4.0-rc.2** 基线上的稳定性与打磨版本：

- **设置保存修复**：任务分配偏好的规则新增、编辑、启停、删除后立即保存（之前规则表单的「保存规则」只改本地状态，必须再点页面底部保存）；角色预设、路由规则、阵容预设统一走串行偏好写入队列，底部「保存设置」读取最新 ref，避免互相覆盖。
- **会议设置面板整合**：左侧「会议设置」面板底部复用设置页的全部圆桌设置区（同一个 `RoundTableSettings` 组件），宽版铺满；入口开关改名为「在左侧显示「会议设置」」，沿用 `setupEntryEnabled` 偏好键。
- **UI 槽位冲突防护**：`main`、`sidebar.panellist`、`conversation.view`、`settings.section`、`shell.overlay` 注册前探测占用，冲突时成对加 `-2`/`-3` 后缀，单席位失败隔离，避免撞位导致整个客户端插件启用失败。
- **图标**：包图标保留 GPT 生成的彩色围桌图 `icon.png`；左侧「圆桌会议」入口使用六个实心圆球围成的圆（`RoundTableSidebarIcon`，`currentColor`）。

下面的 rc.21 功能列表保持不变：

## v1.0.0-rc.21 新特性

rc.21 在同一 **DeepSeek Harness 0.4.0-rc.2** 基线上完成一次大版本功能升级（v2 计划 M1–M7）：

- **三栏设置卡（M1）**：全局浮层 + 侧边栏「会议设置」入口；左栏可编辑基础/高级参数，中栏阵容与资料只读，右栏目标只读。`roundtable_create` 支持 `plan_id`（确认值优先、一次性消费）；无 Web 客户端时仍回退宿主 Markdown 设置卡。**评审窗口不再自动弹出**——点击评审徽标/按钮才打开。
- **工具库（M2，不接 MCP）**：`<DSH_HOME>/roundtable/tools/<id>/` 下每个工具一个文件夹（`manifest.json` + 适配器脚本，语言不限，子进程 JSON stdin/stdout）；设置页可增删改/验证/复制对接提示词（见 [docs/TOOL-ADAPTER-SPEC.md](docs/TOOL-ADAPTER-SPEC.md)）；`ctx.tools.guard` + 首次/高风险审批（60 秒超时视为拒绝）+ `tool-calls.jsonl` 审计。
- **方向决策开关（M3）**：默认开；关闭时硬拦截方向类 `roundtable_request_decision(scope="direction")`，强制人工审批的 `scope="review"` 仍放行。边界：工作路径、预算/目标、增删专家/拓扑、知识库范围、会议结论。
- **专家提示词/回答格式 + 红队风格（M4）**：官方只读片段 + `<DSH_HOME>/roundtable/prompts/user/` 用户副本（首次修改自动生成）；可选 persona/总纲片段、回答格式（标准/精简/证据加强/自定义）与逐专家覆盖，带合成预览，创建会议时冻结进 `Meeting.promptSnapshot`。红队默认客观、可选情绪化；不做蓝队、不做专家四分类，保留角色/阵容预设。
- **任务分配路由偏好（M5）**：设置页规则（属性标签 / 何时启用 / provider+model / 可选推理强度）；仅当本场开启「路由偏好」时注入主持人提示。`roundtable_route_expert` 通过宿主 `selectModel` 显式切换某专家模型并写 `routeHistory`（失败不改旧路由，新路由从下一步生效）。
- **知识库读取限额与信任文件夹（M6）**：`roundtable_kb_read` 中介按行读取；小文件（默认 1 MiB 以下）与信任文件夹不限，其余按会议+文件计数（默认 5 次、主持人与专家共享、`kb-reads.json` 持久化），超额弹审批（允许这一次 / 本场该文件不再询问 / 拒绝；60 秒超时或离线默认拒绝）。**软约束**：不对宿主 `read/grep/glob/pwsh` 硬拦截。
- **知识库整理提醒（M6）**：知识库没有 `AI-INDEX.md` / `INDEX.md` / `index.json` 时，三栏卡中栏与知识库面板/弹窗非阻断提醒；可复制整理模板（[docs/KB-INDEX-TEMPLATE.md](docs/KB-INDEX-TEMPLATE.md)）或生成 `AI-INDEX.md` 草稿（插件扫描相对路径/大小/行数/首个标题，不调用 LLM，零 token；确认后只写该文件；已有索引时「重新生成」需二次确认）。

本版不做：拓扑图工作路线增强（暂缓）、MCP 工具接入、蓝队/专家四分类；更细界面优化留待后续。

## 特性

### 会议组织
| 能力 | 说明 |
| --- | --- |
| **左主持 + 右圆桌拓扑** | 会话视图新增「圆桌会议」Tab：左侧主持人锚点、右侧环形专家节点、中央汇聚网关，连线带方向箭头，开会过程全程可视化。 |
| **持久子代理专家** | 每位专家都是独立可续聊的子代理，带着《全局协作总纲》（目标 / 角色边界 / 协作协议 / 安全红线）入会，可指定不同厂商模型。 |
| **可视化连线** | 悬停节点拖拽「＋」拉出连线；右键连线切换单向/双向通道或删除；双向通道两端各有一个箭头。 |
| **厂商 Logo 头像** | 专家头像显示真实厂商 Logo（DeepSeek / GLM / z.ai / Gemini / Claude / Kimi / MiniMax / 千问），未收录厂商自动回退为"品牌色块 + 缩写"。logo 图片可自行替换 `src/client/assets/logos/` 后重跑 `node scripts/generate-logos.mjs` 再构建。 |
| **状态呼吸灯** | 专家工作时节点边缘呼吸灯闪烁——纯 CSS 状态反馈，不消耗任何 Token。 |
| **画布图例（模式语义）** | 画布左上角写明「这张图在当前模式下怎么读」：主持人统筹=逐次派发、多模型平等=专家直达互辩、针锋相对=只挑毛病；系统补出来的骨架通道会标注「虚线 = 骨架通道，不是真实流转」。同一张图在三种模式下含义不同，图例把它写在图上是刻意的——不写清楚，用户会把它读成一张控制流程的路径图。**图例右上角有叉号可关闭**（关闭状态写进全局偏好，刷新后依然是关的）；随时可在设置页「画布图例」里重新打开——关掉必须还能找回来，否则"删除"就成了单向操作。 |
| **节点状态如实显示** | 节点直接显示持久子代理的真实状态：**工作中 / 空闲 / 就绪 / 未唤醒 / 宿主失联 / 已退出**（悬停可看完整说明）。刻意**不发明**「已完成 / 已失败」——子代理跑完一轮回到空闲，仍可被再次唤醒，说它"结束了"是错的。状态词刻意取短：节点只有 68px 宽，长标签会换行、溢出圆形卡片（`就绪（可唤醒）` 就这么翻过车），所以语义细节交给悬停提示，标签本身强制单行省略号。 |

### 协作与辩论
| 能力 | 说明 |
| --- | --- |
| **双协作模式 + 红队模式** | 「主持人统筹」一切经由主持人转达；「多模型平等」专家直达互辩，超预算自动闭麦；「针锋相对」专家只对定稿方案挑毛病。设置里切换，平等模式强制要求安全限制。 |
| **汇聚网关** | 所有发言经过确定性结构化归并，主持人一键拉取摘要，上下文不被十份报告淹没。 |
| **代理思考** | 黑盒干活模型（视频/图片生成等）也有透明思考链：导演模型先写 `[DeepSeek 代理思考]` 再翻译参数，UI 全程标注 `[渲染中]`。 |
| **人类决策卡片** | 专家分歧或需要拍板时，主持人发起决策、会议暂停，你来选方案 A / B 或自定义输入。 |

### 思考路径与界面（v1.0.0-rc.17）
| 能力 | 说明 |
| --- | --- |
| **代理思考真正可见** | 此前 `kind` **没有穿过快照边界**，`proxy-thinking`（给黑盒模型准备的思考链）在界面上与普通发言混排——功能其实从未接通。现在它在右栏独立呈现（虚竖线 / 斜体 / 彩色标签），一眼能分出"这是推理过程"还是"这是结论"。 |
| **看专家的思考路径** | 每条发言旁有「看思考路径」：展开后按 **推理过程 → 当时状态 → 下一步建议** 排列。此前界面只拿到压缩后的一行结论，**推理根本没到浏览器**。现在快照带出原文，看到的是"它为什么这么说"。 |
| **右栏决策账本面板** | 新增可开关面板，逐条列出未裁决主张（提出者 / 轮次 / 归类）。与画布提醒条分工：提醒条只说"还有几条"，面板给完整清单。 |

### 决策账本（v1.0.0-rc.13）
| 能力 | 说明 |
| --- | --- |
| **会议结论可追溯** | 专家的每条 `[核心产出]` 自动变成一条**带 id 的主张**（`{发言id}#n`，可反查原文），每条都追一个去向：**采纳 / 驳回 / 搁置 / 未裁决**。会开完了不是"一大段流水账"，而是一张能拿去催办的表。 |
| **未裁决必须显式暴露** | `open`（没人管）与 `parked`（明确决定先不处理）**刻意分开**。`roundtable_status` 逐条列出未裁决项，拓扑页出现提醒条，导出表里未裁决排在第一行——一个"7 条未裁决"的数字会被无视，把 7 条摆出来才有东西可处理。 |
| **专家可以请求拍板** | 专家登记主张时 `needs_decision=true`，主持人下一轮冒泡成决策卡。专家**不直接弹卡**：那会绕过主持人的统一编排，也会让你在毫无上下文时被突然打断。 |
| **你拍板，账本自动记账** | 决策卡带 `claim_ids` 时，你回应过的主张自动结算并记为「用户裁决」；**读不懂的、没回应的保持未裁决**——一张卡被回答，不等于卡上每条都被裁决了。 |
| **零 token** | 拆分与归类全是确定性本地逻辑，不调 LLM。宁可少记，不可编造：没有 `[核心产出]` 就一条都不产。 |

### 针锋相对评审
| 能力 | 说明 |
| --- | --- |
| **评审全流程** | 定稿方案 → `roundtable_start_review` 记录"问题 + 方案"（首轮 reviewPass=1）→ 拉红队专家（只挑毛病、不给替代方案）→ `roundtable_collect_review` 收集观点 → 评审记录就绪；**评审窗口只在点击评审徽标/按钮时打开**（rc.21 起不再自动弹）。 |
| **逐条三态表态** | 每个观点独立一张卡片，可单独「支持 / 驳回 / 取消」（三态互切，支持可取消）；**驳回必填理由**（C2，无理由拒绝提交，理由计入 user-action 供主持人修订对照）；已认定数只计「支持」，缺陷进入下一轮方案修改。 |
| **观点证据分级** | 拆分时按观点给出证据（C1）：代码/bug 类附**可复现步骤**（`repro`），设计类缺陷附**论证链**（`argument`，不强制伪复现）；观点卡按类型展示证据徽标。 |
| **闭环复审（最多 3 轮）** | 用户表态 + 主持人修订后，`roundtable_finish_review` 结束本轮（落 `done` 并附修订说明）；再开下一轮复审（reviewPass+1，只核对旧缺陷是否修复）。`maxReviewPass=3`（首轮 + 最多复审 2 次），超上限继续须用户显式批准（C3，杜绝无限循环）。 |
| **影响概览** | 评审弹窗顶部显示已认定/已驳回/未表态计数；认定数 ≥ 3 提示"建议重新协商方案"（C4）。 |
| **Markdown 导出** | `roundtable_export_review` 把全部轮次/观点/表态/驳回理由/修订对照导出为一份交付物（C5），可留存或贴入 GitHub issue。 |
| **观点自动拆分** | 专家一条发言自动拆成多条独立观点，每条带维度标签 + 原文引用 + 观点序号 + 证据；拆分 LLM 优先，失败自动降级为本地按「观点 N」段落结构切分（零 token，不会整段糊在一起）。 |

### 成本与状态
| 能力 | 说明 |
| --- | --- |
| **活动回合 + 文本估算熔断** | 两者都改为诚实口径：**活动回合**——每条写入转录的发言、定向消息或代理思考计 1 条，专家互发也无法绕过上限；**发言文本 token 估算**（中文约 0.6 token/字）。任一超限自动闭麦，可补额度继续或导出收场。⚠️ 文本估算**不含** system prompt、专家 persona、历史上下文与工具调用开销，**不等于真实账单**；硬成本控制请用模型路由限额。 |
| **回答限制** | 专家每轮输出上限（模型 `max_tokens`）+ 每轮最多意见数；专家 prompt 内置简洁约束（只答相关 / 不用假设 / 不举无关例子 / 无修辞）。 |
| **匿名反馈回路** | 会议结束后 1 键有用度询问 + 可选一句"最卡的点"（E1）；匿名聚合到工作区级 `feedback.jsonl`（E3，只记模式/模型/轮数/Token/时间戳 + 用户主动填写内容，绝不记对话），设置页可查看/一键清空/关闭（E4）。 |
| **知识库摘要缓存** | 主持人读过的 KB 文件按 `path + size + mtimeMs` 记下要点摘要（`kb-digest.json`）；`roundtable_status` 直接标 `[HIT]` / `[STALE]`，命中的不必重读——省掉"主持人读一遍 + 专家读一遍"的双倍 token。缓存本身不耗模型 token，超 50 条按最旧淘汰。 |
| **持久化** | 会议状态落盘于 `<workspace>/.roundtable/<meetingId>/`（meeting.json + transcript.jsonl + review.json + user-actions.jsonl + kb-digest.json + kb-reads.json + tool-calls.jsonl），重启后可恢复拓扑与历史；`roundtable_export_meeting` 另写一份导出（brief/full）。 |

### 会议设置确认与 Skill 接入（v0.2.31）
| 能力 | 说明 |
| --- | --- |
| **开会前先确认设置** | 每次开会（哪怕只有一位专家）都会先弹一张**设置卡片**：专家名单 + 协作模式 + 轮数/Token 预算 + 知识库 + 选中 skill。主持人只出草案，**确认后才创建会议**。 |
| **卡片上即可初次修改** | 选「仍需修改」并在输入框写明改动（例："把 reviewer 换成 zai-coding-cn/glm-5.2、预算降到 5 轮"），主持人更新草案后**再弹一次**；每轮都标注"已按你的意见更新"，并在顶部逐条列出「本次变更」。 |
| **skill 选择** | 卡片上的 skill 清单来自 DSH 原生 `ctx.skills`（目录发现，非插件自造）。把 skill 放进 `<工作区>/.dsh/skills/`、`<工作区>/.agents/skills/` 或 `<DSH_HOME>/skills/` 即出现在清单里；会议选中后记录到会议状态，右栏「已选 skill」面板可查。 |
| **两种传递方式** | 设置页可切换：**主持人中转**（主持人读正文、按需转交，省 token、行为可预测）或**专家直接调用**（专家自己用原生 `skill` 工具加载，更自主、但各自读取一遍）。会议创建时固化该选择，专家 persona 会被告知可用 skill 清单与使用方式。 |

### 启动前确认卡表格化与专家提示词（v1.0.0-rc.8）
| 改动 | 说明 |
| --- | --- |
| **两张表** | 确认卡固定为「会议设置」+「专家名单（# / key / 角色 / 模型 / 提示词）」两张 Markdown 表，取代原来的逐行列表。 |
| **继承模型可见** | 专家未指定路由时显示「继承主持人（provider/model）」，不再只写「继承主持人」。 |
| **专家提示词生效** | `experts[].prompt` → `roundtable_add_node` 的 `prompt` → `MeetingNode.expertPrompt` → persona「专家补充定位」段；只放宽专长，不放宽总纲红线，未填时 persona 逐字不变。 |
| **修改回显** | 再次弹卡时标题标「（已按你的意见更新）」，顶部逐条列「本次变更」；主持人没给变更点就如实写「（本次未标注具体变更）」。 |
| **按钮统一** | 「确定开始」/「仍需修改」，与针锋一致。 |

### 侧边栏入口与全局面板（v1.0.0-rc.10）
| 改动 | 说明 |
| --- | --- |
| **侧边栏入口** | 左侧导航栏（与「插件 / 自动化任务」同组）新增「圆桌会议」。点开是只读全局面板：顶部按工作区筛选，左侧列全部会议，右侧复用会话里的拓扑视图。 |
| **两个入口可独立开关** | 设置 → 圆桌会议 → 「界面入口」：「侧边栏入口」与「会话标签页入口」默认都开，可全开 / 全关 / 只留一个，保存后即时生效。 |
| **只读边界** | 全局面板不提供删除 / 导出 / 跳转对话；点击左侧会议只切换右侧视图，开会仍回对话里进行。 |

### 角色预设、整场导出与摘要缓存（v0.2.35）
| 能力 | 说明 |
| --- | --- |
| **自建角色预设** | 设置 → 圆桌会议 → 「角色预设」自己建模板（名称 + 角色说明必填，模型可选 = 继承主持人），支持新建 / 编辑 / 删除。**插件不预置任何内置角色**；预设是全局偏好，改动不影响已创建的会议。 |
| **整场会议导出** | `roundtable_export_meeting` 把会议整体（元数据头 / 议题 / 专家名单 / 决策记录 / 逐轮发言 / 评审记录 / 用户调整记录）渲染成 Markdown，**同时写入 `<meetingDir>/export.md`**，可直接留存或贴进 issue；进行中的会议也能导（头部标「进行中快照」）。 |
| **版本号单一来源** | 导出头部统一读 `src/version.ts` 的 `PLUGIN_VERSION`——此前评审导出头部硬编码的 `v0.2.21` 已经写进过交付物；`test/version.test.mjs` 会在它与 `package.json` 不一致时直接失败。 |
| **统一原子写** | `user-actions.jsonl` / `feedback.jsonl` 的写入与清空改走同一套"同目录 tmp + rename"原子写，并与 UI 追加共用一把串行锁；清空时若发现坏行会**返回 `malformed` 计数**，主持人必须如实告知用户，不再静默丢操作。 |

### 阵容预设（一次套用多位专家）

| 能力 | 说明 |
| --- | --- |
| **自建阵容** | 设置 → 圆桌会议 → 「阵容预设」把常用组合存成一条阵容（名称 + 多位成员，每位成员含专家 key、角色、模型）。同样**不预置任何内置阵容**。 |
| **右栏一键套用** | 专家管理面板选中阵容 → 成员**逐位**排进待加入队列，主持人下一轮照常 `roundtable_add_node`。已存在或已在队列里的 key 会被跳过**并如实告知**，不静默覆盖。 |
| **边界写死在类型里** | 阵容只回答「**谁来开会**」：没有节点顺序、没有连线、没有依赖与分支。因此它与「会议模板 / 流程图」是两个概念——这条边界是被一次红队评审认定过的缺陷（模板与角色预设边界不清），现在用类型与文案同时钉住。 |

### 界面可靠性修复（v0.2.36）
| 修复 | 说明 |
| --- | --- |
| **页签/设置页不再整体消失** | 插件曾把**可选**能力写进 cordis 的 `inject`——而 `inject` 是加载门禁（没有"可选注入"这种形式），缺一个服务就整个插件不加载：工具、数据路由、GUI 页签、设置页一起消失且**不报错**。现已收敛为真正必需的服务，可选能力（skill 目录、用户问答、connection 兜底传输）改为运行时 `ctx.get(...)` 可选读取。**宿主侧改动需重启 DSH 生效。** |
| **崩溃不再无声无息** | DSH 会静默摘掉渲染抛错的 slot 条目（隔离正确，但用户只看到"页签不见了"）。两个界面入口现在都包在错误边界里：崩溃渲染成可读报错面板 + 控制台完整堆栈，可直接贴 issue。**客户端改动刷新页面即生效。** |
| **防回归闸门** | `test/inject.test.mjs` 直接对**构建产物**断言上述两条不变量（含"没有 connection 服务时仍必须注册两个入口"），旧产物必然失败。 |

### 视觉与布局（v1.0.0-rc.4）
| 改动 | 说明 |
| --- | --- |
| **设置页轻分组** | 刻意**不套卡片**：用「细线 + 组标题」分组，避免与针锋的卡片语言冲突。控件统一 32px 高 / 8px 圆角 / 320 宽，面板开关改为等宽网格。 |
| **拓扑节点名可读** | 显示时去掉专家共有的 `expert-` 前缀并允许两行（`expert-lifecycle` → `lifecycle`），完整 key 仍由悬停 `title` 提供。 |
| **连线可读性** | 专家间连线从最低对比边框色改为次级文字色，线宽 1.6、圆端点。 |
| **右栏面板** | 面板标题升为正文色 + 字距，内容内边距加大，面板间距 12px。 |
| **区块图标** | 设置页各分组标题前加 16×16 内联 SVG 图标（零依赖、随主题变色）。 |

### 界面操作

- **左侧会议列表可收起**：全局面板左右两列：左栏是「收起按钮 + 圆桌会议标题块」+ 下方会议清单；主区**单标题行**同时承载会议名/模式与状态徽章/轮次，以及右侧的「工作区筛选 / 刷新 / 删除会议」（窄屏时会议名省略，按钮不换行）；下方是拓扑画布与常驻的资料栏。整体统一 16px 间距刻度。收起按钮是与 DSH 侧栏同款的分栏方框图标，带 `aria-expanded` / `aria-controls` 与可见焦点环。收起后**左栏整块不再渲染、不留窄竖条或分割线**，只在标题行最前面把**圆桌 logo 当展开按钮**（与会议名同一行）；点击即展开左栏。收起只是当前页布局状态（不写设置、不改会议数据、不丢选中）。**右侧资料栏是看资料的主区域，保持常驻、不提供收起开关**（仍可用设置页的面板显示开关逐块隐藏）。右侧「专家」卡只列专家与状态（角色全文在可展开的「分工」里，避免重复），左栏会议名可显示两行。
| 能力 | 说明 |
| --- | --- |
| **专家管理界面** | 右栏「＋」直接加/删专家、从模型下拉选厂商；改动记入 `user-actions.jsonl`，主持人下一轮自动执行，UI 与主持人认知同步。 |
| **角色预设一键填充** | 专家管理表单顶部多了一个「角色预设」下拉：选中即自动填好角色说明与 provider/model（专家 key 仍由你填）。预设为空时给出"去设置页新建"的指引。 |
| **右栏面板显示开关** | 设置 → 圆桌会议 → 「右栏面板显示」：**点亮的圆圈 = 显示、暗掉的 = 隐藏**（专家 / 分工 / 知识库 / 已选 skill / 发言记录 / 分针记录 / 产出文件）。关掉不常看的面板，右栏立刻变短（拓扑页本身不放提示框，保持工整）。 |
| **知识库（阅览版）** | 填一个文件夹路径即列出文件与格式；专家需要资料时由主持人按需读取转交，不整库搬运，避免 Token 双倍消耗。 |
| **会议删除** | 右栏一键删除会议（确认弹窗 + 磁盘彻底删除 + 连带清理专家子代理）。 |
| **互通开关** | 设置里可只显示当前对话开的会议，或查看工作区全部会议。 |

## 安装（一分钟）

> [!NOTE]
> 需要已安装 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（**0.4.0-rc.2+**）。
>
> 版本坐标以 `package.json` 为准：插件 `1.0.0-rc.22`、宿主基线 `0.4.0-rc.2`。
> 上一个**破坏兼容**的宿主变更：
> - `0.2.0-rc.2`：`settings` 重构为 `SettingsForms`，插件不再能注册自己的配置命名空间 → 偏好改为自管；`MessageSourceMap` 移除 catch-all 的 `plugin` kind → 本插件自声明 `roundtable` kind。
> - `0.2.1`：子代理契约从 `startContinuable` 换成 `startActivation`。
> - `0.2.2-rc.5`：`startActivation` 的 spec 扁平化。
> - **`0.2.3-alpha.4`（v1.0.0-rc.17 适配）**：本地子代理提供方改用 `continuable: true` 声明（移除 `prepareContinuable()`）；`subagents.listChildren()` 改为 `listDescendants()`；`interruptByParent` 改为 `interruptByUser`；宿主包要求 `cordis ~4.2.1`。更早的宿主不再受支持。
> - **`0.4.0-rc.2`（v1.0.0-rc.20 适配）**：`Workspace.path` 被移除（改用 `environments.mainDirectory(defaultEnvironmentId)`）；`connection.requestRejection()` 被移除（Web 路由改用宿主 `auth` 策略 / `webserver/authorize`）；`agent/request-error` 改为 `agent/request-finish`；`MessageSourceMap` 声明改到 `@deepseek-ai/dsh-llm/types`；Connection RPC 失败结果要求 `error.details`；宿主包要求 `cordis ~4.3.0`。

```sh
dsh plugin --profile web add @y9931666/dsh-plugin-roundtable@next
```

装完**重启 DSH**（关窗口 → 重新启动）→ 刷新 Web UI → 设置 → 圆桌会议能读出默认值即可。

> [!IMPORTANT]
> **包名是 `@y9931666/...`，不是历史文档里的 `@huanlin/...`。** 作者手上的 npm 账户是
> `y9931666`，而 `@huanlin` 这个 scope 属于**另一个用户**（他也在发 DSH 插件）。
> 历史 release-notes 里 `@huanlin/dsh-plugin-roundtable` 的安装命令一律不可用。
>
> **这一版是预发布（`1.0.0-rc.22`），所以装的时候要带 `@next`。** npm 对带预发布后缀的
> 版本不会更新 `latest` 标签，`dsh plugin add @y9931666/dsh-plugin-roundtable` 可能拿到旧版
> 或报找不到；`@next` 就是本插件预发布版的固定入口。稳定版发布后才可以省掉 `@next`。

**从源码构建**（要改源码时用；本地安装链接当前目录）：

```sh
git clone https://github.com/9931666/dsh-plugin-roundtable
cd dsh-plugin-roundtable
pnpm install
pnpm build
dsh plugin --profile web add .
```

装完**重启 DSH**（关窗口 → 重新启动）→ 刷新 Web UI → 设置 → 圆桌会议能读出默认值即可。

**从旧版升级**：宿主必须先升到 **0.4.0-rc.2**；然后 `git pull && pnpm install && pnpm build`，重启 DSH。历史会议记录（`.roundtable/`）数据格式未变，可直接沿用；从更早版本（0.1.x 宿主时代）跨上来的会议建议先导出留档。

> ⚠️ **偏好位置变了**：从宿主 `settings.yaml` 的 `roundtable` 命名空间搬到
> `<DSH_HOME>/roundtable/preferences.json`。旧命名空间里的值**不会自动迁移**，
> 到「设置 → 圆桌会议」重设一次即可（不设也能用，默认值与旧版一致）。

### 更新到最新版

```sh
git pull && pnpm build
```

插件以 `link:` 挂在本地目录上，重建后**重启 DSH** 即可。刷新 Web UI 后，直接在对话里用自然语言开会：

> 开个圆桌会议，评审 v0.5 的架构方案，从性能、安全、成本三个角度各安排一位专家，最后给我一份汇总报告。

或指定平等辩论模式：

> 用多模型平等模式开一场辩论会，议题是「单体 vs 微服务」，每位专家可以互相反驳，最多 3 轮，最后让我拍板。

或发起红队评审：

> 方案已定稿，开个针锋相对评审，拉两位红队专家专门挑毛病。

## 使用界面

- **聊天**：自然语言直接触发即可（例：「开个圆桌会议讨论 X」「让几个专家辩论 Y」「用 RoundTable 决定 Z」）。**本插件不提供 `/roundtable` 斜杠命令**——V1 规格书里列过这个入口，但从未实现，本版明确不做，也不再承诺。
- **「圆桌会议」Tab**：会话视图顶部切换，实时拓扑图 + 预算进度 + 网关摘要；拖拽连线、右键改通道方向。
- **设置页**：设置 → 圆桌会议，配置默认协作模式/预算、专家回答限制、skill 传递方式、右栏面板显示、**自建角色/阵容预设**、**工具库**、**专家提示词与回答格式**、**任务分配偏好（给主持人）**与红队风格。侧边栏「会议设置」入口可重新打开三栏设置卡（或只读查看最近一次已确认设置）。

## 协作模式

| | 主持人统筹 `orchestrated` | 多模型平等 `egalitarian` | 针锋相对 `redteam` |
| --- | --- | --- | --- |
| 主持人角色 | 决定谁发言、转达观点、语义仲裁 | 退居发牌 + 计时 + 裁判 | 记录议题与方案、收集红队观点 |
| 专家之间 | 都经由主持人 | 直达消息互相辩论 | 都经由主持人 |
| 连线含义 | 协作关系声明 | 允许互发消息的通道 | 协作关系声明 |
| 终止方式 | 主持人判断完成 | 轮数 / Token 预算超限自动闭麦 | 主持人判断完成 |

选择「多模型平等」时，界面会弹出安全限制设置（最大轮数、最大 Token 量），超限即闭麦暂停。选择「针锋相对」时，charter 自动附加红队评审协议（只挑毛病、不给替代方案）。

## 配置

默认配置开箱即用。Profile 可覆盖：

```yaml
- id: roundtable
  config:
    stateDir: .roundtable        # 会议状态目录（工作区下）
    memberProvider: spawn        # 专家节点子代理后端（spawn / fork）
    maxNodes: 8                  # 单场会议专家上限
    defaultMode: orchestrated    # 默认协作模式
    memberMaxDepth: 1            # 专家再委派深度上限
    promptSectionOrder: 116      # 使用策略提示段顺序
```

运行时偏好（默认模式与预算默认值、专家回答限制）在「设置 → 圆桌会议」中修改，持久化到 **`<DSH_HOME>/roundtable/preferences.json`**（插件自管 —— 宿主 `0.2.0-rc.2` 起 `settings` 服务不再接受插件注册配置命名空间，见 [`release-notes/v1.0.0-rc.2.md`](release-notes/v1.0.0-rc.2.md)）：

| 偏好 | 默认 | 说明 |
| --- | --- | --- |
| 默认协作模式 | `orchestrated` | 主持人统筹 / 多模型平等 / 针锋相对 |
| 最大轮数 / 最大 Token | 10 / 200000 | 会议预算，超限闭麦 |
| 互通开关 | 开 | 只看当前对话会议 / 看全部 |
| **专家每轮输出上限（token）** | 0（不限制） | 专家组模型 `max_tokens` |
| **专家每轮最多意见数** | 0（不限制） | 专家 prompt 约束 |
| **反馈开关** | 开 | 会议结束后是否询问 1 键有用度（关闭即永久不再弹） |
| **skill 传递方式** | 主持人中转 `relay` | skill 由主持人读后转交 / 专家自行用 `skill` 工具加载（`direct`） |
| **设置卡 / 高级默认值** | M1–M6 默认 | 三栏卡按场覆盖；高级开关默认：工具库关、KB 限额关、方向决策开、提示词覆盖关、路由偏好关、KB 整理提醒开；「保存为默认」只写会议无关默认项（不写名称/目标/KB 路径/skills/阵容） |
| **工具库** | 关，默认集合为空 | 适配器工具放 `<DSH_HOME>/roundtable/tools/`；`toolDefaults` 标记新会议默认带入；设置卡可逐专家覆盖 |
| **提示词默认选择** | 标准格式 + 官方片段 | `promptDefaults`（回答格式、片段、总纲片段、红队风格、逐专家覆盖）；创建会议时冻结 `Meeting.promptSnapshot` |
| **路由偏好** | 关，规则为空 | `routingPreferences`（标签/说明/provider/model/可选推理强度/启停）；仅在本场 `advanced.routing.enabled=true` 时注入主持人提示 |
| **知识库读取限额 / 信任文件夹** | 关；小文件 < 1 MiB；每文件 5 次；无信任文件夹 | 单场 `kbGuard`；计数 `kb-reads.json`；超额经 `userQuestions` 审批；只约束 `roundtable_kb_read`（软约束） |
| **知识库整理提醒** | 开 | `kbReminder`；检测 `AI-INDEX.md` / `INDEX.md` / `index.json`；可复制模板 + 生成 `AI-INDEX.md` 草稿 |

## 工具一览（模型可见协议）

| 工具 | 作用 |
| --- | --- |
| `roundtable_plan_meeting` | **开会第一步**：创建待确认草案并显示 Web 三栏设置卡（左栏可改、中栏阵容/资料只读、右栏目标只读），阻塞等用户确认；无 Web 心跳时回退宿主 Markdown `userQuestions` 卡。返回 `approved`+`plan_id` / `revise`（附意见与 `changes`）/ `cancelled` / `unavailable`。**不创建会议**。 |
| `roundtable_create` | 建会，调用者成为主持人；支持 `plan_id`（确认值优先且一次性消费）或显式参数（`name`/`goal`/`mode`/`max_rounds`/`max_tokens`/`kb_path`/`skills`/`skill_delivery`/`advanced`），并冻结 `advanced` 与 `promptSnapshot` |
| `roundtable_add_node` / `remove_node` | 增删专家节点（可续聊子代理 + 总纲 persona）；`add_node` 可选 `reasoning_effort`（取值由模型能力定义，不传即继承主持人）与 `prompt`（专家补充定位：只放宽专长，不放宽总纲红线） |
| `roundtable_connect` / `disconnect` | 建/删连线（单向 / 双向） |
| `roundtable_speak` | 发言写入会议记录（可定向，不填交网关） |
| `roundtable_send_message` | 直达消息。主持人↔专家、专家→汇总网关始终可用；平等模式下专家之间只有存在匹配的边才能发送（forward 单向 / bidirectional 双向）。统筹与红队模式仍由主持人中转 |
| `roundtable_summarize` | 拉取汇聚网关结构化摘要 |
| `roundtable_request_decision` | 暂停会议、请求人类决策。可选 `scope`：`direction`（默认；本场方向开关关闭时被硬拒）/ `review`（强制人工审批，不受该开关影响）；可选 `claim_ids`：用户拍板后**自动结算**对应主张并记为「用户裁决」，读不懂/没回应的保持未裁决 |
| `roundtable_tool_save` | 保存/更新工具库适配器（manifest + 可选脚本/README），标记为草稿待设置页审核（不运行） |
| `roundtable_tool_call` | 在当前会议调用选中的适配器工具（`name`、`arguments`）；guard + 工具二次校验，首次/高风险调用审批，写入 `tool-calls.jsonl` 审计 |
| `roundtable_route_expert` | 仅主持人：显式切换现有专家节点的模型路由（`name`=节点 key，`provider`、`model`，可选 `reasoning_effort`/`reason`/`rule_tag`）；经宿主 `selectModel`，成功后更新节点与 `routeHistory`，失败不改旧路由；新路由从专家下一步生效 |
| `roundtable_claim` | **决策账本**：登记一条主张（proposal / risk / question）。主持人或专家均可用（参与者校验）；`needs_decision=true` 让专家请求人拍板，主持人下一轮冒泡成决策卡。按内容幂等 |
| `roundtable_adjudicate` | **仅主持人**记录主持人自己的裁决（accepted / rejected / parked），**理由必填**。不再提供 `adjudged_by` 参数——专家不能调用；“用户裁决”只能由真实决策卡回答结算写入。已裁决主张不可覆盖 |
| `roundtable_status` | 会议全景（节点活动、连线、预算、待决策、待办行为记录、**知识库缓存命中/失效**、**决策账本与未裁决主张**、**专家上下文压力**） |
| `roundtable_actions_clear` | 清空用户的待办行为记录（UI 改专家后主持人执行完清空）；返回 `{cleared, malformed}`，`malformed > 0` 表示有操作因坏行丢失、必须告知用户 |
| `roundtable_set_budget` | 调整预算 / 闭麦恢复 |
| `roundtable_proxy_think` | 代理思考：导演为黑盒模型做思考铺垫 + 参数翻译 |
| `roundtable_start_review` | 发起针锋相对评审：记录用户问题与主持人方案（首轮 reviewPass=1；上一轮 done 后再调 = 新一轮复审，需不超过 maxReviewPass=3，超上限须 `user_approved_extra_pass=true`） |
| `roundtable_collect_review` | 收集红队专家发言为观点（LLM 拆分含证据分级，失败本地兜底）；评审记录就绪，评审窗口由你点击徽标/按钮打开 |
| `roundtable_finish_review` | 结束本轮评审（→ done），附修订说明；闭环复审由此进入下一轮 |
| `roundtable_export_review` | 导出完整评审记录（多轮/观点/表态/驳回理由/修订对照）为 Markdown 交付物 |
| `roundtable_export_meeting` | `format="brief"`（默认）导出**一页式决策收口报告**（已采纳决定 + 依据 + 裁决者、未决/驳回/搁置、人类决策卡、评审异议、下一步行动、阅读边界）到 `<meetingDir>/export-brief.md`。`format="full"` 导出**整场会议档案**到 `export.md`（元数据、逐轮发言、评审、用户调整）；`save: false` 只取文本。 |
| `roundtable_kb_digest` | 记下某个知识库文件的要点摘要（插件自己 `stat` 出 `size`/`mtime` 作失效键）；下次 `roundtable_status` 显示 `[HIT]` 即可复用而不重读 |
| `roundtable_kb_read` | 知识库中介读取（主持人与专家均可用）：相对路径（可选 1-based `offset`/`limit`，默认 200 行、上限 500 行）；真实路径逃逸拒绝；小文件/信任文件夹直接放行；其余按会议+文件计数（`kb-reads.json` 持久化、主持人与专家共享）；超额经用户审批（允许这一次 / 本场该文件不再询问 / 拒绝；60 秒超时/离线拒绝）；返回正文与 `decision/counted/limit/used/remaining` 元信息 |
| `roundtable_close` | 结束会议（记录保留） |

## 使用边界与注意事项

- **一个主持人同一时间只能带一场活动会议**：新开会前先 `roundtable_close`。
- **专家是回合制子代理**：消息唤醒 → 干一整轮 → 空闲；「辩论」是消息驱动的异步轮流对话，不是实时并发。
- **子代理的最终回复不可被程序直接读取**：专家必须通过 `roundtable_speak` 把产出写入会议记录，汇聚网关与主持人从记录读取。这是协议约束，不是 bug。
- **设置卡片**：Web 端是 rc.21 的三栏设置卡（左栏可编辑基础/高级参数，中栏阵容/资料与右栏目标只读；「仍需修改」把意见交给主持人重建草案；「保存为默认」只写会议无关默认项）。它注册为全局 `shell.overlay`，也可从侧边栏「会议设置」重新打开；无 Web 客户端时回退宿主 `userQuestions` Markdown 卡。
- **rc.21 不接 MCP**：工具库只运行自定义/适配器工具（文件夹 manifest + 子进程 JSON 协议），不接 MCP 服务器。
- **知识库读取限额是软约束**：只约束 `roundtable_kb_read`，不硬拦宿主 `read/grep/glob/pwsh`（由提示词引导主持人与专家走中介读取）；小文件/信任文件夹/阈值只对通过该工具的完整读取生效；工具库调用次数不受此限额约束。
- **拓扑图工作路线增强暂缓**到后续版本（本版只做评审窗口不再自动弹出）；提示词自定义只开放专家/红队 persona、回答格式与少量可选总纲补充片段，主持人 usage/工具说明/安全基线不可改；不做蓝队/辩论改版与专家四分类。
- **skill 由 DSH 原生发现**：插件不做导入动作，只读 `ctx.skills` 清单与正文；导入 = 把 skill 文件放进官方目录。若宿主未挂载 skill 服务，卡片上的清单为空、`direct` 模式自动降级为"不要调用 `skill` 工具"，插件本身照常工作。
- **会议已选 skill 在创建时固化**：会议中途无法改会议的 skill 清单；需要新资料时走 `relay` 路径由主持人转交。
- **人类决策依赖 `userQuestions` 服务**（标准 Web profile 自带）；其他 profile 若无此服务，决策功能不可用，设置卡片会返回 `decision="unavailable"` 让主持人改用文字确认。
- **状态为文件级持久化**：单 DSH 进程内串行操作；**多进程同时改同一会议不保证一致**，请勿在多个 DSH 实例中开同一场会。
- **删会议 = 删整个 `.roundtable/<id>/` 目录**：不可恢复，删除前确认。
- **第三方模型要显式指定**：拉取 zai / GLM 等厂商专家时，在 UI 下拉或消息中说明 provider/model（如 `zai/glm-5.2`），否则可能路由失败或模型不符。

### 已知限制（迭代中）

| 限制 | 影响 | 现状 |
| --- | --- | --- |
| **跨 Session 越权（A1）** | RPC 通道（`connection` 与插件自有 web 路由）**不暴露调用者的 session 身份**，因此同进程内其他会话只要知道会议 id，理论上就能调用该会议的读写端点（改连线、改知识库路径、评审表态、专家增删队列）。现有防线是「会议归属校验 + 状态机校验」，**不是身份校验**。 | **本版接受现状**：单人 / 单工作区使用无实际影响。多人共用同一 DSH 实例、或不信任同实例其他会话时，请把该实例视为同一信任域。彻底收紧需要宿主 `connection` 暴露调用者身份，属后续版本。 |
| Host 侧并发写竞态 | 插件生命周期事件（stop/dispose）与会议文件写操作并发时，理论上可能交错写入 / 丢行 | 已知风险暂缓；单进程内的会议级写操作已由 `withMeetingLock` 串行化，正常使用基本不会触发 |

> **v0.2.35 已修复**（原「已知限制」条目）：`user-actions` 的清空原先是非原子的直接截断——崩溃或与 UI 追加交错时可能留下半行 JSON，而读取侧**静默跳过**，那条用户操作就永久消失且无人知道。现在追加与清空共用一把串行锁、都走「同目录 tmp + rename」的原子写；清空时若确实读到坏行，会通过返回值 `malformed` 暴露出来，主持人必须如实告知用户。

## 评审与反馈设计（v0.2.2）

- **闭环复审**：`maxReviewPass=3`（首轮 + 最多 2 次复审）。每轮用户表态后主持人修订方案并 `roundtable_finish_review`（附修订说明）；复审只核对上一轮已认定缺陷是否修复。想突破 3 轮上限，必须用户显式同意（工具参数 `user_approved_extra_pass=true`），否则拒绝——防无限循环。
- **驳回必填理由**：前端驳回会先要求填理由；留空会失败。理由随 user-action 回传给主持人，修订方案时可逐条回应"为何驳回"。
- **反馈隐私边界**：`feedback.jsonl` 仅含协作模式、专家 provider/模型、轮数/Token、时间戳与用户主动填写的说明，**不含任何对话/发言内容**；建议把该文件加入工作区 `.gitignore`；设置页可随时一键清空或关闭询问。

## 开发

```sh
pnpm install
pnpm typecheck    # 双端 tsc：host（tsconfig.json）+ client（tsconfig.client.json）
pnpm test         # 零依赖 node --test：Node 24 原生剥离类型，直接 import src/*.ts
pnpm build        # typecheck + tsdown（lib/index.js + lib/client.js）+ 双端 .d.ts
pnpm test:inline  # 同上，但测试在同一进程内跑（不 spawn 子进程 / 不占用管道）
node scripts/generate-logos.mjs   # 替换 src/client/assets/logos/ 下图片后重跑，再 pnpm build
```

> `pnpm test` 用的是 Node 标准测试运行器（每个测试文件一个子进程）。在**禁止子进程管道**的环境里（例如 DSH 自带沙箱）它会以 `spawn EPERM` 失败——那是环境限制，不是测试失败；改用 `pnpm test:inline` 即可（需要 Node ≥ 22.8）。

### 工程门禁

```sh
pnpm compatibility   # 宿主支持矩阵一致性：矩阵 / devDeps / peer / 源码能力清单
pnpm verify:package  # 发布门禁：files、入口文件、.ts 残留、README 版本徽章与 package.json 一致
pnpm doctor          # 只读诊断：宿主与插件版本、混装、cordis 实例同一性
pnpm release         # 发布护栏：渠道判定、防 latest 倒退、latest 停滞提示、产物 SHA-256（不自动发布）
pnpm guard:lockfile  # pnpm-lock.yaml 与 package.json 的 @deepseek-ai/* 依赖逐项一致
pnpm publish:guard   # 串起上面全部：lockfile → compatibility → verify:package --strict → release
```

> `publish:guard` **不含** `pnpm test` 与 `pnpm typecheck`。发布前请自己先跑一遍这两条
> （或记住：CI 的 `npm publish` 会在 `pnpm install --frozen-lockfile` 处重建产物，但
> 不会跑测试）。`guard:lockfile` 挡的正是"lock 过期 → CI 的 frozen-lockfile 直接失败"，
> 这一条曾经让整条发布通道静默失效过。

**宿主基线是唯一真话**：`compatibility.json` 的 `recommendedHost` 决定
`package.json` 的 devDependencies 该指向哪一版——它决定使用者 `pnpm install`
之后拿到哪一版**类型**。改基线时四处一起改，`pnpm compatibility` 会替你验证。

**宿主升级后的固定动作**（详见 [`docs/host-contract.md`](docs/host-contract.md)）：

1. 改 `compatibility.json` 的 `recommendedHost` 与 `package.json` 的
   `roundtable.hostBaseline`；
2. 同步 devDependencies 到该版本，`pnpm install`；
3. `pnpm typecheck && pnpm test`；
4. `pnpm doctor` —— **先看混装与 cordis 同一性**，再怀疑 API 破坏；
5. `pnpm compatibility && pnpm verify:package`；
6. 重建 `lib/`；**宿主半体的改动需要重启 DSH**。

> ⚠️ **cordis 必须是同一个物理副本**。宿主与插件各带一份 `@deepseek-ai/cordis`
> 时，TypeScript 会当成两个模块，`declare module` 的 Context 声明合并失效，
> 表现为编译期大片 `Property 'subagents' does not exist on type 'Context'`。
> 这**不是** API 破坏——`pnpm doctor` 会直接告诉你是不是混装。

### 发布（npm + GitHub Release）

> **本插件的发行渠道是 npm**，包名 `@y9931666/dsh-plugin-roundtable`；GitHub Release
> 同时打，用来留档与通知。

```sh
pnpm build && pnpm publish:guard                     # 全绿才算可发
npm publish --tag next                               # 预发布必须显式给 tag（npm 11 起不再自动推断）
git tag v<version> && git push origin v<version>     # GitHub Release 的触发点
```

- **渠道规则与本项目的政策**：带 `-` 的版本（`1.0.0-rc.N`）一律发 `next`；稳定版才进
  `latest`。**官方出正式版之前不发稳定版**，所以这里永远带 `--tag next`。
  CI（`.github/workflows/publish.yml`）同样按版本后缀显式计算 tag，与 `release.mjs` 一致。
- `scripts/release.mjs` 只做**产物快照**：渠道判定、防 latest 倒退、**latest 停滞提示**、
  产物 SHA-256 与候选 `.tgz`（写在系统临时目录）。它**不调用 npm，也不会替你发布**
  —— `npm publish` 那一步永远由人显式执行。
- **先构建再发布**：`lib/` 不进 git（`.gitignore` 排除了它），`npm publish` 打的是
  你本地磁盘上的 `lib/`。忘了 `pnpm build` 就会把上一次的旧产物发出去。
- **想让默认安装跟上预发布版**：`npm dist-tag add @y9931666/dsh-plugin-roundtable@<version> latest`。
  不做这一步，`latest` 会停在旧版，按 `dist-tags.latest` 采集的插件市场也会一直显示旧版本。
- 用户端装预发布版要带 `@next`：`dsh plugin --profile web add @y9931666/dsh-plugin-roundtable@next`。
- 本机若 `pnpm install` 报 `ERR_SQLITE_ERROR / unable to open database file`，
  那是 pnpm store 数据库不可用（不是依赖问题）：换一个可写的 store 路径，
  或在能跑 pnpm 的机器上重装后同步 `node_modules`。此状态下也可以直接运行
  `scripts/*.mjs`（它们不依赖 pnpm）。

### 卸载与数据清理

卸载插件**不会**删除你的会议记录、偏好与自定义资产，它们留在下面这些位置，需要你自己决定删不删：

| 位置 | 内容 | 说明 |
|---|---|---|
| `<工作区>/.roundtable/<会议 id>/` | `meeting.json`、`transcript.jsonl`（**完整对话正文**）、`review.json`、`user-actions.jsonl`、`kb-reads.json`、`tool-calls.jsonl`、`export*.md` | 每个用过的工作区各一份；`.gitignore` 已忽略，但**含敏感内容**，不再需要时请手动删除 |
| `<DSH_HOME>/roundtable/preferences.json` | 默认模式/预算、界面入口开关、角色/阵容预设、工具/提示词/路由默认值、会议高级默认值 | 全局偏好，卸载后可删 |
| `<DSH_HOME>/roundtable/tools/` | 自定义/适配器工具文件夹（`manifest.json` + 适配器脚本 + README） | 用户工具库，卸载后可删 |
| `<DSH_HOME>/roundtable/prompts/user/` | 用户提示词片段/副本（`manifest.json` + `*.md`） | 用户提示词自定义；官方片段在插件包内 |
| `<工作区>/feedback.jsonl` | 匿名反馈（评分与可选备注） | 工作区级，卸载后可删 |

插件的 web 路由（`/plugins/dsh-plugin-roundtable/state` 与 `/rpc`）通过 `ctx.effect`
注册，**卸载时会自动撤销**，不需要手动清理。

## 许可证

[MIT](./LICENSE)
