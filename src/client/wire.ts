/**
 * Wire types shared by the browser topology tab: the meeting snapshot served
 * by `/plugins/dsh-plugin-roundtable/state` and the RPC result envelope.
 * @module dsh-plugin-roundtable/client/wire
 */

/** One RPC response envelope (structurally compatible with the host's RpcResult). */
export type RpcEnvelope<T> =
  | { ok: true; value: T; error?: never }
  | { ok: false; error: { code: string; message: string; details?: unknown }; value?: never }

/** A tiny typed RPC caller over the plugin's own web route. */
export type RpcCaller = <T>(endpoint: string, payload: unknown) => Promise<RpcEnvelope<T>>

/**
 * POST one RPC call to the plugin's OWN web route.
 *
 * That route is mounted through the same `webServer` registration as the
 * snapshot route, so the browser reaches it even when the host's generic
 * connection channel is not mounted — which is what made the settings page
 * report 「读取设置失败」. An unreachable or malformed answer is reported as a
 * failure envelope instead of a rejected promise.
 *
 * DSH 0.4.0-rc.2：路由鉴权由宿主 WebServer + Connection 统一完成（同源
 * `dsh-auth-*` Cookie）。这里显式带上同源凭据，确保浏览器请求通过认证。
 */
export async function callRpc<T>(endpoint: string, payload: unknown, signal?: AbortSignal): Promise<RpcEnvelope<T>> {
  try {
    const response = await fetch('/plugins/dsh-plugin-roundtable/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint, payload }),
      cache: 'no-store',
      credentials: 'same-origin',
      ...(signal === undefined ? {} : { signal }),
    })
    const body = await response.json() as unknown
    const envelope = body as RpcEnvelope<T> | null
    if (envelope === null || typeof envelope !== 'object' || typeof envelope.ok !== 'boolean') {
      return { ok: false, error: { code: 'internal', message: `roundtable rpc route returned ${response.status}` } }
    }
    return envelope
  } catch (error: unknown) {
    return { ok: false, error: { code: 'internal', message: error instanceof Error ? error.message : String(error) } }
  }
}

export interface WireNode {
  id: string
  key: string
  role: string
  provider: string
  model: string
  status: string
  activity: string
}

export interface WireEdge {
  id: string
  from: string
  to: string
  direction: string
}

export interface WireBudget {
  maxRounds: number
  maxTokens: number
  usedRounds: number
  usedTokens: number
  /** 第 3 批：provider 上报的真实用量（0 = 此刻不可测）。 */
  usedTokensReal?: number
}

export interface WirePendingDecision {
  id: string
  question: string
  options: string[]
}

/** One pending user action recorded by the Web UI, awaiting the captain. */
export interface WirePendingAction {
  id: string
  kind: string
  nodeKey: string
  role: string
  provider: string
  model: string
  text: string
}

/** Model entry for the expert-management dropdown (from host llm catalog). */
export interface WireModelOption {
  id: string
  name: string
}

/** Provider entry with its advertised models for the expert-management dropdown. */
export interface WireProviderOption {
  id: string
  name: string
  models: WireModelOption[]
}

export interface WireMessage {
  id: string
  from: string
  to: string
  ts: number
  /** 发言类型：代理思考链在流线上应有不同呈现（缺省 = speech）。 */
  kind?: string
}

/** One knowledge-base directory entry (阅览版: name/kind/format/size only). */
export interface WireKbEntry {
  name: string
  kind: 'file' | 'dir'
  ext: string
  size: number
  mtimeMs: number
}

/** Knowledge-base listing returned by `roundtable/kb.list`. */
export interface WireKbListing {
  path: string
  configured: boolean
  error: string
  files: WireKbEntry[]
}

/** M6：知识库索引草稿预览/写入结果。 */
export interface WireKbIndexDraft {
  written: boolean
  root: string
  index_file: string
  index_path: string
  existing_indexes: string[]
  content: string
  file_count: number
  truncated: boolean
}

/** 观点证据分级（C1）：repro=可复现步骤；argument=论证链。 */
export interface WireReviewEvidence {
  kind: 'repro' | 'argument'
  text: string
}

/** 针锋相对评审：一个观点（V0.2.2 三态 + 拆分）。 */
export interface WireReviewViewpoint {
  id: string
  utteranceId: string
  nodeKey: string
  content: string
  /** 三态：pending/endorsed/rejected。 */
  status: 'pending' | 'endorsed' | 'rejected'
  /** 兼容派生（旧视图仍可读）：status === 'endorsed'。 */
  endorsed: boolean
  /** 派生：status === 'rejected'。 */
  rejected: boolean
  /** 驳回理由（C2：驳回必填；前端在 rejected 状态下展示）。 */
  rejectReason?: string
  /** 证据分级（C1）。 */
  evidence?: WireReviewEvidence
  /** 原文引用子串（拆分观点可能有）。 */
  quote?: string
  /** 维度标签（默认"其他"）。 */
  dimension: string
  /** 发言内序号：0=整条未拆分。 */
  seq: number
}

/** 针锋相对评审记录（快照携带，前端弹窗数据源）。 */
export interface WireReview {
  status: string
  reviewPass: number
  maxReviewPass: number
  question: string
  plan: string
  viewpoints: WireReviewViewpoint[]
}

/** 一条匿名反馈（E1/E3：设置页列表展示）。 */
export interface WireFeedbackEntry {
  id: string
  ts: number
  meetingId: string
  mode: string
  providers: string[]
  models: string[]
  usedRounds: number
  usedTokens: number
  rating: 'good' | 'meh' | 'bad'
  note?: string
}

export type WireToolRisk = 'read' | 'network' | 'write' | 'destructive'
export type WireToolStatus = 'draft' | 'verified' | 'invalid'

/** 工具库 manifest（与 host `ToolManifest` 同形）。 */
export interface WireToolManifest {
  schemaVersion: number
  id: string
  name: string
  description: string
  interfaceSummary?: string
  source: string
  command: string[]
  parameters: Record<string, unknown>
  risk: WireToolRisk
  timeoutMs: number
  env?: string[]
  workspaces?: string[]
  status: WireToolStatus
  lastVerifiedAt: number
  lastError?: string
}

/** 工具库详情（设置页编辑用）。 */
export interface WireToolDetail {
  manifest: WireToolManifest
  dir: string
  scriptName: string
  script: string
  readme: string
  rawManifest?: string
  error?: string
}

/** 待确认设置卡里的专家（只读展示用）。 */
export interface WireDraftExpert {
  key: string
  role?: string
  provider?: string
  model?: string
  prompt?: string
}

/** 单场高级设置快照（与 host `MeetingAdvancedSettings` 同形）。 */
export interface WireAdvancedSettings {
  tools?: { enabled: boolean; selectedIds: string[]; perExpert?: Record<string, string[]> }
  directionGate?: boolean
  kbGuard?: { enabled: boolean; smallFileBytes: number; defaultLimit: number; trustedFolders: string[] }
  prompts?: {
    enabled: boolean
    answerFormat?: string
    customAnswerFormat?: string
    fragmentIds?: string[]
    charterFragmentIds?: string[]
    perExpert?: Record<string, string[]>
  }
  routing?: { enabled: boolean }
  redteamStyle?: 'objective' | 'emotional'
  kbReminder?: boolean
  feedbackEnabled?: boolean
}

/** 待确认/已确认的设置卡草案（与 host `MeetingDraft` 同形）。 */
export interface WireMeetingDraft {
  name: string
  goal: string
  mode: 'orchestrated' | 'egalitarian' | 'redteam'
  maxRounds: number
  maxTokens: number
  kbPath: string
  skills: string[]
  skillDelivery: 'relay' | 'direct'
  experts: WireDraftExpert[]
  advanced?: WireAdvancedSettings
}

/** 全局高级默认值（保存为默认时写回 `meetingDefaults`）。 */
export interface WireMeetingDefaults {
  tools: { enabled: boolean; selectedIds: string[] }
  directionGate: boolean
  kbGuard: { enabled: boolean; smallFileBytes: number; defaultLimit: number; trustedFolders: string[] }
  prompts: {
    enabled: boolean
    answerFormat?: string
    customAnswerFormat?: string
    fragmentIds?: string[]
    charterFragmentIds?: string[]
  }
  routing: { enabled: boolean }
  redteamStyle: 'objective' | 'emotional'
  kbReminder: boolean
  feedbackEnabled: boolean
}

/** M4：全局提示词默认选择（与 host `PromptDefaults` 同形）。 */
export interface WirePromptDefaults {
  answerFormat: 'standard' | 'concise' | 'evidence' | 'custom'
  customAnswerFormat?: string
  fragmentIds?: string[]
  charterFragmentIds?: string[]
  redteamStyle: 'objective' | 'emotional'
  perExpert?: Record<string, string[]>
}

/** M4：提示词片段（官方/用户，含正文）。 */
export interface WirePromptFragment {
  id: string
  name: string
  description: string
  category: 'persona' | 'charter' | 'redteam'
  defaultOn: boolean
  locked: boolean
  appliesTo: string
  order: number
  file: string
  source: 'official' | 'user'
  text: string
  hasUserCopy?: boolean
}

/** M5：一条给主持人的任务分配路由偏好规则（与 host `RoutingPreference` 同形）。 */
export interface WireRoutingPreference {
  id: string
  tag: string
  description: string
  provider: string
  model: string
  reasoningEffort?: string
  enabled?: boolean
}

export interface WirePlanSkill {
  name: string
  description?: string
}

export interface WireInheritedRoute {
  provider?: string
  model?: string
}

/** 一条待确认草案（`roundtable/plan.pending` 的 `pending[]` 项）。 */
export interface WirePendingPlan {
  planId: string
  captainSessionId: string
  workspace: string
  draft: WireMeetingDraft
  revised: boolean
  changes: string[]
  availableSkills: WirePlanSkill[]
  inheritedRoute?: WireInheritedRoute
  kbHasIndex?: boolean
  createdAt: number
  expiresAt: number
}

/** 最近一次已确认草案（无 pending 时侧边栏只读展示）。 */
export interface WireConfirmedPlan {
  planId: string
  captainSessionId: string
  workspace: string
  draft: WireMeetingDraft
  confirmedAt: number
  expiresAt: number
}

export interface WireUtterance {
  id: string
  from: string
  to: string
  text: string
  ts: number
  round: number
  /**
   * 发言类型（2026-12-13 修）：**此前这个字段根本没穿过快照边界**，
   * 于是界面在结构上无法区分「代理思考链」与普通发言 —— 插件宣传
   * "黑盒模型也有透明思考链"，但用户看到的是混在一起的普通消息。
   *
   * 缺省（旧后端/旧快照）按 `speech` 处理，保证旧数据不炸。
   */
  kind?: string
  /**
   * 完整原文（未压缩）。界面用它解析出「当前状态 / 推理 / 核心产出 / 下一步建议」，
   * 让用户能展开看**专家是怎么想的**，而不只是看到压缩后的结论。
   * 缺省（旧后端）时展开区显示"仅旧版快照，无原文"。
   */
  full?: string
}

export interface WireMeeting {
  id: string
  name: string
  goal: string
  mode: string
  status: string
  round: number
  workspace: string
  captainSessionId: string
  /** 知识库目录（阅览版）；空 = 未设置。 */
  kbPath: string
  /** M6：知识库整理提醒开关（默认开；旧快照缺省按开）。 */
  kbReminder?: boolean
  /** R2：本次会议选中的 skill 名称清单；空 = 未选。 */
  skills: string[]
  /** R2.2/D5：skill 传递方式（relay / direct）。 */
  skillDelivery: string
  budget: WireBudget
  nodes: WireNode[]
  edges: WireEdge[]
  pendingDecisions: WirePendingDecision[]
  pendingActions: WirePendingAction[]
  review: WireReview | null
  /** 决策账本概览（2026-12-06 新增）。缺省 = 旧快照/旧会议，按"账本为空"显示。 */
  ledger?: WireLedger
  digest: string
  messages: WireMessage[]
  recent: WireUtterance[]
}

/**
 * 决策账本概览。
 *
 * 界面上**只显示计数与未裁决条目**，不显示完整账本 —— 完整表格在导出物里。
 * 这里的目的不是"展示全部"，而是让用户每次打开拓扑页都能看到那个
 * 最该被看见的数字：还有几条主张没人管。
 */
export interface WireLedger {
  total: number
  open: number
  accepted: number
  rejected: number
  parked: number
  /** 未裁决条目（截断到前若干条，完整内容看导出）。 */
  openClaims: WireClaim[]
}

/** 一条主张（界面用；与 host `MeetingClaim` 对应）。 */
export interface WireClaim {
  id: string
  by: string
  round: number
  kind: string
  text: string
  status: string
}

/** B3 用户自建角色预设（设置页维护；专家管理面板一键填充）。
 *  与 host `types.ts` 的 `RolePreset` 逐字对应。 */
export interface WireRolePreset {
  id: string
  name: string
  role: string
  /** 可选 provider 路由；必须与 model 同时存在才生效。 */
  provider?: string
  /** 可选模型名；空 = 继承主持人。 */
  model?: string
}

/** B3+ 阵容预设的一位成员（与 host `types.ts` 的 `RoleSquadMember` 对应）。
 *  阵容只回答"请哪几位专家"，不描述会议怎么开。 */
export interface WireRoleSquadMember {
  key: string
  role: string
  provider?: string
  model?: string
}

/** B3+ 阵容预设（一次套用多位专家）。 */
export interface WireRoleSquad {
  id: string
  name: string
  members: WireRoleSquadMember[]
}

export interface RoundTablePrefs {
  defaultMode: 'orchestrated' | 'egalitarian' | 'redteam'
  maxRounds: number
  maxTokens: number
  /** 互通开关：true=显示所有圆桌会议；false=仅显示当前对话开启的会议。 */
  showAllMeetings: boolean
  /** 专家每轮输出 token 上限（模型请求 max_tokens），0 = 不限制。 */
  expertMaxTokens: number
  /** 专家每轮最多提几条意见，0 = 不限制。 */
  expertMaxOpinions: number
  /** E1/E4 反馈：会议结束后是否询问轻量反馈；false = 永久关闭。 */
  feedbackEnabled: boolean
  /** R2.2/D5：skill 传递方式（relay=主持人中转；direct=专家自行调用）。 */
  skillDelivery: 'relay' | 'direct'
  /** R3：右栏隐藏的面板 id 清单；空 = 全部显示。 */
  hiddenPanels: string[]
  /** A1：画布图例已被用户关闭（true = 不显示）。默认 false。 */
  legendHidden: boolean
  /** 侧边栏主导航入口（默认 true）：导航栏「圆桌会议」入口 + 全局只读面板。 */
  sidebarEntryEnabled: boolean
  /** 会话标签页入口（默认 true）：对话页顶部「圆桌会议」标签页。 */
  conversationTabEnabled: boolean
  /** M1：侧边栏「会议设置」入口（默认 true）。 */
  setupEntryEnabled?: boolean
  /** M1：高级设置的全局默认值（设置页暂不改写，保存时由服务端保留）。 */
  meetingDefaults?: WireMeetingDefaults
  /** M2：工具库“默认带入会议”的工具 id 集合。 */
  toolDefaults?: string[]
  /** M4：提示词片段/回答格式/红队风格默认选择。 */
  promptDefaults?: WirePromptDefaults
  /** M5：给主持人的任务分配路由偏好（默认空列表）。 */
  routingPreferences?: WireRoutingPreference[]
  /** B3：用户自建角色预设（全局；不预置内置角色）。 */
  rolePresets: WireRolePreset[]
  /** B3+：用户自建阵容预设（全局；不预置内置阵容）。 */
  squads: WireRoleSquad[]
}

/**
 * Poll the meeting snapshot. Without a session id the host lists every
 * meeting under every workspace (互通开); with one it filters by captain
 * session (互通关 — only meetings started by the current conversation).
 */
export async function fetchMeetings(sessionId?: string): Promise<WireMeeting[]> {
  const query = sessionId === undefined ? '' : `?session=${encodeURIComponent(sessionId)}`
  const response = await fetch(`/plugins/dsh-plugin-roundtable/state${query}`, {
    cache: 'no-store',
    credentials: 'same-origin',
  })
  if (!response.ok) throw new Error(`roundtable state route returned ${response.status}`)
  const body = await response.json() as { meetings?: WireMeeting[] }
  return Array.isArray(body.meetings) ? body.meetings : []
}
