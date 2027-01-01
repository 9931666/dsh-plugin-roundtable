/**
 * The `roundtable_*` model-facing tools.
 *
 * The captain (the session that created the meeting) orchestrates: expert
 * nodes are continuable subagents it spawns and wakes. Nodes share the same
 * tools, speak through `roundtable_speak`, and — in egalitarian mode — message
 * each other directly. The aggregation gateway is a deterministic merge the
 * captain pulls with `roundtable_summarize`; human decisions pause the turn
 * through the `userQuestions` seam.
 * @module dsh-plugin-roundtable/tools
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { Meeting, MeetingAdvancedSettings, MeetingClaim, MeetingDecision, MeetingEdge, MeetingNode, MeetingUtterance, PromptSnapshot, ReviewRecord, RouteChange, SkillDelivery, UserAction } from './types.ts'
import { ACTIVE_NODE_STATUSES, AGGREGATOR_KEY, CAPTAIN_KEY } from './types.ts'
import {
  adjudicateClaim,
  appendClaim,
  appendClaims,
  appendUserAction,
  appendUtterance,
  clearUserActions,
  meetingDirOf,
  readClaimList,
  readClaims,
  readKbDigest,
  readMeeting,
  readReview,
  readTranscript,
  readUserActions,
  readUserActionsReport,
  resetMeetingDirectory,
  sanitizeKey,
  stateRootOf,
  withMeetingLock,
  writeKbDigest,
  writeMeeting,
  writeReview,
  writeTextAtomic,
} from './state.ts'
import { CLAIM_KIND_LABEL, CLAIM_STATUS_LABEL, classifyClaim, deriveClaims, renderClaimLedger, summarizeTally, tallyClaims } from './claims.ts'
import { settleDecisionCard } from './claim-verdict.ts'
import { evaluateKbDigests, mergeKbDigestEntry } from './kb-digest.ts'
import { PLUGIN_ID, HARNESS_RANGE } from './version.ts'
import { buildCharter } from './charter.ts'
import { aggregateUtterances, extractCore } from './aggregator.ts'
import { forgetNodeChild, reconcileNodeLiveness, registerNodeChild } from './node-events.ts'
import { meetingRealUsage, sessionPressureOf } from './token-usage.ts'
import { proxyThinkingPrompt } from './proxy-thinking.ts'
import { assertUsable, beginActivity, beginRound, budgetExceeded, estimateTokens, markMuted } from './budget.ts'
import { deliverToNode, interruptNode, spawnNode, steerCaptain, type MemberRuntimeConfig } from './members.ts'
import { splitByMarkers, splitUtterance, type SplitLlmLike } from './review-split.ts'
import {
  formatMeetingDraft,
  PLAN_APPROVE_LABEL,
  PLAN_REVISE_LABEL,
  resolvePlanConfirmation,
  type MeetingDraft,
} from './plan.ts'
import { listInvocableSkills, type SkillSummaryLike } from './skills.ts'
import { routeDenial } from './routing.ts'
import { adjudicationRefusal } from './authority.ts'
import { buildDecisionBrief, renderDecisionBrief } from './decision-brief.ts'
import { kbHasIndex, type PlanDecision, type PlanSessionService } from './plan-session.ts'
import { defaultMeetingDefaults, meetingDefaultsFromAdvanced, sanitizeAdvancedSettings } from './preferences.ts'
import { appendToolCallAudit, sanitizeToolId, toolAvailableInWorkspace, type ToolLibrary, type ToolManifest } from './tool-library.ts'
import { buildToolsPrompt, type ToolPolicyRegistry } from './tool-policy.ts'
import type { PromptAssetService } from './prompt-assets.ts'
import { buildPromptSnapshot, type PromptSelection } from './prompt-compose.ts'
import { readKbFile, type KbApprovalContext, type KbApprovalDecision } from './kb-read.ts'

/** Resolved plugin config consumed by the tools. */
export interface ToolsConfig {
  /** State directory name under the captain's workspace. */
  stateDir: string
  /** Node subagent provider name. */
  memberProvider: string
  /** Meeting size cap (nodes). */
  maxNodes: number
  /** Default collaboration mode. */
  defaultMode: 'orchestrated' | 'egalitarian' | 'redteam'
  /** Node delegation depth cap. */
  memberMaxDepth?: number
  /** Live expert answer limits from settings (read at every spawn). */
  getExpertLimits?: () => { maxTokens: number; maxOpinions: number }
  /** Live default skill-delivery mode from settings (R2.2/D5). */
  getSkillDelivery?: () => SkillDelivery
  /** 设置卡片默认值（R1，设置页那一层；调用时实时读取）。 */
  getPlannedDefaults?: () => PlannedDefaults
  /** 观点拆分 LLM 路由（V0.2.2）：collect_review 时把发言拆成独立观点。 */
  reviewSplit?: { provider: string; model: string; maxOpinions: number }
  /** rc.21 M1：待确认草案服务（浏览器三栏卡 + plan_id 取用）。 */
  plans?: PlanSessionService
  /** rc.21 M1：主要设置里的高级默认值（实时读取）。 */
  getAdvancedDefaults?: () => MeetingAdvancedSettings
  /** rc.21 M2：工具库服务（manifest/脚本/运行/审批存储）。 */
  toolLibrary?: ToolLibrary
  /** rc.21 M2：会议参与者 → 可用工具集合的同步策略注册表。 */
  toolPolicy?: ToolPolicyRegistry
  /** rc.21 M2：工具库变更后刷新活跃会议策略（跨工作区）。 */
  refreshToolPolicies?: () => Promise<void>
  /** rc.21 M4：提示词资产服务（读取官方/用户片段并冻结本场快照）。 */
  promptAssets?: PromptAssetService
}

/** Resolved defaults for one meeting's settings card (R1). */
interface PlannedDefaults {
  mode: 'orchestrated' | 'egalitarian' | 'redteam'
  maxRounds: number
  maxTokens: number
  skillDelivery: SkillDelivery
}

const DEFAULT_MAX_ROUNDS = 10
const DEFAULT_MAX_TOKENS = 200_000

/** The caller agent, or a loud failure for non-agent callers. */
function requireCaptain(exec: { agent?: Agent }): Agent {
  if (exec.agent === undefined) {
    throw new Error('roundtable tools require a calling agent (exec.agent was undefined)')
  }
  return exec.agent
}

/**
 * 账本工具的调用者守卫：**主持人或会议内专家**都可以用。
 *
 * 与 `requireCaptain` 的区别是有意的：决策账本记录的是"会议里谁说了什么、谁怎么定的"，
 * 专家登记自己的主张正是账本的信息来源。真正的权限边界不在这个函数里，
 * 而在 `requireFreshParticipant` —— 它校验调用者**确实是这场会议的参与者**，
 * 非参与者在下面第一步就会被拒。
 */
function requireAnyParticipant(exec: { agent?: Agent }): Agent {
  return requireCaptain(exec)
}

/** The captain's workspace directory (meeting state root parent). */
function workspaceOf(agent: Agent): string {
  const header = (agent.session as unknown as { header?: { cwd?: string } }).header
  return header?.cwd ?? process.cwd()
}

/** Process-local lock key enforcing one active meeting per captain session. */
function captainLockKey(stateRoot: string, captainId: string): string {
  return `captain:${stateRoot}:${captainId}`
}

/** Process-local lock key for one meeting directory. */
function meetingLockKey(stateRoot: string, meetingId: string): string {
  return `meeting:${stateRoot}:${meetingId}`
}

/**
 * 建会专用的双锁入口：**先 captain 锁，再 meeting 锁**。
 *
 * ## 为什么单独抽一个函数
 *
 * `withMeetingLock` 是**进程内单链、非重入**的锁（state.ts）：同一 key 上的
 * 第二个请求排队，而任何"互相等待"都会让整个 host 挂死且无法自愈。全仓只有
 * `roundtable_create` 一处需要同时持有两把锁（查"该主持人是否已有进行中的
 * 会议" + 占用会议 id），这是唯一的嵌套点。
 *
 * 把方向钉在一个函数里，而不是散落在调用处：
 *   - 将来新增嵌套时照抄这个方向就不会死锁；
 *   - 如果有人想写「meeting → captain」，只有改这里才会被看见。
 *
 * 锁的持有范围刻意**只覆盖读-判-写**（查重 + 清目录 + 写会议）；LLM 外呼、
 * 文件扫描之类绝不能进来 —— 见 `withMeetingLock` 的说明。
 *
 * @param captainOperation - 在 captain 锁内、meeting 锁外执行的判定回调
 */
async function withCaptainMeetingLock<T>(
  stateRoot: string,
  captainId: string,
  meetingId: string,
  operation: () => Promise<T>,
): Promise<T> {
  return withMeetingLock(captainLockKey(stateRoot, captainId), async () => {
    // 主持人只能带一场进行中的会议。这一步在 captain 锁内做，因为它的判据
    // 依赖同一位主持人的其它会议状态。
    const current = await findMeetingByCaptain(stateRoot, captainId)
    if (current !== undefined) {
      throw new Error(`you already lead meeting "${current.name}" — close it before creating another`)
    }
    return withMeetingLock(meetingLockKey(stateRoot, meetingId), operation)
  })
}

/** Find the active meeting this captain leads (or undefined). */
async function findMeetingByCaptain(stateRoot: string, captainId: string): Promise<Meeting | undefined> {
  const { listMeetings } = await import('./state.ts')
  for (const id of await listMeetings(stateRoot)) {
    const meeting = await readMeeting(stateRoot, id)
    if (meeting !== undefined
      && meeting.captainSessionId === captainId
      && meeting.status !== 'ended'
      && meeting.status !== 'archived') {
      return meeting
    }
  }
  return undefined
}

/** Find the active meeting this agent participates in (captain or node). */
async function findMeetingByParticipant(stateRoot: string, agentId: string): Promise<Meeting | undefined> {
  const { listMeetings } = await import('./state.ts')
  for (const id of await listMeetings(stateRoot)) {
    const meeting = await readMeeting(stateRoot, id)
    if (meeting === undefined || meeting.status === 'ended' || meeting.status === 'archived') continue
    if (meeting.captainSessionId === agentId) return meeting
    if (meeting.nodes.some((node) => node.id === agentId && ACTIVE_NODE_STATUSES.includes(node.status))) {
      return meeting
    }
  }
  return undefined
}

/** Locate the meeting the captain leads, or fail loudly (captain-tool boilerplate). */
async function locateCaptainMeeting(stateRoot: string, captainId: string): Promise<Meeting> {
  const located = await findMeetingByCaptain(stateRoot, captainId)
  if (located === undefined) throw new Error('you are not leading any meeting — call roundtable_create first')
  return located
}

/** Locate the meeting the caller participates in, or fail loudly. */
async function locateParticipantMeeting(stateRoot: string, agentId: string): Promise<Meeting> {
  const located = await findMeetingByParticipant(stateRoot, agentId)
  if (located === undefined) throw new Error('you do not belong to any active meeting yet')
  return located
}

/** Lock + captain-permission gate + budget gate: the inner captain-tool boilerplate. */
async function withCaptainLock<T>(
  stateRoot: string,
  meetingId: string,
  captainId: string,
  action: string,
  operation: (fresh: Meeting) => Promise<T>,
  options: { allowMuted?: boolean } = {},
): Promise<T> {
  return withMeetingLock(meetingLockKey(stateRoot, meetingId), async () => {
    const fresh = await readMeeting(stateRoot, meetingId)
    if (fresh === undefined || fresh.captainSessionId !== captainId) {
      throw new Error(`only the captain of meeting "${meetingId}" may ${action}`)
    }
    assertUsable(fresh, options)
    return operation(fresh)
  })
}

/**
 * Assert a write may proceed, and make the muted fact durable before rethrowing.
 *
 * `assertUsable` never mutates, so somebody has to persist the mute — otherwise
 * the UI keeps showing an `active` meeting that rejects everything (P1).
 */
async function assertUsablePersisting(stateRoot: string, meeting: Meeting): Promise<void> {
  try {
    assertUsable(meeting)
  } catch (error: unknown) {
    if (markMuted(meeting)) {
      meeting.updatedAt = Date.now()
      await writeMeeting(stateRoot, meeting)
    }
    throw error
  }
}

type ParticipantIdentity =
  | { kind: 'captain' }
  | { kind: 'node'; name: string }

/** Derive the caller's role from fresh state. */
function participantIdentityOf(meeting: Meeting, agentId: string): ParticipantIdentity | undefined {
  if (meeting.captainSessionId === agentId) return { kind: 'captain' }
  const node = meeting.nodes.find((candidate) => candidate.id === agentId && candidate.status !== 'removed')
  return node === undefined ? undefined : { kind: 'node', name: node.key }
}

/** Fresh meeting plus caller identity, rechecked inside the lock. */
async function requireFreshParticipant(
  stateRoot: string,
  meetingId: string,
  callerId: string,
): Promise<{ meeting: Meeting; identity: ParticipantIdentity }> {
  const fresh = await readMeeting(stateRoot, meetingId)
  if (fresh === undefined) throw new Error(`meeting "${meetingId}" no longer exists`)
  const identity = participantIdentityOf(fresh, callerId)
  if (identity === undefined) throw new Error(`you are no longer a participant in meeting "${fresh.name}"`)
  return { meeting: fresh, identity }
}

/** Look up one live node by key. */
function requireNode(meeting: Meeting, key: string): MeetingNode {
  const node = meeting.nodes.find((candidate) => candidate.key === key && candidate.status !== 'removed')
  if (node === undefined) throw new Error(`no active node named "${key}" in meeting "${meeting.name}"`)
  return node
}

/** Resolve a node for the given key (captain/aggregator are not nodes). */
function isNodeKey(meeting: Meeting, key: string): boolean {
  return meeting.nodes.some((candidate) => candidate.key === key && candidate.status !== 'removed')
}

/** Valid edge endpoints: captain, aggregator, or a live node. */
function validEndpoint(meeting: Meeting, key: string): boolean {
  return key === CAPTAIN_KEY || key === AGGREGATOR_KEY || isNodeKey(meeting, key)
}

/** Record one utterance and its token cost; throws when the meeting is muted. */
async function recordUtterance(
  stateRoot: string,
  meeting: Meeting,
  utterance: Omit<MeetingUtterance, 'id' | 'ts' | 'round'>,
  options: { opensNewRound?: boolean } = {},
): Promise<MeetingUtterance> {
  // P4: a captain contribution OPENS a round. `beginRound` existed but had no
  // caller anywhere, so `meeting.round` stayed 0 for the meeting's whole life —
  // every utterance landed in round 0 and the round-budget axis could never
  // trip. Experts speak inside the round their captain opened.
  if (options.opensNewRound === true) beginRound(meeting)
  await assertUsablePersisting(stateRoot, meeting)
  // 回合额度按活动计：专家消息、定向发言、主持人的推进与代理思考都算一条。
  beginActivity(meeting)
  const full: MeetingUtterance = {
    ...utterance,
    id: randomUUID(),
    round: meeting.round,
    ts: Date.now(),
  }
  meeting.budget.usedTokens += estimateTokens(full.content)
  meeting.updatedAt = Date.now()
  await appendUtterance(stateRoot, meeting.id, full)
  await writeMeeting(stateRoot, meeting)
  // 决策账本：每条发言的 `[核心产出]` 自动派生主张（确定性、零 token）。
  //
  // 放在这里而不是各工具里，是因为所有发言都必须经过 `recordUtterance` ——
  // 放在入口处就不可能漏。派生失败绝不阻断发言：账本是**旁路**，
  // 发言本身才是会议的主干，一个记账 bug 不该让会议开不下去。
  try {
    const derived = deriveClaims(full)
    if (derived.length > 0) await appendClaims(stateRoot, meeting.id, derived)
  } catch {
    // 静默是刻意的：账本降级不影响会议，但也不假装记上了（readClaims 会显示真相）。
  }
  return full
}

/** One answered question as returned by the `userQuestions` seam. */
interface AskUserQuestionAnswerItemLike {
  id: string
  selected: string[]
  custom?: string
}

/* ------------------------------------------------------------------ *
 * 会议设置卡片（R1）的默认值解析与卡片渲染。
 *
 * 默认值优先级（任务书 R1 第 3 条）：会议参数显式传入 > 插件
 * PreferenceSchema（设置页）> 插件 Config 默认值。设置页那一层由 index.ts
 * 通过 getPlannedDefaults 注入，这里只负责"显式传入 > 注入的偏好"。
 * ------------------------------------------------------------------ */

/** Normalize one meeting-mode argument (throws on garbage). */
function normalizeMode(value: unknown, fallback: 'orchestrated' | 'egalitarian' | 'redteam'): 'orchestrated' | 'egalitarian' | 'redteam' {
  if (value === undefined || value === null) return fallback
  if (value === 'orchestrated' || value === 'egalitarian' || value === 'redteam') return value
  throw new Error(`mode must be "orchestrated" | "egalitarian" | "redteam", got "${String(value)}"`)
}

/** Normalize one skill-delivery argument (throws on garbage). */
function normalizeSkillDelivery(value: unknown, fallback: SkillDelivery): SkillDelivery {
  if (value === undefined || value === null) return fallback
  if (value === 'relay' || value === 'direct') return value
  throw new Error(`skill_delivery must be "relay" | "direct", got "${String(value)}"`)
}

/**
 * Normalize the utterance kind for `roundtable_speak` (throws on garbage).
 *
 * 为什么必须有这道校验：`defineTool` 的 `enum` **只用作模型提示，运行时并不
 * 拦截**（schema 校验只查 type/required）。早先这里是一句
 * `as 'speech'|'proxy-thinking'|'retrieval'` —— 类型断言把"没校验"这件事藏了
 * 起来。传错值会原样写进 transcript.jsonl，然后被 `aggregateUtterances` 的
 * kind 白名单**静默丢弃**：模型以为发言成功，实际这条论点永久消失，且没有任何
 * 报错。现在非法值当场失败，并告诉调用方合法取值。
 */
function normalizeUtteranceKind(value: unknown): 'speech' | 'proxy-thinking' | 'retrieval' {
  if (value === undefined || value === null) return 'speech'
  if (value === 'speech' || value === 'proxy-thinking' || value === 'retrieval') return value
  throw new Error(
    `kind must be "speech" | "proxy-thinking" | "retrieval", got "${String(value)}" `
    + '（其他取值会被汇聚网关丢弃，因此这里直接拒绝）',
  )
}

/** Normalize an edge direction (throws on garbage). */
function normalizeEdgeDirection(value: unknown): 'forward' | 'bidirectional' {
  if (value === undefined || value === null) return 'forward'
  if (value === 'forward' || value === 'bidirectional') return value
  throw new Error(`direction must be "forward" | "bidirectional", got "${String(value)}"`)
}

/** Sanitize a skill-name list: trim, drop empties, de-duplicate, cap at 20. */
function normalizeSkillNames(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    const name = String(item ?? '').trim()
    if (name === '' || out.includes(name)) continue
    out.push(name)
    if (out.length >= 20) break
  }
  return out
}

/** Sanitize the captain's change list (`changes[]`): 压平换行、去空、去重、封顶 20 条。
 *
 *  压平是必须的：变更点会写进卡片顶部的引用块，一条里带换行就把引用块拆断；
 *  去空是诚实要求 —— 空白条目等于"本次未标注"，不该渲染成一个空 bullet。 */
function normalizeChanges(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    const text = String(item ?? '').replace(/\s+/g, ' ').trim()
    if (text === '' || out.includes(text)) continue
    out.push(text)
    if (out.length >= 20) break
  }
  return out
}

/** 会议参数显式传入 > 设置页偏好 > Config 默认值。 */
function plannedDefaults(config: ToolsConfig, args: Record<string, unknown>): PlannedDefaults {
  const injected = config.getPlannedDefaults?.() ?? {
    mode: config.defaultMode,
    maxRounds: DEFAULT_MAX_ROUNDS,
    maxTokens: DEFAULT_MAX_TOKENS,
    skillDelivery: 'relay' as SkillDelivery,
  }
  const maxRounds = typeof args.max_rounds === 'number' && Number.isFinite(args.max_rounds) && args.max_rounds >= 1
    ? Math.floor(args.max_rounds)
    : injected.maxRounds
  const maxTokens = typeof args.max_tokens === 'number' && Number.isFinite(args.max_tokens) && args.max_tokens >= 1000
    ? Math.floor(args.max_tokens)
    : injected.maxTokens
  return {
    mode: normalizeMode(args.mode, injected.mode),
    maxRounds,
    maxTokens,
    skillDelivery: normalizeSkillDelivery(args.skill_delivery, injected.skillDelivery),
  }
}

/** 高级设置：显式传入的 advanced 叠在主要设置默认值之上。 */
function plannedAdvanced(config: ToolsConfig, args: Record<string, unknown>): MeetingAdvancedSettings {
  const base = config.getAdvancedDefaults?.()
    ?? sanitizeAdvancedSettings({}, defaultMeetingDefaults())
  if (args.advanced === undefined) return base
  return sanitizeAdvancedSettings(args.advanced, meetingDefaultsFromAdvanced(base))
}

/** 从单场高级设置提取提示词选择（用于创建时冻结快照）。 */
function promptSelectionOf(advanced: MeetingAdvancedSettings): PromptSelection {
  return {
    enabled: advanced.prompts?.enabled === true,
    ...(advanced.prompts?.answerFormat === undefined ? {} : { answerFormat: advanced.prompts.answerFormat }),
    ...(advanced.prompts?.customAnswerFormat === undefined
      ? {}
      : { customAnswerFormat: advanced.prompts.customAnswerFormat }),
    ...(advanced.prompts?.fragmentIds === undefined ? {} : { fragmentIds: [...advanced.prompts.fragmentIds] }),
    ...(advanced.prompts?.charterFragmentIds === undefined
      ? {}
      : { charterFragmentIds: [...advanced.prompts.charterFragmentIds] }),
    ...(advanced.prompts?.perExpert === undefined ? {} : { perExpert: advanced.prompts.perExpert }),
    ...(advanced.redteamStyle === undefined ? {} : { redteamStyle: advanced.redteamStyle }),
  }
}

/** 渲染一张设置卡片的正文（放 `AskUserQuestionItem.detail`）。
 *  渲染规则集中在 plan.ts，这里只做"加上当前可选 skill 清单"的转接。 */
function renderPlanCard(
  draft: MeetingDraft,
  available: readonly SkillSummaryLike[],
  options: { revised: boolean; changes: readonly string[]; inheritedRoute?: { provider?: string; model?: string } },
): string {
  return formatMeetingDraft(draft, {
    revised: options.revised,
    changes: options.changes,
    availableSkills: available,
    ...(options.inheritedRoute === undefined ? {} : { inheritedRoute: options.inheritedRoute }),
  })
}

/** 把一份会议草案整理成 `roundtable_plan_meeting` 的规范输出。 */
function planOutput(
  draft: MeetingDraft,
  decision: string,
  planId: string,
  note: string,
): {
  decision: string
  plan_id: string
  user_note: string
  name: string
  goal: string
  mode: string
  max_rounds: number
  max_tokens: number
  kb_path: string
  skills: string[]
  skill_delivery: SkillDelivery
  advanced: Record<string, JsonValue>
  experts: { key: string; role: string; provider: string; model: string; prompt: string }[]
} {
  return {
    decision,
    plan_id: planId,
    user_note: note,
    name: draft.name,
    goal: draft.goal,
    mode: draft.mode,
    max_rounds: draft.maxRounds,
    max_tokens: draft.maxTokens,
    kb_path: draft.kbPath,
    skills: draft.skills,
    skill_delivery: draft.skillDelivery,
    advanced: (draft.advanced ?? sanitizeAdvancedSettings({}, defaultMeetingDefaults())) as unknown as Record<string, JsonValue>,
    experts: draft.experts.map((expert) => ({
      key: expert.key,
      role: expert.role ?? '',
      provider: expert.provider ?? '',
      model: expert.model ?? '',
      prompt: expert.prompt ?? '',
    })),
  }
}

/** 工具 id 清单净化（去空、去重、保序）。 */
function normalizeToolNames(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const name = item.trim()
    if (name === '' || out.includes(name)) continue
    out.push(name)
  }
  return out
}

interface ToolApprovalQuestionService {
  ask(request: {
    questions: {
      id: string
      question: string
      detail?: string
      header?: string
      options?: { label: string; description?: string }[]
    }[]
    agent?: Agent
    signal?: AbortSignal
    timeoutMs?: number
  }): Promise<{ answers?: AskUserQuestionAnswerItemLike[]; pending?: boolean }>
}

const TOOL_ALLOW_ONCE = '允许这一次'
const TOOL_ALLOW_MEETING = '允许本场'
const TOOL_ALLOW_ALWAYS = '始终允许该版本'

/**
 * 工具调用审批（M2）：read/network 首次（或版本变化后）询问一次，write/
 * destructive 每次调用都询问；在线等 60 秒，超时/无审批服务/拒绝一律拒绝。
 * 方向决策开关不参与这里（权限审批必须独立）。
 */
async function requireToolApproval(
  ctx: Context,
  caller: Agent,
  signal: AbortSignal,
  options: {
    meetingId: string
    manifest: ToolManifest
    fingerprint: string
    library: ToolLibrary
  },
): Promise<void> {
  const { meetingId, manifest, fingerprint, library } = options
  const highRisk = manifest.risk === 'write' || manifest.risk === 'destructive'
  if (!highRisk) {
    if (await library.isVersionApproved(manifest.id, fingerprint)) return
    if (library.isAllowedForMeeting(meetingId, manifest.id, fingerprint)) return
  }
  const userQuestions = ctx.get('userQuestions') as ToolApprovalQuestionService | undefined
  if (userQuestions === undefined || typeof userQuestions.ask !== 'function') {
    throw new Error(`tool "${manifest.id}" requires user approval, but the userQuestions service is not mounted — denied`)
  }
  const questionId = randomUUID()
  const choices = highRisk
    ? [
      { label: TOOL_ALLOW_ONCE, description: '只允许本次调用；下一次仍会询问' },
      { label: '拒绝', description: '拒绝本次调用' },
    ]
    : [
      { label: TOOL_ALLOW_MEETING, description: '本场会议内不再询问该工具的这个版本' },
      { label: TOOL_ALLOW_ALWAYS, description: '以后所有会议都允许该工具的这个版本' },
      { label: '拒绝', description: '拒绝本次调用' },
    ]
  const detail = `工具：${manifest.id}（${manifest.name}）\n风险：${manifest.risk}${highRisk ? '（每次调用都需要确认）' : ''}\n说明：${manifest.description}`
  let answer: { answers?: AskUserQuestionAnswerItemLike[]; pending?: boolean } | undefined
  try {
    answer = await userQuestions.ask({
      questions: [{
        id: questionId,
        question: `允许调用工具「${manifest.name}」吗？`,
        detail,
        header: '圆桌会议 · 工具调用审批',
        options: choices,
      }],
      agent: caller,
      signal,
      timeoutMs: 60_000,
    })
  } catch (error: unknown) {
    throw new Error(`tool approval failed: ${error instanceof Error ? error.message : String(error)} — denied`)
  }
  if (answer === undefined || answer.pending === true) {
    throw new Error('tool approval timed out after 60s — denied')
  }
  const item = (answer.answers ?? []).find((candidate) => candidate.id === questionId)
  const selected = Array.isArray(item?.selected) ? item.selected : []
  if (highRisk) {
    if (selected.includes(TOOL_ALLOW_ONCE)) return
    throw new Error(`tool call "${manifest.id}" was denied by the user`)
  }
  if (selected.includes(TOOL_ALLOW_ALWAYS)) {
    await library.approveVersion(manifest.id, fingerprint)
    library.allowForMeeting(meetingId, manifest.id, fingerprint)
    return
  }
  if (selected.includes(TOOL_ALLOW_MEETING)) {
    library.allowForMeeting(meetingId, manifest.id, fingerprint)
    return
  }
  throw new Error(`tool call "${manifest.id}" was denied by the user`)
}

const KB_ALLOW_ONCE = '允许这一次'
const KB_ALLOW_EXEMPT = '本场该文件不再询问'

/**
 * M6：知识库受限读取的权限审批（宿主 userQuestions，60 秒超时）。
 * 无审批服务 / 超时 / 拒绝 → deny；这不是方向决策，不受 direction gate 影响。
 */
async function askKbReadApproval(
  ctx: Context,
  caller: Agent,
  signal: AbortSignal,
  meetingName: string,
  info: KbApprovalContext,
): Promise<KbApprovalDecision> {
  const userQuestions = ctx.get('userQuestions') as ToolApprovalQuestionService | undefined
  if (userQuestions === undefined || typeof userQuestions.ask !== 'function') return 'deny'
  const questionId = randomUUID()
  const detail = `会议：${meetingName}\n文件：${info.relativePath}\n大小：${info.size} bytes\n本场已读：${info.used} 次，限制：${info.limit} 次/文件\n\n小文件与信任文件夹不受限；本文件已超过阈值且不在信任文件夹内。`
  let answer: { answers?: AskUserQuestionAnswerItemLike[]; pending?: boolean } | undefined
  try {
    answer = await userQuestions.ask({
      questions: [{
        id: questionId,
        question: `允许读取知识库文件「${info.relativePath}」吗？`,
        detail,
        header: '圆桌会议 · 知识库读取审批',
        options: [
          { label: KB_ALLOW_ONCE, description: '只允许这一次；本次仍计入次数' },
          { label: KB_ALLOW_EXEMPT, description: '本场会议内该文件以后不再询问，也不再受限' },
          { label: '拒绝', description: '拒绝本次读取' },
        ],
      }],
      agent: caller,
      signal,
      timeoutMs: 60_000,
    })
  } catch {
    return 'deny'
  }
  if (answer === undefined || answer.pending === true) return 'deny'
  const item = (answer.answers ?? []).find((candidate) => candidate.id === questionId)
  const selected = Array.isArray(item?.selected) ? item.selected : []
  if (selected.includes(KB_ALLOW_EXEMPT)) return 'allow-exempt'
  if (selected.includes(KB_ALLOW_ONCE)) return 'allow-once'
  return 'deny'
}

/** Register every `roundtable_*` tool into the shared tools registry. */
export function registerRoundTableTools(ctx: Context, config: ToolsConfig): void {
  ctx.tools.register(defineTool({
    name: 'roundtable_create',
    description: 'Create a new RoundTable meeting: you (the calling agent) become the captain (主持人). One active meeting per captain. Preferred flow: call roundtable_plan_meeting first, then pass its plan_id here (confirmed values win over other arguments; with plan_id only plan_id is needed). Without plan_id pass the confirmed values (name/goal/mode/max_rounds/max_tokens/kb_path/skills/skill_delivery). Pass each confirmed expert\'s `prompt` to roundtable_add_node. Mode: "orchestrated" = you relay everything; "egalitarian" = experts message each other directly (max rounds/tokens then mute); "redteam" = adversarial review.',
    parameters: {
      name: { type: 'string', description: 'Name for the new meeting (used as its stable id); required without plan_id.' },
      goal: { type: 'string', description: 'Meeting background and core goal (charter section one); required without plan_id.' },
      mode: {
        type: 'string',
        enum: ['orchestrated', 'egalitarian', 'redteam'],
        description: `Collaboration mode. Defaults to "${config.defaultMode}". "orchestrated" = captain relays everything; "egalitarian" = experts debate peer-to-peer under a budget (use max_rounds/max_tokens to bound it); "redteam" = 针锋相对评审 of a settled plan (experts attack the plan).`,
      },
      max_rounds: { type: 'integer', description: `Debate round cap (default ${DEFAULT_MAX_ROUNDS}); exceeding it mutes the meeting.` },
      max_tokens: { type: 'integer', description: `Estimated spoken-text token quota (default ${DEFAULT_MAX_TOKENS}); counts recorded text only, not real model spend. Use provider limits for hard cost control.` },
      kb_path: { type: 'string', description: '知识库目录（可选）：主持人按需读取其中文件并转交专家。相对路径按工作区解析。' },
      skills: {
        type: 'array',
        items: { type: 'string' },
        description: '本次会议选中的 skill 名称清单（可选，来自 roundtable_plan_meeting 的卡片确认结果）。',
      },
      skill_delivery: {
        type: 'string',
        enum: ['relay', 'direct'],
        description: 'skill 传递方式：relay=主持人中转（默认）；direct=专家自行用 skill 工具调用。',
      },
      plan_id: { type: 'string', description: '已确认设置卡 plan_id；确认值优先且一次性消费。' },
      advanced: { type: 'object', additionalProperties: true, description: '单场高级设置；有 plan_id 时忽略。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          meeting_id: { type: 'string', required: true },
          meeting_name: { type: 'string', required: true },
          mode: { type: 'string', required: true },
          max_rounds: { type: 'integer', required: true },
          max_tokens: { type: 'integer', required: true },
          kb_path: { type: 'string', required: true },
          skills: { type: 'array', required: true, items: { type: 'string' } },
          skill_delivery: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `RoundTable meeting "${value.meeting_name}" created (id ${value.meeting_id}, mode ${value.mode}, budget ${value.max_rounds} rounds / ${value.max_tokens} tokens, kb ${value.kb_path === '' ? 'none' : value.kb_path}, skills ${value.skills.length === 0 ? 'none' : value.skills.join(', ')} via ${value.skill_delivery}). You are the captain. Add expert nodes with roundtable_add_node — pass each confirmed expert's \`prompt\` (if any) as its \`prompt\` parameter.`,
      }],
    },
    async execute(args, exec) {
      const captain = requireCaptain(exec)
      const workspace = workspaceOf(captain)
      const stateRoot = stateRootOf(workspace, config.stateDir)
      // R1 第 3 条：缺省值必须与设置页一致（显式传入 > 设置页偏好 > Config）。
      // 主持人跳过设置卡片直接建会时，预算同样要落在设置页的值上。
      const defaults = plannedDefaults(config, args as Record<string, unknown>)
      const planId = typeof args.plan_id === 'string' ? args.plan_id.trim() : ''
      let confirmedPlan: { planId: string; draft: MeetingDraft } | undefined
      if (planId !== '') {
        if (config.plans === undefined) throw new Error('plan_id was provided but the plan session service is unavailable')
        const checked = config.plans.peekConfirmed(planId, captain.id, workspace)
        if (!checked.ok) throw new Error(checked.error)
        confirmedPlan = { planId, draft: checked.plan.draft }
      }
      const effective = confirmedPlan?.draft
      const meetingName = String(effective?.name ?? args.name ?? '').trim()
      if (meetingName === '') throw new Error('meeting name must not be empty')
      const meetingId = sanitizeKey(meetingName)
      const mode = effective?.mode ?? defaults.mode
      // 用户确认过的 skill 清单优先；未给（或给空）则回退到设置页的默认传递方式。
      const requestedSkills = effective?.skills ?? normalizeSkillNames(args.skills)
      const skillDelivery = effective?.skillDelivery ?? defaults.skillDelivery
      const kbPath = effective?.kbPath ?? (typeof args.kb_path === 'string' ? args.kb_path.trim() : '')
      const maxRounds = effective?.maxRounds ?? defaults.maxRounds
      const maxTokens = effective?.maxTokens ?? defaults.maxTokens
      const goal = effective?.goal ?? String(args.goal ?? '')
      const advanced = effective?.advanced ?? plannedAdvanced(config, args as Record<string, unknown>)
      // M4：创建时冻结本场提示词选择与片段正文。读取发生在锁外（锁内不做 I/O
      // 外呼）；之后改提示词库不会影响已开会议。
      let promptSnapshot: PromptSnapshot
      try {
        const selection = promptSelectionOf(advanced)
        promptSnapshot = config.promptAssets !== undefined
          ? await config.promptAssets.freeze(selection, { mode })
          : buildPromptSnapshot({ selection, fragments: [], mode })
      } catch {
        promptSnapshot = buildPromptSnapshot({ selection: promptSelectionOf(advanced), fragments: [], mode })
      }
      const toolManifests = await config.toolLibrary?.listManifests() ?? []
      // 锁顺序（全仓唯一一处嵌套锁，见 withCaptainMeetingLock 的注释）：
      //   captain 锁 → meeting 锁。
      // 别处一律只取一把；将来若确实需要嵌套，必须沿用这个方向，否则进程内
      // 单链锁互等 = 整个 host 挂死且无法自愈。
      return withCaptainMeetingLock(
        stateRoot,
        captain.id,
        meetingId,
        async () => {
          const existing = await readMeeting(stateRoot, meetingId)
          if (existing !== undefined && existing.status !== 'ended' && existing.status !== 'archived') {
            throw new Error(`meeting id "${meetingId}" is taken — pick a different meeting name`)
          }
          // P3：复用已结束会议的同名 id 之前必须清空该目录。transcript.jsonl 是
          // append-only，review.json / user-actions.jsonl / export.md 也都留在原地，
          // 否则新会议会原样继承上一场的发言与评审结论——用户可能对着另一个
          // 议题的方案点「支持 / 驳回」。writeMeeting 随后会重建目录。
          if (existing !== undefined) await resetMeetingDirectory(stateRoot, meetingId)
          // plan_id 是确认结果的唯一凭据：在真正写盘前消费，确保同一张确认卡
          // 不能被重复用来建出两场会议（AI 重试也不会悄悄复制）。
          if (confirmedPlan !== undefined) {
            const consumed = config.plans?.consumeConfirmed(confirmedPlan.planId, captain.id, workspace)
            if (consumed === undefined || !consumed.ok) {
              throw new Error(consumed?.error ?? 'plan session service unavailable')
            }
          }
          const now = Date.now()
          const meeting: Meeting = {
            id: meetingId,
            name: meetingName,
            goal,
            mode,
            captainSessionId: captain.id,
            charter: '',
            nodes: [],
            edges: [],
            decisions: [],
            budget: {
              maxRounds,
              maxTokens,
              usedRounds: 0,
              usedTokens: 0,
            },
            round: 0,
            ...(kbPath === '' ? {} : { kbPath }),
            ...(requestedSkills.length === 0 ? {} : { skills: requestedSkills }),
            skillDelivery,
            ...(advanced === undefined ? {} : { advanced }),
            promptSnapshot,
            status: 'active',
            createdAt: now,
            updatedAt: now,
          }
          meeting.charter = buildCharter(meeting)
          await writeMeeting(stateRoot, meeting)
          config.toolPolicy?.update(meeting, workspace, toolManifests)
          return {
            meeting_id: meeting.id,
            meeting_name: meeting.name,
            mode: meeting.mode,
            max_rounds: meeting.budget.maxRounds,
            max_tokens: meeting.budget.maxTokens,
            kb_path: meeting.kbPath ?? '',
            skills: meeting.skills ?? [],
            skill_delivery: meeting.skillDelivery ?? skillDelivery,
          }
        },
      )
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_tool_save',
    description: 'Save or update an adapter tool in the RoundTable tool library (rc.21 M2). Use after analyzing an external interface: writes `<DSH_HOME>/roundtable/tools/<id>/manifest.json` + adapter script, validates the manifest, and marks the tool as draft. It does NOT run the adapter; the user reviews and verifies it under Settings → RoundTable → Tool library. First real call still needs user approval.',
    parameters: {
      manifest: { type: 'object', additionalProperties: true, required: true, description: '工具 manifest（id/name/description/command/parameters/risk/timeoutMs/env/workspaces）' },
      script: { type: 'string', description: '适配器脚本正文（如 adapter.mjs）；省略则只更新 manifest。' },
      scriptName: { type: 'string', description: '脚本相对路径；缺省从 command 的文件参数推断。' },
      readme: { type: 'string', description: '可选 README 正文。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          tool_id: { type: 'string', required: true },
          name: { type: 'string', required: true },
          status: { type: 'string', required: true },
          message: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Tool "${value.name}" (${value.tool_id}) saved as ${value.status}. ${value.message}`,
      }],
    },
    async execute(args, exec) {
      requireCaptain(exec)
      if (config.toolLibrary === undefined) throw new Error('tool library service is unavailable in this composition')
      const saved = await config.toolLibrary.save({
        manifest: args.manifest,
        ...(args.script === undefined ? {} : { script: String(args.script) }),
        ...(args.scriptName === undefined ? {} : { scriptName: String(args.scriptName) }),
        ...(args.readme === undefined ? {} : { readme: String(args.readme) }),
      })
      try {
        await config.refreshToolPolicies?.()
      } catch {
        // 刷新活跃会议策略失败不影响“已保存”这个事实；下次 status/建会会再刷新。
      }
      return {
        tool_id: saved.manifest.id,
        name: saved.manifest.name,
        status: saved.manifest.status,
        message: 'Open Settings → RoundTable → Tool library to review and verify it.',
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_tool_call',
    description: 'Call a selected adapter tool in the current roundtable meeting (rc.21 M2). name = the tool id listed in this meeting\'s available tools; arguments = its parameter object. The tool runs as a subprocess with JSON stdin/stdout. The tool library must be enabled and the tool selected for you; first use, or write/destructive calls, ask the user for approval (60s timeout; denied on timeout).',
    parameters: {
      name: { type: 'string', required: true, description: '工具 id（本场可用工具列表里的 name）' },
      arguments: { type: 'object', additionalProperties: true, description: '传给适配器的参数对象（可空）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          tool: { type: 'string', required: true },
          // 适配器可返回任意 JSON（字符串/对象/数组）；type:json 编译为无约束。
          result: { type: 'json', required: true },
        },
      },
      render: (_args, value) => {
        let rendered: string
        try {
          rendered = JSON.stringify(value.result) ?? 'null'
        } catch {
          rendered = String(value.result)
        }
        if (rendered.length > 12_000) rendered = `${rendered.slice(0, 12_000)}…[truncated]`
        return [{ type: 'text', text: `Tool "${value.tool}" returned: ${rendered}` }]
      },
    },
    async execute(args, exec) {
      const caller = requireCaptain(exec)
      const workspace = workspaceOf(caller)
      const stateRoot = stateRootOf(workspace, config.stateDir)
      const toolName = String(args.name ?? '').trim()
      const toolArgs = args.arguments !== null && typeof args.arguments === 'object' && !Array.isArray(args.arguments)
        ? args.arguments as Record<string, unknown>
        : {}
      if (toolName === '') throw new Error('tool name must not be empty')
      const library = config.toolLibrary
      if (library === undefined) throw new Error('tool library service is unavailable in this composition')
      const meeting = await locateParticipantMeeting(stateRoot, caller.id)
      const identity = participantIdentityOf(meeting, caller.id)
      if (identity === undefined) throw new Error(`you are no longer a participant in meeting "${meeting.name}"`)
      const startedAt = Date.now()
      let ok = false
      let errorText = ''
      try {
        const toolsConfig = meeting.advanced?.tools
        if (toolsConfig?.enabled !== true) throw new Error('the tool library is disabled for this meeting')
        const selected = normalizeToolNames(
          identity.kind === 'captain'
            ? toolsConfig.selectedIds
            : (toolsConfig.perExpert?.[identity.name] ?? toolsConfig.selectedIds),
        )
        if (!selected.includes(toolName)) {
          throw new Error(`tool "${toolName}" is not selected for ${identity.kind === 'captain' ? 'the captain' : `expert ${identity.name}`}`)
        }
        const detail = await library.get(toolName)
        if (detail === undefined) throw new Error(`tool "${toolName}" not found in the tool library`)
        if (detail.error !== undefined) throw new Error(detail.error)
        const manifest = detail.manifest
        if (!toolAvailableInWorkspace(manifest, workspace)) {
          throw new Error(`tool "${toolName}" is not available in this workspace`)
        }
        const fingerprint = await library.fingerprint(toolName)
        await requireToolApproval(ctx, caller, exec.signal, {
          meetingId: meeting.id,
          manifest,
          fingerprint,
          library,
        })
        const run = await library.run(toolName, toolArgs, {
          meetingId: meeting.id,
          agent: identity.kind === 'captain' ? CAPTAIN_KEY : identity.name,
          workspace,
          round: meeting.round,
        }, exec.signal)
        if (!run.ok) throw new Error(run.error ?? 'tool call failed')
        ok = true
        return { tool: toolName, result: (run.result ?? null) as JsonValue }
      } catch (error: unknown) {
        errorText = error instanceof Error ? error.message : String(error)
        throw error
      } finally {
        try {
          await appendToolCallAudit(stateRoot, meeting.id, {
            ts: Date.now(),
            by: identity.kind === 'captain' ? CAPTAIN_KEY : identity.name,
            tool: toolName,
            durationMs: Date.now() - startedAt,
            ok,
            ...(errorText === '' ? {} : { error: errorText }),
          })
        } catch {
          // 审计写失败不能覆盖真实的工具结果/错误。
        }
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_plan_meeting',
    description: 'Show the human a MEETING SETTINGS CARD before creating anything (R1). Does NOT create a meeting: composes a draft from the request plus plugin defaults and BLOCKS until confirmed. Web GUI uses a three-column card (left edits; roster and goal read-only); without a Web client it falls back to a Markdown userQuestions card. Returns decision="approved" plus plan_id — pass plan_id to roundtable_create. decision="revise" carries the user\'s words — update the draft and call again (revised=true, list changes; empty shows "未标注"). `experts[].prompt` only narrows focus and never relaxes red lines. Round-trip the returned `advanced` unless advanced settings changed. Call for EVERY meeting.',
    parameters: {
      name: { type: 'string', required: true, description: '草案里的会议名称（也是会议 id 的来源）。' },
      goal: { type: 'string', required: true, description: '会议背景与核心目标（总纲第一节）。' },
      mode: { type: 'string', enum: ['orchestrated', 'egalitarian', 'redteam'], description: '协作模式；缺省用设置页的默认模式。' },
      experts: {
        type: 'array',
        description: '草案里的专家名单（卡片上逐个列出）。',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            key: { type: 'string', required: true, description: '专家唯一标识，如 researcher。' },
            role: { type: 'string', description: '角色说明，如 安全审查。' },
            provider: { type: 'string', description: '模型路由（与 model 同时给出才生效；缺省继承主持人当前路由）。' },
            model: { type: 'string', description: '模型名。' },
            prompt: { type: 'string', description: '专家补充定位（可选）：只放宽专长范围，不能放宽总纲红线/拍板边界。' },
          },
        },
      },
      changes: {
        type: 'array',
        items: { type: 'string' },
        description: '本轮相对上一版草案的变更点（revised 卡片顶部逐条显示；没有就留空，不要编）。',
      },
      max_rounds: { type: 'integer', description: '轮数上限；缺省用设置页默认值。' },
      max_tokens: { type: 'integer', description: '发言文本估算额度；不是真实模型花费。缺省用设置页默认值。' },
      kb_path: { type: 'string', description: '知识库目录（可空）。' },
      skills: { type: 'array', items: { type: 'string' }, description: '选中 skill 的名称清单（可空）。' },
      skill_delivery: { type: 'string', enum: ['relay', 'direct'], description: 'skill 传递方式；缺省用设置页默认值。' },
      revised: { type: 'boolean', description: '本次是"用户要求修改后"的再次确认（卡片会标注已按意见更新）。' },
      advanced: { type: 'object', additionalProperties: true, description: '原样传回上次的 advanced；缺省读主要设置。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          decision: { type: 'string', required: true },
          plan_id: { type: 'string', required: true },
          user_note: { type: 'string', required: true },
          name: { type: 'string', required: true },
          goal: { type: 'string', required: true },
          mode: { type: 'string', required: true },
          max_rounds: { type: 'integer', required: true },
          max_tokens: { type: 'integer', required: true },
          kb_path: { type: 'string', required: true },
          skills: { type: 'array', required: true, items: { type: 'string' } },
          skill_delivery: { type: 'string', required: true },
          advanced: { type: 'object', additionalProperties: true, required: true },
          experts: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                key: { type: 'string', required: true },
                role: { type: 'string' },
                provider: { type: 'string' },
                model: { type: 'string' },
                prompt: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.decision === 'approved'
          ? (value.plan_id === ''
            ? `用户已确认会议设置：创建 "${value.name}"（${value.mode}，${value.max_rounds} 轮 / ${value.max_tokens} tokens，kb ${value.kb_path === '' ? '未设置' : value.kb_path}，skills ${value.skills.length === 0 ? '未选' : value.skills.join(', ')}，skill 传递 ${value.skill_delivery}，专家 ${value.experts.length} 位）。请用 roundtable_create 按这些值创建会议（advanced 原样传回），然后逐个 roundtable_add_node（每位专家的 prompt 原样传给 add_node 的 prompt）。`
            : `用户已确认会议设置：创建 "${value.name}"（${value.mode}，${value.max_rounds} 轮 / ${value.max_tokens} tokens，kb ${value.kb_path === '' ? '未设置' : value.kb_path}，skills ${value.skills.length === 0 ? '未选' : value.skills.join(', ')}，skill 传递 ${value.skill_delivery}，专家 ${value.experts.length} 位）。请用 roundtable_create 传入 plan_id="${value.plan_id}" 创建会议（确认值以 plan_id 为准），然后逐个 roundtable_add_node（每位专家的 prompt 原样传给 add_node 的 prompt）。`)
          : value.decision === 'revise'
            ? `用户要求修改：${value.user_note}\n请据此更新草案（保持未改动的项原样；本次返回的 advanced 原样传回），并用 changes 逐条写明改动，再次调用 roundtable_plan_meeting 让用户确认；确认前不要创建会议。`
            : value.decision === 'cancelled'
              ? `用户取消了本次会议设置${value.user_note === '' ? '' : `：${value.user_note}`}。不要创建会议；如仍需开会，请重新发起设置卡。`
              : `设置卡片未能取得用户答复（userQuestions 服务不可用或被中止）${value.user_note === '' ? '' : `：${value.user_note}`}。请把草案内容用文字告知用户，取得明确同意后再调用 roundtable_create。`,
      }],
    },
    async execute(args, exec) {
      const captain = requireCaptain(exec)
      const workspace = workspaceOf(captain)
      const defaults = plannedDefaults(config, args as Record<string, unknown>)
      const name = String(args.name ?? '').trim()
      const goal = String(args.goal ?? '').trim()
      const kbPath = typeof args.kb_path === 'string' ? args.kb_path.trim() : ''
      const skills = normalizeSkillNames(args.skills)
      const changes = normalizeChanges(args.changes)
      const advanced = plannedAdvanced(config, args as Record<string, unknown>)
      const experts = Array.isArray(args.experts)
        ? (args.experts as unknown[]).flatMap((raw) => {
            const entry = raw as { key?: unknown; role?: unknown; provider?: unknown; model?: unknown; prompt?: unknown }
            const key = String(entry?.key ?? '').trim()
            if (key === '') return []
            return [{
              key,
              role: entry?.role === undefined ? undefined : String(entry.role),
              provider: entry?.provider === undefined ? undefined : String(entry.provider),
              model: entry?.model === undefined ? undefined : String(entry.model),
              prompt: entry?.prompt === undefined ? undefined : String(entry.prompt),
            }]
          })
        : []
      const draft: MeetingDraft = {
        name,
        goal,
        mode: defaults.mode,
        maxRounds: defaults.maxRounds,
        maxTokens: defaults.maxTokens,
        kbPath,
        skills,
        skillDelivery: defaults.skillDelivery,
        advanced,
        experts,
      }
      // 清单读取失败一律降级为空（skills.ts 内部已兜底）。
      const available = await listInvocableSkills(ctx, workspace, exec.signal)
      // 专家没写路由时卡片显示「继承主持人」；把主持人实际路由带上，用户才看得到继承的是什么。
      const inheritedRoute = { provider: captain.options.provider, model: captain.options.model }
      const plans = config.plans
      if (plans !== undefined && plans.isWebClientAlive()) {
        const kbIndex = kbPath === '' ? undefined : await kbHasIndex(kbPath, workspace)
        const result: PlanDecision = await plans.create({
          captainSessionId: captain.id,
          workspace,
          draft,
          revised: args.revised === true,
          changes,
          availableSkills: available.map((skill) => ({ name: skill.name, description: skill.description })),
          inheritedRoute,
          ...(kbIndex === undefined ? {} : { kbHasIndex: kbIndex }),
        }, exec.signal)
        if (result.kind === 'approved') return planOutput(result.draft, 'approved', result.planId, '')
        if (result.kind === 'revise') return planOutput(result.draft, 'revise', '', result.note)
        if (result.kind === 'cancelled') return planOutput(draft, 'cancelled', '', result.note)
        return planOutput(draft, 'unavailable', '', result.note)
      }
      const detail = renderPlanCard(draft, available, {
        revised: args.revised === true,
        changes,
        inheritedRoute,
      })

      const userQuestions = ctx.get('userQuestions') as
        | {
            ask(request: {
              questions: {
                id: string
                question: string
                detail?: string
                header?: string
                options?: { label: string; description?: string }[]
                intent?: { kind: 'plan-review'; approve: string }
              }[]
              agent?: Agent
              signal?: AbortSignal
            }): Promise<{ answers: AskUserQuestionAnswerItemLike[] }>
          }
        | undefined
      const fallback = planOutput(
        draft,
        'unavailable',
        '',
        userQuestions === undefined ? 'the userQuestions service is not mounted in this composition' : '',
      )
      if (userQuestions === undefined) return fallback

      const questionId = randomUUID()
      let answer
      try {
        answer = await userQuestions.ask({
          questions: [{
            id: questionId,
            question: `确认「${draft.name.trim() === '' ? '未命名会议' : draft.name.trim()}」的会议设置？`,
            detail,
            header: '圆桌会议 · 会议设置确认',
            options: [
              { label: PLAN_APPROVE_LABEL, description: '按上方参数创建会议（专家随后由主持人逐个拉入）' },
              { label: PLAN_REVISE_LABEL, description: '在输入框写明要改的地方，主持人会更新草案并再弹一次' },
            ],
            // 原生 plan-review 载体：detail 放 plan markdown，approve 指向批准选项。
            intent: { kind: 'plan-review', approve: PLAN_APPROVE_LABEL },
          }],
          agent: captain,
          signal: exec.signal,
        })
      } catch (error: unknown) {
        return planOutput(draft, 'unavailable', '', `设置卡片不可用：${(error as Error).message}`)
      }
      const item = answer.answers.find((candidate) => candidate.id === questionId)
      const confirmation = resolvePlanConfirmation(item)
      return planOutput(
        draft,
        confirmation.kind,
        '',
        confirmation.kind === 'revise' || confirmation.kind === 'unavailable' ? confirmation.note : '',
      )
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_add_node',
    description: 'Add an expert node to your meeting: spawns a durable continuable subagent with the meeting charter as its persona. By default the node inherits your current provider/model. Supply provider/model only when the user explicitly wants a different route for this expert. Pass `prompt` (the confirmed settings card\'s experts[].prompt) to narrow this expert\'s focus; it never relaxes the charter red lines.',
    parameters: {
      name: { type: 'string', required: true, description: 'Unique node key inside the meeting (e.g. researcher, engineer, reviewer).' },
      role: { type: 'string', description: 'Role description for this expert (e.g. "security reviewer").' },
      provider: { type: 'string', description: 'Optional LLM provider route. Use only when the user explicitly requests a different provider; requires model.' },
      model: { type: 'string', description: 'Optional model override. Omit to inherit your current model.' },
      reasoning_effort: { type: 'string', description: 'Optional adapter-owned reasoning-effort id for this expert (e.g. high / medium / low — the exact vocabulary is defined by the model capability, not by this plugin). Omit to inherit your own route-owned effort.' },
      prompt: { type: 'string', description: '专家补充定位（可选，来自确认卡 experts[].prompt）：只放宽专长范围，不能放宽总纲红线/拍板边界。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          node_name: { type: 'string', required: true },
          node_id: { type: 'string', required: true },
          provider: { type: 'string', required: true },
          model: { type: 'string', required: true },
          reasoning_effort: { type: 'string', required: true },
          status: { type: 'string', required: true },
        },
      },
      render: (args, value) => [{
        type: 'text',
        text: `Node "${value.node_name}" joined (subagent id ${value.node_id}, ${value.provider}/${value.model}${value.reasoning_effort === '' ? '' : ` @ ${value.reasoning_effort}`}, status ${value.status}${args.prompt !== undefined && String(args.prompt).trim() !== '' ? ', expert focus prompt set' : ''}).`,
      }],
    },
    async execute(args, exec) {
      const captain = requireCaptain(exec)
      const workspace = workspaceOf(captain)
      const stateRoot = stateRootOf(workspace, config.stateDir)
      const located = await findMeetingByCaptain(stateRoot, captain.id)
      if (located === undefined) {
        throw new Error('you are not leading any meeting — call roundtable_create first')
      }
      const meetingId = located.id
      const toolManifests = await config.toolLibrary?.listManifests() ?? []
      const created = await withCaptainLock(stateRoot, meetingId, captain.id, 'add nodes', async (fresh) => {
        const nodeKey = sanitizeKey(String(args.name ?? '').trim())
        if (nodeKey === '') throw new Error('node name must not be empty')
        if (nodeKey === CAPTAIN_KEY || nodeKey === AGGREGATOR_KEY) {
          throw new Error(`node name "${nodeKey}" is reserved`)
        }
        if (fresh.nodes.some((candidate) => candidate.key === nodeKey && candidate.status !== 'removed')) {
          throw new Error(`node "${nodeKey}" already exists in meeting "${fresh.name}"`)
        }
        if (fresh.nodes.filter((candidate) => candidate.status !== 'removed').length >= config.maxNodes) {
          throw new Error(`meeting "${fresh.name}" is at its node cap (${config.maxNodes})`)
        }
        // A2/A5: reasoning effort is captured on the node and forwarded by
        // spawnNode; an empty value means "inherit the captain's effort".
        const reasoningEffort = args.reasoning_effort !== undefined ? String(args.reasoning_effort).trim() : ''
        // 专家补充定位（确认卡 experts[].prompt）：只放宽专长范围，不放宽总纲
        // 红线 —— 该硬边界由 nodePersona() 的「专家补充定位」段声明。空白视为
        // 未给，去掉它才能保证老会议/未填写的节点 persona 与本改动前逐字一致。
        const expertPrompt = args.prompt !== undefined ? String(args.prompt).trim() : ''
        const node: MeetingNode = {
          id: '',
          key: nodeKey,
          role: args.role !== undefined ? String(args.role) : undefined,
          provider: args.provider !== undefined ? String(args.provider) : captain.options.provider,
          model: args.model !== undefined ? String(args.model) : captain.options.model,
          reasoningEffort: reasoningEffort === '' ? undefined : reasoningEffort,
          ...(expertPrompt === '' ? {} : { expertPrompt }),
          status: 'idle',
          joinedAt: Date.now(),
        }
        const limits = config.getExpertLimits?.() ?? { maxTokens: 0, maxOpinions: 0 }
        const toolsPrompt = buildToolsPrompt(fresh, { isCaptain: false, nodeKey }, toolManifests, workspace)
        // R2：会议选中的 skill 清单随 persona 注入；direct 模式下专家需自行
        // 用 `skill` 工具加载，所以清单必须写进 persona（见 members.ts）。
        await spawnNode(ctx, {
          provider: config.memberProvider,
          maxDepth: config.memberMaxDepth,
        } as MemberRuntimeConfig, fresh, node, captain, config.stateDir, exec.signal, limits, {
          names: fresh.skills ?? [],
          delivery: fresh.skillDelivery ?? config.getSkillDelivery?.() ?? 'relay',
          ...(toolsPrompt === '' ? {} : { toolsPrompt }),
        })
        fresh.nodes.push(node)
        fresh.charter = buildCharter(fresh)
        try {
          await writeMeeting(stateRoot, fresh)
        } catch (error: unknown) {
          if (node.id !== '') interruptNode(ctx, captain, node.id)
          throw error
        }
        // 第 1 批：登记 childId → 会议位置，`subagent/end` 才能把这位专家的产出
        // 自动落盘（它即便没调 roundtable_speak，或中途中断，也不会全丢）。
        registerNodeChild(node.id, { stateRoot, meetingId })
        config.toolPolicy?.update(fresh, workspace, toolManifests)
        return {
          node_name: node.key,
          node_id: node.id,
          provider: node.provider ?? '',
          model: node.model ?? '',
          reasoning_effort: node.reasoningEffort ?? '',
          status: node.status,
        }
      })
      return created
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_route_expert',
    description: 'Switch the model route of an existing expert node (captain only; rc.21 M5). Calls the host subagent selectModel contract; the new route takes effect from the expert\'s next step — an already prepared step still uses the old model. On success updates the node provider/model/reasoningEffort and appends routeHistory; on failure (model not in catalog, node missing, host unsupported) the old route is unchanged. Use host model catalog routes only; the plugin does not manage ports, base URLs or keys.',
    parameters: {
      name: { type: 'string', required: true, description: 'Expert node key to re-route (the `key` shown by roundtable_status).' },
      provider: { type: 'string', required: true, description: 'Host model catalog provider id.' },
      model: { type: 'string', required: true, description: 'Host model catalog model id.' },
      reasoning_effort: { type: 'string', description: 'Optional adapter-owned reasoning-effort id (e.g. high / medium / low); omit to follow the model/adapter default.' },
      reason: { type: 'string', description: 'Why this switch was made (recorded in routeHistory).' },
      rule_tag: { type: 'string', description: 'Routing rule tag that prompted this switch, if any (recorded in routeHistory).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          node_name: { type: 'string', required: true },
          provider: { type: 'string', required: true },
          model: { type: 'string', required: true },
          reasoning_effort: { type: 'string', required: true },
          effective_from: { type: 'string', required: true },
          route_history_count: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Node "${value.node_name}" re-routed to ${value.provider}/${value.model}${value.reasoning_effort === '' ? '' : ` @ ${value.reasoning_effort}`}. The new route takes effect from the expert's next step; any already prepared step still uses the old model. routeHistory now has ${value.route_history_count} entr${value.route_history_count === 1 ? 'y' : 'ies'}.`,
      }],
    },
    async execute(args, exec) {
      const captain = requireCaptain(exec)
      const workspace = workspaceOf(captain)
      const stateRoot = stateRootOf(workspace, config.stateDir)
      const nodeKey = String(args.name ?? '').trim()
      const provider = String(args.provider ?? '').trim()
      const model = String(args.model ?? '').trim()
      if (nodeKey === '') throw new Error('node name must not be empty')
      if (provider === '' || model === '') throw new Error('provider and model must both be non-empty')
      const reasoningRaw = args.reasoning_effort !== undefined ? String(args.reasoning_effort).trim() : ''
      const reason = args.reason !== undefined ? String(args.reason).trim().slice(0, 400) : ''
      const ruleTag = args.rule_tag !== undefined ? String(args.rule_tag).trim().slice(0, 64) : ''
      const located = await locateCaptainMeeting(stateRoot, captain.id)
      const meetingId = located.id
      // 1) 会议锁内只做读-判：取出目标节点与旧路由，**不在锁内外呼**。
      const target = await withCaptainLock(stateRoot, meetingId, captain.id, 'route experts', async (fresh) => {
        const node = requireNode(fresh, nodeKey)
        if (node.id === '') throw new Error(`node "${node.key}" has no live subagent session yet`)
        return {
          childId: node.id,
          key: node.key,
          provider: node.provider,
          model: node.model,
          reasoningEffort: node.reasoningEffort,
        }
      })
      const subagents = ctx.subagents as unknown as {
        selectModel?: (
          childId: SessionId,
          selection: { provider: string; model: string; reasoningEffort?: ReasoningEffortId },
          authority: { kind: 'ancestor'; agent: Agent },
          signal: AbortSignal,
        ) => Promise<{ provider: string; model: string; reasoningEffort?: ReasoningEffortId }>
      }
      if (typeof subagents.selectModel !== 'function') {
        throw new Error('the host does not expose subagents.selectModel — cannot switch an expert model (old route unchanged)')
      }
      const selection: { provider: string; model: string; reasoningEffort?: ReasoningEffortId } = {
        provider,
        model,
        ...(reasoningRaw === '' ? {} : { reasoningEffort: ReasoningEffortId(reasoningRaw) }),
      }
      let selected: { provider: string; model: string; reasoningEffort?: ReasoningEffortId }
      try {
        // 2) 宿主外呼在锁外：验证模型目录并写入子会话。失败时会议记录保持旧路由。
        selected = await subagents.selectModel(target.childId as SessionId, selection, { kind: 'ancestor', agent: captain }, exec.signal)
      } catch (error: unknown) {
        throw new Error(`failed to switch model for node "${target.key}": ${error instanceof Error ? error.message : String(error)} (old route unchanged)`)
      }
      // 3) 成功后再进锁，复核节点仍是同一个子会话后更新记录并留痕。
      const applied = await withCaptainLock(stateRoot, meetingId, captain.id, 'route experts', async (fresh) => {
        const node = fresh.nodes.find((candidate) => candidate.key === target.key && candidate.status !== 'removed')
        if (node === undefined || node.id !== target.childId) {
          throw new Error(`node "${target.key}" changed while switching models — the host accepted the new route, but the meeting record was not updated`)
        }
        const from: { provider?: string; model?: string; reasoningEffort?: string } = {
          ...(target.provider === undefined ? {} : { provider: target.provider }),
          ...(target.model === undefined ? {} : { model: target.model }),
          ...(target.reasoningEffort === undefined ? {} : { reasoningEffort: target.reasoningEffort }),
        }
        const to: { provider: string; model: string; reasoningEffort?: string } = {
          provider: String(selected.provider),
          model: String(selected.model),
          ...(selected.reasoningEffort === undefined || String(selected.reasoningEffort) === ''
            ? {}
            : { reasoningEffort: String(selected.reasoningEffort) }),
        }
        node.provider = to.provider
        node.model = to.model
        if (to.reasoningEffort === undefined) delete node.reasoningEffort
        else node.reasoningEffort = to.reasoningEffort
        node.routeHistory = [
          ...(Array.isArray(node.routeHistory) ? node.routeHistory : []),
          {
            ts: Date.now(),
            ...(Object.keys(from).length === 0 ? {} : { from }),
            to,
            ...(reason === '' ? {} : { reason }),
            ...(ruleTag === '' ? {} : { ruleTag }),
          } satisfies RouteChange,
        ].slice(-50)
        fresh.updatedAt = Date.now()
        await writeMeeting(stateRoot, fresh)
        return { node, historyCount: node.routeHistory.length }
      })
      return {
        node_name: applied.node.key,
        provider: applied.node.provider ?? '',
        model: applied.node.model ?? '',
        reasoning_effort: applied.node.reasoningEffort ?? '',
        effective_from: 'next step',
        route_history_count: applied.historyCount,
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_remove_node',
    description: 'Remove an expert node from your meeting: interrupts its live turn, marks it removed, and drops every edge touching it.',
    parameters: {
      name: { type: 'string', required: true, description: 'Key of the node to remove.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          node_name: { type: 'string', required: true },
          removed_edges: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Node "${value.node_name}" removed; ${value.removed_edges} edge(s) dropped.`,
      }],
    },
    async execute(args, exec) {
      const captain = requireCaptain(exec)
      const workspace = workspaceOf(captain)
      const stateRoot = stateRootOf(workspace, config.stateDir)
      const located = await locateCaptainMeeting(stateRoot, captain.id)
      const toolManifests = await config.toolLibrary?.listManifests() ?? []
      const removed = await withCaptainLock(stateRoot, located.id, captain.id, 'remove nodes', async (fresh) => {
        const node = requireNode(fresh, String(args.name ?? ''))
        node.status = 'removed'
        const before = fresh.edges.length
        fresh.edges = fresh.edges.filter((edge) => edge.from !== node.key && edge.to !== node.key)
        fresh.charter = buildCharter(fresh)
        await writeMeeting(stateRoot, fresh)
        config.toolPolicy?.update(fresh, workspace, toolManifests)
        return { node, removedEdges: before - fresh.edges.length }
      })
      if (removed.node.id !== '') interruptNode(ctx, captain, removed.node.id)
      forgetNodeChild(removed.node.id)
      return { node_name: removed.node.key, removed_edges: removed.removedEdges }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_connect',
    description: 'Create a directed channel between two participants (a node key, "captain", or "aggregator"). Direction "forward" = pipeline hand-off; "bidirectional" = debate channel (both sides may address each other).',
    parameters: {
      from: { type: 'string', required: true, description: 'Source endpoint: a node key, "captain", or "aggregator".' },
      to: { type: 'string', required: true, description: 'Target endpoint: a node key, "captain", or "aggregator".' },
      direction: { type: 'string', enum: ['forward', 'bidirectional'], description: 'Channel direction (default forward).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          edge_id: { type: 'string', required: true },
          from: { type: 'string', required: true },
          to: { type: 'string', required: true },
          direction: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Channel ${value.edge_id}: ${value.from} → ${value.to} (${value.direction}).`,
      }],
    },
    async execute(args, exec) {
      const captain = requireCaptain(exec)
      const stateRoot = stateRootOf(workspaceOf(captain), config.stateDir)
      const located = await locateCaptainMeeting(stateRoot, captain.id)
      return withCaptainLock(stateRoot, located.id, captain.id, 'edit channels', async (fresh) => {
        const from = String(args.from ?? '').trim()
        const to = String(args.to ?? '').trim()
        if (!validEndpoint(fresh, from)) throw new Error(`unknown endpoint "${from}"`)
        if (!validEndpoint(fresh, to)) throw new Error(`unknown endpoint "${to}"`)
        if (from === to) throw new Error('an edge cannot connect a participant to itself')
        if (fresh.edges.some((edge) => edge.from === from && edge.to === to)) {
          throw new Error(`channel ${from} → ${to} already exists`)
        }
        const direction = normalizeEdgeDirection(args.direction)
        const edge: MeetingEdge = { id: randomUUID(), from, to, direction, createdAt: Date.now() }
        fresh.edges.push(edge)
        fresh.charter = buildCharter(fresh)
        await writeMeeting(stateRoot, fresh)
        return { edge_id: edge.id, from, to, direction }
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_disconnect',
    description: 'Remove a channel by edge id, or by its from/to endpoints.',
    parameters: {
      edge_id: { type: 'string', description: 'Id of the edge to remove (from roundtable_status or connect).' },
      from: { type: 'string', description: 'Source endpoint (alternative to edge_id).' },
      to: { type: 'string', description: 'Target endpoint (alternative to edge_id).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          removed: { type: 'boolean', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.removed ? 'Channel removed.' : 'No matching channel found.' }],
    },
    async execute(args, exec) {
      const captain = requireCaptain(exec)
      const stateRoot = stateRootOf(workspaceOf(captain), config.stateDir)
      const located = await locateCaptainMeeting(stateRoot, captain.id)
      return withCaptainLock(stateRoot, located.id, captain.id, 'edit channels', async (fresh) => {
        const before = fresh.edges.length
        if (args.edge_id !== undefined) {
          fresh.edges = fresh.edges.filter((edge) => edge.id !== String(args.edge_id))
        } else if (args.from !== undefined && args.to !== undefined) {
          fresh.edges = fresh.edges.filter((edge) => edge.from !== String(args.from) || edge.to !== String(args.to))
        } else {
          throw new Error('provide edge_id, or both from and to')
        }
        fresh.charter = buildCharter(fresh)
        await writeMeeting(stateRoot, fresh)
        return { removed: before !== fresh.edges.length }
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_speak',
    description: 'Report into the meeting transcript — the default channel: durable, feeds the aggregation gateway, and wakes nobody. Use this instead of roundtable_send_message unless someone must act right now. Keep the charter format and the report envelope [REPORT R{轮} {key}] 结论（≤3 条）｜证据｜待决策; [核心产出] is the exact segment the gateway captures. Leave `to` empty to submit to the gateway; set it to a participant key for a directed remark.',
    parameters: {
      content: { type: 'string', required: true, description: 'The full contribution text.' },
      to: { type: 'string', description: 'Directed audience: a node key or "captain". Empty submits to the aggregation gateway.' },
      kind: { type: 'string', enum: ['speech', 'proxy-thinking', 'retrieval'], description: 'Contribution kind (default speech). Use "proxy-thinking" when you speak for a black-box worker model, "retrieval" when reporting knowledge-base retrieval.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          utterance_id: { type: 'string', required: true },
          round: { type: 'integer', required: true },
          tokens_used: { type: 'integer', required: true },
          budget_remaining_tokens: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Contribution recorded (id ${value.utterance_id}, round ${value.round}); meeting token budget remaining ${value.budget_remaining_tokens}.`,
      }],
    },
    async execute(args, exec) {
      const caller = requireCaptain(exec)
      const stateRoot = stateRootOf(workspaceOf(caller), config.stateDir)
      const located = await locateParticipantMeeting(stateRoot, caller.id)
      const recorded = await withMeetingLock(meetingLockKey(stateRoot, located.id), async () => {
        const { meeting, identity } = await requireFreshParticipant(stateRoot, located.id, caller.id)
        const content = String(args.content ?? '').trim()
        if (content === '') throw new Error('content must not be empty')
        const speaker = identity.kind === 'captain' ? CAPTAIN_KEY : identity.name
        const to = args.to !== undefined ? String(args.to).trim() : undefined
        if (to !== undefined && to !== '' && !validEndpoint(meeting, to)) {
          throw new Error(`unknown directed audience "${to}"`)
        }
        const kind = normalizeUtteranceKind(args.kind)
        const utterance = await recordUtterance(
          stateRoot,
          meeting,
          { nodeKey: speaker, kind, content, to: to === '' ? undefined : to },
          { opensNewRound: identity.kind === 'captain' },
        )
        return {
          utterance_id: utterance.id,
          round: utterance.round,
          tokens_used: estimateTokens(content),
          budget_remaining_tokens: Math.max(0, meeting.budget.maxTokens - meeting.budget.usedTokens),
        }
      })
      return recorded
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_send_message',
    description: 'Send a direct message that WAKES the recipient as its next turn — use it only when they must act right now; ordinary reporting goes through roundtable_speak (durable, wakes nobody). When forwarding someone else\'s opinion, quote the reference R{n}[{speaker}] instead of pasting the full text. In "orchestrated" mode only the captain may message nodes (nodes report to the captain); in "egalitarian" mode any participant may message any other — this is how experts debate peer-to-peer.',
    parameters: {
      to: { type: 'string', required: true, description: 'Recipient: "captain" or a node key.' },
      content: { type: 'string', required: true, description: 'The message text.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          delivered: { type: 'string', required: true, description: 'wake (recipient node woken), live (captain steered), or dropped (best effort failed).' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `Message delivered via ${value.delivered}.` }],
    },
    async execute(args, exec) {
      const caller = requireCaptain(exec)
      const stateRoot = stateRootOf(workspaceOf(caller), config.stateDir)
      const located = await locateParticipantMeeting(stateRoot, caller.id)
      const content = String(args.content ?? '').trim()
      if (content === '') throw new Error('content must not be empty')
      const to = String(args.to ?? '').trim()
      if (to === '') throw new Error('recipient must not be empty')
      const prepared = await withMeetingLock(meetingLockKey(stateRoot, located.id), async () => {
        const { meeting, identity } = await requireFreshParticipant(stateRoot, located.id, caller.id)
        await assertUsablePersisting(stateRoot, meeting)
        const speaker = identity.kind === 'captain' ? CAPTAIN_KEY : identity.name
        // 有向边现在参与真实路由约束：系统通道（主持人与专家之间、专家到汇总）
        // 始终可用；专家间直达按 edge.direction 生效，且只在 egalitarian 模式开放。
        const denial = routeDenial(meeting, speaker, to)
        if (denial !== undefined) throw new Error(denial)
        if (to === CAPTAIN_KEY) {
          // Captain-bound messages are persisted in the transcript; live steering happens after the lock.
          await recordUtterance(stateRoot, meeting, { nodeKey: speaker, kind: 'speech', content, to: CAPTAIN_KEY })
          return { kind: 'captain' as const, meeting, speaker }
        }
        const recipient = requireNode(meeting, to)
        if (recipient.id === '') throw new Error(`node "${to}" has no live subagent yet`)
        await recordUtterance(stateRoot, meeting, { nodeKey: speaker, kind: 'speech', content, to })
        return { kind: 'node' as const, meeting, speaker, recipient }
      })
      const captainLive = ctx.agents.get(prepared.meeting.captainSessionId as import('@deepseek-ai/dsh-session').SessionId)
      if (prepared.kind === 'captain') {
        if (captainLive !== undefined && prepared.speaker !== CAPTAIN_KEY) {
          const delivered = steerCaptain(captainLive, `RoundTable message from ${prepared.speaker}:\n\n${content}`)
          return { delivered: delivered ? 'live' : 'dropped' }
        }
        return { delivered: 'dropped' }
      }
      if (captainLive !== undefined) {
        const accepted = await deliverToNode(ctx, captainLive, prepared.recipient.id, content, exec.signal)
        return { delivered: accepted ? 'wake' : 'dropped' }
      }
      return { delivered: 'dropped' }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_summarize',
    description: 'Pull the aggregation gateway digest: a deterministic structured merge of the transcript (per-speaker recent lines). Use it to stay aligned without reading every raw line; you may then condense it further in your own reply.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          digest: { type: 'string', required: true },
          speech_count: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `[Gateway digest]\n${value.digest}` }],
    },
    async execute(_args, exec) {
      const caller = requireCaptain(exec)
      const stateRoot = stateRootOf(workspaceOf(caller), config.stateDir)
      const located = await locateParticipantMeeting(stateRoot, caller.id)
      const utterances = await readTranscript(stateRoot, located.id)
      return {
        digest: aggregateUtterances(utterances),
        speech_count: utterances.filter((utterance) => utterance.kind === 'speech' || utterance.kind === 'proxy-thinking').length,
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_request_decision',
    description: 'Pause the meeting and ask the human for a decision (Human-in-the-loop). The user picks one option or types their own; the turn blocks until answered. scope="direction" (default) is only for critical direction forks: work path, budget/goal, roster/topology, KB scope, or changing the conclusion; ordinary factual Q&A and formatting confirmations are not critical. If the meeting\'s direction gate is off, direction requests are refused — decide within the goal and budget and proceed. scope="review" is only for mandatory human approvals (e.g. starting 针锋相对) and is never blocked by that gate.',
    parameters: {
      question: { type: 'string', required: true, description: 'The decision to put to the user (e.g. "架构方案 A 还是 B？").' },
      options: {
        type: 'array',
        items: { type: 'string' },
        description: 'Option labels (e.g. ["方案 A：模块化", "方案 B：一体化"]). The user may also type a custom answer.',
      },
      scope: {
        type: 'string',
        enum: ['direction', 'review'],
        description: 'direction (default): critical direction fork, refused when this meeting\'s gate is off. review: mandatory human approval (e.g. starting 针锋相对), never blocked by that gate.',
      },
      claim_ids: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional claim ids this card decides. After the answer they are settled with adjudgedBy="user"; anything unreadable stays open — the ledger never guesses. Omit for a process question.',
      },
      multi_select: {
        type: 'boolean',
        description: 'Let the user tick MORE THAN ONE option in a single card. Use it for "which of these findings are real?" (review endorsements, defect shortlists) instead of asking one card per item — the selected labels come back joined by " · ". Leave it off for "pick one plan" decisions.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          decision_id: { type: 'string', required: true },
          chosen: { type: 'string', required: true },
          custom_answer: { type: 'string' },
          claims_settled: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                status: { type: 'string', required: true },
              },
            },
            description: 'Claims this answer actually settled. Anything in claim_ids that is missing here stayed open — the ledger never guesses an answer it could not read.',
          },
          claims_left_open: { type: 'integer', description: 'How many of the attached claim_ids remain undecided (no legible answer for them).' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Human decision ${value.decision_id}: ${value.chosen}${value.custom_answer !== undefined && value.custom_answer !== '' ? ` (custom: ${value.custom_answer})` : ''}`,
      }],
    },
    async execute(args, exec) {
      const captain = requireCaptain(exec)
      const stateRoot = stateRootOf(workspaceOf(captain), config.stateDir)
      const located = await locateCaptainMeeting(stateRoot, captain.id)
      const requestedScope = args.scope
      if (requestedScope !== undefined && requestedScope !== 'direction' && requestedScope !== 'review') {
        throw new Error('scope must be "direction" or "review"')
      }
      const scope = requestedScope ?? 'direction'
      // M3：方向决策开关只拦普通方向类请示；缺失 advanced 的旧会议按默认开启。
      // scope=review 是强制人工审批，不能被“AI 自主推进”吞掉。
      if (scope === 'direction' && located.advanced?.directionGate === false) {
        throw new Error('direction decision gate is off for this meeting: roundtable_request_decision(scope="direction") is blocked — decide within the meeting goal and budget and proceed. Only mandatory human approvals may use scope="review".')
      }
      const multiSelect = args.multi_select === true
      const question = String(args.question ?? '').trim()
      if (question === '') throw new Error('question must not be empty')
      const optionLabels = Array.isArray(args.options)
        ? (args.options as unknown[]).map((option) => String(option).trim()).filter((option) => option !== '')
        : []
      // 账本挂接：卡片上可以声明「这张卡在裁决哪几条主张」。
      // 只收字符串 id，不存在的主张 id 在结算时自然匹配不到（不会凭空造条目）。
      const claimIds = Array.isArray(args.claim_ids)
        ? (args.claim_ids as unknown[]).map((id) => String(id).trim()).filter((id) => id !== '')
        : []
      const decision: MeetingDecision = {
        id: randomUUID(),
        question,
        options: optionLabels,
        status: 'pending',
        ts: Date.now(),
        scope,
        ...(claimIds.length > 0 ? { claimIds } : {}),
      }
      await withCaptainLock(stateRoot, located.id, captain.id, 'request decisions', async (fresh) => {
        fresh.decisions.push(decision)
        await writeMeeting(stateRoot, fresh)
      })

      const userQuestions = ctx.get('userQuestions') as
        | { ask(request: { questions: { id: string; question: string; header?: string; options?: { label: string; description?: string }[]; multiSelect?: boolean }[]; agent?: Agent; signal?: AbortSignal }): Promise<{ answers: { id: string; selected: string[]; custom?: string }[] }> }
        | undefined
      if (userQuestions === undefined) {
        decision.status = 'resolved'
        decision.chosen = '(unavailable)'
        await withMeetingLock(meetingLockKey(stateRoot, located.id), async () => {
          const fresh = await readMeeting(stateRoot, located.id)
          if (fresh !== undefined) await writeMeeting(stateRoot, fresh)
        })
        throw new Error('roundtable: human decision unavailable — the userQuestions service is not mounted in this composition')
      }
      const answer = await userQuestions.ask({
        questions: [{
          id: decision.id,
          question,
          header: '圆桌会议 · 需人类决策',
          ...(optionLabels.length > 0 ? { options: optionLabels.map((label) => ({ label })) } : {}),
          // 第 4 批：多选把"哪些缺陷是真的"这类认定从 N 次往返压到 1 次。
          ...(multiSelect ? { multiSelect: true } : {}),
        }],
        agent: captain,
        signal: exec.signal,
      })
      const item = answer.answers.find((candidate) => candidate.id === decision.id)
      const selected = Array.isArray(item?.selected) ? item.selected : []
      // 多选时把勾选的标签连起来（" · "），单选保持单一标签。
      const chosen = multiSelect && selected.length > 1 ? selected.join(' · ') : selected[0]
      const customAnswer = item?.custom !== undefined && item.custom !== '' ? item.custom : undefined
      await withMeetingLock(meetingLockKey(stateRoot, located.id), async () => {
        const fresh = await readMeeting(stateRoot, located.id)
        if (fresh === undefined) return
        const target = fresh.decisions.find((candidate) => candidate.id === decision.id)
        if (target !== undefined) {
          target.status = 'resolved'
          target.chosen = chosen
          if (customAnswer !== undefined) target.customAnswer = customAnswer
        }
        await writeMeeting(stateRoot, fresh)
      })
      // 账本结算：用户拍了板，就把他真正回应过的主张记上「谁定的、怎么定的」。
      // 三条铁律都在 settleDecisionCard 里：读不懂不结、没回应不结、裁决者恒为 user。
      const settled: { id: string; status: string }[] = []
      if (claimIds.length > 0) {
        const claims = await readClaimList(stateRoot, located.id)
        const adjudications = settleDecisionCard({
          answer: `${chosen ?? ''} ${customAnswer ?? ''}`.trim(),
          chosen: chosen ?? '',
          customAnswer,
          selected,
          claims,
          claimIds,
        })
        for (const adjudication of adjudications) {
          const applied = await adjudicateClaim(stateRoot, located.id, adjudication.claimId, {
            status: adjudication.status,
            adjudgedBy: adjudication.adjudgedBy,
            reason: adjudication.reason,
          })
          if (applied !== undefined) settled.push({ id: applied.id, status: applied.status })
        }
      }
      return {
        decision_id: decision.id,
        chosen: chosen ?? '(no selection)',
        ...(customAnswer !== undefined ? { custom_answer: customAnswer } : {}),
        ...(claimIds.length > 0 ? { claims_settled: settled, claims_left_open: claimIds.length - settled.length } : {}),
      }
    },
  }))

  // ------------------------------------------------------------ 决策账本
  ctx.tools.register(defineTool({
    name: 'roundtable_claim',
    description: 'Put ONE claim (proposal / risk / question) on the meeting\'s decision ledger so it can be tracked to a verdict. Experts register what the meeting must decide; the captain registers what it wants on record. needs_decision=true asks the human — the claim is parked as pending and the captain raises the card, so experts never block. Idempotent by content.',
    parameters: {
      text: {
        type: 'string',
        required: true,
        description: 'The claim in ONE sentence. No process narration.',
      },
      kind: {
        type: 'string',
        enum: ['proposal', 'risk', 'question'],
        description: 'Claim kind; omit to classify from the wording.',
      },
      needs_decision: {
        type: 'boolean',
        description: 'Ask the human to settle THIS claim; the captain raises the card next round.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          claim_id: { type: 'string', required: true },
          status: { type: 'string', required: true },
          duplicate: { type: 'boolean', required: true },
          ledger_open: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.duplicate === true
          ? `Claim already on the ledger: ${value.claim_id} (status ${value.status}); ${value.ledger_open} claim(s) still undecided.`
          : `Claim recorded: ${value.claim_id} (status ${value.status}); ${value.ledger_open} claim(s) still undecided.`,
      }],
    },
    async execute(args, exec) {
      const caller = requireAnyParticipant(exec)
      const stateRoot = stateRootOf(workspaceOf(caller), config.stateDir)
      const located = await locateParticipantMeeting(stateRoot, caller.id)
      const text = String(args.text ?? '').trim()
      if (text === '') throw new Error('text must not be empty')
      const kindArg = typeof args.kind === 'string' ? args.kind : ''
      const kind = kindArg === 'proposal' || kindArg === 'risk' || kindArg === 'question'
        ? kindArg
        : classifyClaim(text)
      const claim = await withMeetingLock(meetingLockKey(stateRoot, located.id), async () => {
        const { meeting, identity } = await requireFreshParticipant(stateRoot, located.id, caller.id)
        await assertUsablePersisting(stateRoot, meeting)
        const existing = await readClaimList(stateRoot, located.id)
        // 幂等按"去标点后的前 24 个实义字"：同一句话被说两遍不该记两条主张。
        const key = text.replace(/[\s，,。.；;：:]+/gu, '').slice(0, 24)
        const duplicate = existing.find((item) => item.text.replace(/[\s，,。.；;：:]+/gu, '').slice(0, 24) === key)
        if (duplicate !== undefined) return { claim: duplicate, duplicate: true }
        const speaker = identity.kind === 'captain' ? CAPTAIN_KEY : identity.name
        const created: MeetingClaim = {
          id: `${speaker}-${randomUUID().slice(0, 8)}#1`,
          utteranceId: '',
          by: speaker,
          round: meeting.round,
          text: text.length > 160 ? `${text.slice(0, 159)}…` : text,
          kind,
          status: 'open',
          ts: Date.now(),
        }
        await appendClaim(stateRoot, located.id, created)
        // 专家要求拍板 → 落一条待办，由主持人下一轮冒泡成决策卡。
        // 专家**不直接**调用 request_decision：那会绕过主持人的统一编排，
        // 也会让用户在毫无上下文时突然被弹一张卡。
        if (args.needs_decision === true && identity.kind === 'node') {
          await appendUserAction(stateRoot, located.id, {
            id: randomUUID(),
            kind: 'claim-decision',
            nodeKey: speaker,
            text: created.id,
            ts: Date.now(),
          } as UserAction)
        }
        return { claim: created, duplicate: false }
      })
      const all = await readClaimList(stateRoot, located.id)
      return {
        claim_id: claim.claim.id,
        status: claim.claim.status,
        duplicate: claim.duplicate,
        ledger_open: tallyClaims(all).open,
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_adjudicate',
    description: 'Captain-only. Record the captain\'s verdict on ONE claim: accepted / rejected / parked; reason is mandatory. A verdict without a reason is a mood, not a decision. Settled claims are never overwritten. This tool cannot record a verdict attributed to the user — ask the human with roundtable_request_decision and let the factual answer settle the ledger.',
    parameters: {
      claim_id: { type: 'string', required: true, description: 'Claim id exactly as shown by the ledger or roundtable_claim.' },
      status: {
        type: 'string',
        required: true,
        enum: ['accepted', 'rejected', 'parked'],
        description: 'accepted = adopt; rejected = explicitly no; parked = deliberately not now (a decision, not an omission).',
      },
      reason: { type: 'string', required: true, description: 'Why the captain decided this.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          claim_id: { type: 'string', required: true },
          status: { type: 'string', required: true },
          ledger_open: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Claim ${value.claim_id} → ${value.status}; ${value.ledger_open} claim(s) still undecided.`,
      }],
    },
    async execute(args, exec) {
      const caller = requireCaptain(exec)
      const stateRoot = stateRootOf(workspaceOf(caller), config.stateDir)
      const located = await locateCaptainMeeting(stateRoot, caller.id)
      const claimId = String(args.claim_id ?? '').trim()
      const status = args.status
      if (status !== 'accepted' && status !== 'rejected' && status !== 'parked') {
        throw new Error('status must be one of accepted / rejected / parked')
      }
      const reason = String(args.reason ?? '').trim()
      if (reason === '') throw new Error('reason must not be empty — a verdict without a reason is not a decision')
      await withMeetingLock(meetingLockKey(stateRoot, located.id), async () => {
        const { meeting } = await requireFreshParticipant(stateRoot, located.id, caller.id)
        const refusal = adjudicationRefusal(meeting, caller.id, args as Record<string, unknown>)
        if (refusal !== undefined) throw new Error(refusal)
        await assertUsablePersisting(stateRoot, meeting)
      })
      const applied = await adjudicateClaim(stateRoot, located.id, claimId, {
        status,
        adjudgedBy: 'captain',
        reason,
      })
      if (applied === undefined) {
        throw new Error(`no claim with id "${claimId}" on this meeting's ledger — read the ledger from roundtable_status first`)
      }
      const all = await readClaimList(stateRoot, located.id)
      return { claim_id: applied.id, status: applied.status, ledger_open: tallyClaims(all).open }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_status',
    description: 'Meeting snapshot: nodes with live activity, edges, budget, pending decisions, and the transcript tail. Poll it at the start of every round. Pass since=<the previous call\'s next_since> to receive ONLY new lines — cursor pagination that never skips a line; omitted, it returns the last 10. The cached knowledge-base digests print as one line each unless you pass kb_full=true.',
    parameters: {
      since: { type: 'integer', description: 'Cursor returned as next_since by the previous call: return only utterances at or after it. Omit to get the last 10.' },
      kb_full: { type: 'boolean', description: 'Print the full cached KB digests instead of only their first line (default false — keeps every poll cheap).' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true, properties: {} },
      render: (_args, value) => [{ type: 'text', text: renderStatus(value as Record<string, unknown>) }],
    },
    async execute(args, exec) {
      const caller = requireCaptain(exec)
      const workspace = workspaceOf(caller)
      const stateRoot = stateRootOf(workspace, config.stateDir)
      const located = await locateParticipantMeeting(stateRoot, caller.id)
      const { meeting, identity } = await withMeetingLock(
        meetingLockKey(stateRoot, located.id),
        () => requireFreshParticipant(stateRoot, located.id, caller.id),
      )
      if (config.toolPolicy !== undefined) {
        const manifests = await config.toolLibrary?.listManifests() ?? []
        config.toolPolicy.update(meeting, workspace, manifests)
      }
      const activity = await reconcileNodeLiveness(ctx, meeting.captainSessionId, meeting.nodes)
      const utterances = await readTranscript(stateRoot, meeting.id)
      const userActions = await readUserActions(stateRoot, meeting.id)
      // 增量游标（第 4 步）：本工具是主持人每轮都要调的那一个，把同一批"尾巴"
      // 重复塞进历史是运行期最贵的一处浪费。since 采用"绝不跳过"的分页语义：
      // 单次超出 STATUS_TAIL_MAX 的部分留给下一次调用，而不是静默丢弃。
      const sinceArg = args.since
      const since = typeof sinceArg === 'number' && Number.isFinite(sinceArg) && sinceArg > 0
        ? Math.min(Math.floor(sinceArg), utterances.length)
        : Math.max(0, utterances.length - STATUS_TAIL_DEFAULT)
      const tail = utterances.slice(since)
      const shownUtterances = tail.slice(0, STATUS_TAIL_MAX)
      const nextSince = since + shownUtterances.length
      const kbFull = args.kb_full === true
      // 第 3 批：真实用量（provider 上报）。既作为派生输出，也 best-effort
      // 缓存回 `meeting.budget.usedTokensReal`，供快照与导出读取；熔断口径
      // 完全不受影响（仍走 usedTokens）。
      const realUsage = meetingRealUsage(
        ctx,
        meeting.nodes.filter((node) => node.status !== 'removed' && node.id !== '').map((node) => node.id),
        meeting.captainSessionId,
      )
      if (realUsage.measuredSessions > 0 && meeting.budget.usedTokensReal !== realUsage.measuredTotal) {
        try {
          await withMeetingLock(meetingLockKey(stateRoot, meeting.id), async () => {
            const fresh = await readMeeting(stateRoot, meeting.id)
            if (fresh === undefined) return
            fresh.budget.usedTokensReal = realUsage.measuredTotal
            await writeMeeting(stateRoot, fresh)
          })
        } catch {
          // 缓存写失败绝不能影响状态查询。
        }
      }
      // 决策账本：主持人每轮都能看见账本的全貌与缺口。
      // `open_claims` 单独列出来（而不是只给计数），因为这个工具的价值是
      // 让主持人**看见哪些主张还没人管**——只给一个数字，它会被忽略。
      const ledger = await readClaims(stateRoot, meeting.id)
      const tally = tallyClaims(ledger.claims)
      return {
        meeting_id: meeting.id,
        meeting_name: meeting.name,
        mode: meeting.mode,
        status: meeting.status,
        viewer: identity.kind === 'captain' ? CAPTAIN_KEY : identity.name,
        round: meeting.round,
        kb_path: meeting.kbPath ?? '',
        skills: meeting.skills ?? [],
        skill_delivery: meeting.skillDelivery ?? config.getSkillDelivery?.() ?? 'relay',
        budget: {
          max_rounds: meeting.budget.maxRounds,
          max_tokens: meeting.budget.maxTokens,
          used_rounds: meeting.budget.usedRounds,
          used_tokens: meeting.budget.usedTokens,
        },
        // 第 3 批：真实用量（provider 上报，仅 live 会话可测）——与上面的
        // "发言文本粗估"并列展示，主持人才能对用户说清两者的区别。
        tokens_real: {
          measured_total: realUsage.measuredTotal,
          measured_sessions: realUsage.measuredSessions,
          unmeasured_sessions: realUsage.unmeasuredSessions,
          captain_total: realUsage.captainTotal ?? -1,
        },
        ledger: {
          ...tally,
          summary: summarizeTally(tally),
          malformed: ledger.malformed,
        },
        open_claims: ledger.claims
          .filter((claim) => claim.status === 'open')
          .map((claim) => ({
            id: claim.id,
            by: claim.by,
            round: claim.round,
            kind: claim.kind,
            text: claim.text,
          })),
        nodes: meeting.nodes
          .filter((node) => node.status !== 'removed')
          .map((node) => {
            // 上下文压力：比 token 预算更早的信号 —— 预算说"花了多少"，
            // 压力说"这位专家的下一次请求还装不装得下"。测不到就给 undefined，
            // 绝不用 0 冒充（那会让主持人以为它很空闲）。
            const pressure = node.id === '' ? undefined : sessionPressureOf(ctx, node.id)
            return {
              key: node.key,
              role: node.role ?? '',
              provider: node.provider ?? '',
              model: node.model ?? '',
              reasoning_effort: node.reasoningEffort ?? '',
              status: node.status,
              activity: activity.get(node.key) ?? 'unspawned',
              last_error: node.lastError ?? '',
              ...(pressure !== undefined
                ? {
                    context_pressure: {
                      projected_tokens: pressure.projectedTokens,
                      window: pressure.contextWindow,
                      ratio: Math.round(pressure.ratio * 100) / 100,
                    },
                  }
                : {}),
            }
          }),
        edges: meeting.edges.map((edge) => ({
          id: edge.id,
          from: edge.from,
          to: edge.to,
          direction: edge.direction,
        })),
        pending_decisions: meeting.decisions
          .filter((decision) => decision.status === 'pending')
          .map((decision) => ({ id: decision.id, question: decision.question, options: decision.options })),
        pending_actions: userActions.map((action) => ({
          id: action.id,
          kind: action.kind,
          node_key: action.nodeKey ?? '',
          role: action.role ?? '',
          provider: action.provider ?? '',
          model: action.model ?? '',
          text: action.text,
        })),
        recent_utterances: shownUtterances.map((utterance) => ({
          speaker: utterance.nodeKey,
          kind: utterance.kind,
          // 先取 [核心产出] 再截断：同样是几百字符的配额，取发言开头
          // （[当前状态]）几乎拿不到结论，取核心产出才是主持人真正要的东西。
          content: extractCore(utterance.summary ?? utterance.content).slice(0, STATUS_LINE_CHARS),
          to: utterance.to ?? '',
          round: utterance.round,
        })),
        next_since: nextSince,
        has_more: tail.length > shownUtterances.length,
        kb_full: kbFull,
        kb_digest: await kbDigestOverview(stateRoot, meeting.id),
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_kb_digest',
    description: 'Record (or refresh) a knowledge-base digest in the meeting cache after YOU read a KB file. The plugin stats the file itself and stores path+size+mtimeMs as the invalidation key; from then on roundtable_status shows that entry with valid=true and you reuse the summary instead of reading the file again — this is what stops you and the expert paying for the same file twice, and the cache itself costs no tokens. Check roundtable_status FIRST: if the entry is already valid, reuse it and do not read the file. Requires the captain.',
    parameters: {
      path: { type: 'string', required: true, description: 'KB file path: absolute, or relative to the meeting\'s kb_path.' },
      digest: { type: 'string', required: true, description: 'The distilled points you will actually reuse (a summary, not a copy of the file).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', required: true },
          size: { type: 'integer', required: true },
          mtime_ms: { type: 'integer', required: true },
          cached_entries: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Knowledge-base digest cached for ${value.path} (${value.size} bytes); ${value.cached_entries} entry(ies) in this meeting's cache.`,
      }],
    },
    async execute(args, exec) {
      const captain = requireCaptain(exec)
      const stateRoot = stateRootOf(workspaceOf(captain), config.stateDir)
      const located = await locateCaptainMeeting(stateRoot, captain.id)
      return withCaptainLock(stateRoot, located.id, captain.id, 'record a knowledge-base digest', async (fresh) => {
        const raw = String(args.path ?? '').trim()
        if (raw === '') throw new Error('path must not be empty')
        // Relative paths resolve against the meeting's own kb_path so the
        // captain can write the short name it just saw in the KB listing.
        const kbPath = fresh.kbPath ?? ''
        const resolved = isAbsolute(raw) ? raw : (kbPath === '' ? raw : join(kbPath, raw))
        let info
        try {
          info = await stat(resolved)
        } catch (error: unknown) {
          // 把系统错误码带上：EACCES（没权限）与 ENOENT（不存在）对用户是
          // 完全不同的问题，统一说成"not found or unreadable"会让人无从下手。
          const code = (error as NodeJS.ErrnoException).code
          throw new Error(`knowledge-base file not found or unreadable: ${resolved}${code === undefined ? '' : ` (${code})`}`)
        }
        if (!info.isFile()) throw new Error(`not a file: ${resolved}`)
        const digestText = String(args.digest ?? '').trim()
        if (digestText === '') throw new Error('digest must not be empty')
        const cache = await readKbDigest(stateRoot, fresh.id)
        const entries = mergeKbDigestEntry(cache.entries, {
          path: resolved,
          size: info.size,
          mtimeMs: info.mtimeMs,
          digest: digestText,
          ts: Date.now(),
        })
        await writeKbDigest(stateRoot, fresh.id, entries)
        return {
          path: resolved,
          size: info.size,
          mtime_ms: Math.round(info.mtimeMs),
          cached_entries: entries.length,
        }
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_kb_read',
    description: 'Read a knowledge-base file through the meeting\'s mediated reader (rc.21 M6). path is relative to the meeting kb_path (an absolute path inside the KB is also accepted); offset/limit are 1-based start line and max lines (default 200, max 500) so one read cannot flood context. Path escape via .. or symlinks is rejected. With the KB limit on: files smaller than the threshold and files under trusted folders are unrestricted; other files count per meeting + file (shared by captain and all experts), and over the limit asks the user (allow once / exempt this file for the meeting / deny; 60s timeout, offline = deny). Only successful reads count and counts persist in the meeting directory. With the limit off the tool still reads normally without counting. Use roundtable_kb_digest for cached summaries: a cache HIT needs no read and no count.',
    parameters: {
      path: { type: 'string', required: true, description: 'KB file path relative to the meeting kb_path (or absolute, still inside the KB).' },
      offset: { type: 'integer', description: '1-based first line to return (default 1).' },
      limit: { type: 'integer', description: 'Maximum number of lines to return (default 200, capped at 500).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', required: true },
          content: { type: 'string', required: true },
          total_lines: { type: 'integer', required: true },
          start_line: { type: 'integer', required: true },
          end_line: { type: 'integer', required: true },
          returned_lines: { type: 'integer', required: true },
          truncated: { type: 'boolean', required: true },
          decision: { type: 'string', required: true },
          counted: { type: 'boolean', required: true },
          limit: { type: 'integer', required: true },
          used: { type: 'integer', required: true },
          remaining: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => {
        const note = value.counted
          ? `Counted as a restricted read (used ${value.used}/${value.limit}, remaining ${value.remaining}).`
          : value.decision === 'approved-exempt'
            ? 'Exempted for this file in this meeting; not counted.'
            : value.decision === 'unlimited'
              ? 'KB read limit is disabled; not counted.'
              : value.decision === 'small-file'
                ? 'Small file (below the threshold); not counted.'
                : value.decision === 'trusted-folder'
                  ? 'Trusted folder; not counted.'
                  : 'Not counted.'
        return [{
          type: 'text',
          text: `Knowledge-base file ${value.path} (lines ${value.start_line}-${value.end_line} of ${value.total_lines}${value.truncated ? ', truncated' : ''}). ${note}\n${value.content}`,
        }]
      },
    },
    async execute(args, exec) {
      const caller = requireCaptain(exec)
      const workspace = workspaceOf(caller)
      const stateRoot = stateRootOf(workspace, config.stateDir)
      const meeting = await locateParticipantMeeting(stateRoot, caller.id)
      if ((meeting.kbPath ?? '').trim() === '') {
        throw new Error('this meeting has no knowledge base configured — set kb_path first')
      }
      const guard = meeting.advanced?.kbGuard ?? defaultMeetingDefaults().kbGuard
      const result = await readKbFile({
        stateRoot,
        meetingId: meeting.id,
        workspace,
        kbPath: meeting.kbPath ?? '',
        guard,
        path: String(args.path ?? ''),
        ...(typeof args.offset === 'number' ? { offset: args.offset } : {}),
        ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
        signal: exec.signal,
        askApproval: (info) => askKbReadApproval(ctx, caller, exec.signal, meeting.name, info),
      })
      return {
        path: result.path,
        content: result.content,
        total_lines: result.totalLines,
        start_line: result.startLine,
        end_line: result.endLine,
        returned_lines: result.returnedLines,
        truncated: result.truncated,
        decision: result.decision,
        counted: result.counted,
        limit: result.limit,
        used: result.used,
        remaining: result.remaining,
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_actions_clear',
    description: 'Clear the meeting\'s pending user-actions file (user-actions.jsonl) after you executed every recorded action with the roundtable_* tools. Only call this after each action was applied successfully; on a failure keep the record and explain why. Returns how many actions were cleared, plus how many unparseable lines had to be dropped (report a non-zero count to the user — an action was lost).',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          cleared: { type: 'integer', required: true },
          malformed: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.malformed > 0
          ? `Cleared ${value.cleared} pending user action(s), and dropped ${value.malformed} unparseable line(s) — tell the user those operations were lost and could not be executed.`
          : `Cleared ${value.cleared} pending user action(s).`,
      }],
    },
    async execute(_args, exec) {
      const captain = requireCaptain(exec)
      const workspace = workspaceOf(captain)
      const stateRoot = stateRootOf(workspace, config.stateDir)
      const located = await locateCaptainMeeting(stateRoot, captain.id)
      return withCaptainLock(stateRoot, located.id, captain.id, 'clear user actions', async (fresh) => {
        return clearUserActions(stateRoot, fresh.id)
      }, { allowMuted: true })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_start_review',
    description: 'Start a 针锋相对 (adversarial) review pass of a settled plan: records the user\'s original question and the captain\'s plan into review.json, so the Web review window can show them. First pass = reviewPass 1. After a previous pass was finished (status done), calling this again starts the next review pass (reviewPass + 1, closed loop 闭环复审) and preserves the previous pass in history; the captain may open at most 2 re-review passes beyond the first (maxReviewPass 3). To go beyond the cap, the user must have explicitly approved: pass user_approved_extra_pass=true. Requires the captain.',
    parameters: {
      question: { type: 'string', required: true, description: 'The user\'s original question / topic.' },
      plan: { type: 'string', required: true, description: 'The settled plan and its explanation (the object under review).' },
      user_approved_extra_pass: { type: 'boolean', description: 'Set true ONLY when the user explicitly approved exceeding the re-review cap (maxReviewPass). Never set on your own.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          review_id: { type: 'string', required: true },
          status: { type: 'string', required: true },
          review_pass: { type: 'integer', required: true },
          max_review_pass: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Review started (id ${value.review_id}, status ${value.status}, review pass ${value.review_pass}/${value.max_review_pass}). Tell the experts to attack ONLY the plan (red-team).`,
      }],
    },
    async execute(args, exec) {
      const captain = requireCaptain(exec)
      const stateRoot = stateRootOf(workspaceOf(captain), config.stateDir)
      const located = await locateCaptainMeeting(stateRoot, captain.id)
      const question = String(args.question ?? '').trim()
      const plan = String(args.plan ?? '').trim()
      if (question === '' || plan === '') throw new Error('question and plan must not be empty')
      return withCaptainLock(stateRoot, located.id, captain.id, 'start a review', async (fresh) => {
        // S1 覆盖保护：进行中的评审（含已支持/驳回记录）不允许被静默覆盖。
        const existing = await readReview(stateRoot, fresh.id)
        if (existing !== undefined && existing.status !== 'done') {
          throw new Error(`a review is already in progress (status ${existing.status}) — finish it before starting a new pass`)
        }
        // 复审轮次（C3）：上一轮已 done → reviewPass+1；超上限须用户显式批准。
        const previousPass = existing?.status === 'done' && typeof existing.reviewPass === 'number' ? existing.reviewPass : 0
        const reviewPass = previousPass + 1
        const maxReviewPass = existing?.maxReviewPass ?? 3
        if (reviewPass > maxReviewPass && args.user_approved_extra_pass !== true) {
          throw new Error(`re-review cap reached (pass ${reviewPass} > max ${maxReviewPass}) — ask the user to approve continuing, then retry with user_approved_extra_pass=true, or export and finish the review`)
        }
        const now = Date.now()
        const review: ReviewRecord = {
          meetingId: fresh.id,
          question,
          plan,
          status: 'reviewing',
          reviewPass,
          maxReviewPass,
          schemaVersion: 2,
          viewpoints: [],
          startedAt: now,
          updatedAt: now,
          // 保留上一轮快照（闭环核对"旧缺陷是否修复"的依据）。
          history: existing?.status === 'done' ? [...(existing.history ?? []), {
            pass: existing.reviewPass,
            question: existing.question,
            plan: existing.plan,
            viewpoints: existing.viewpoints,
            finishedAt: existing.finishedAt ?? now,
          }] : [],
        }
        await writeReview(stateRoot, fresh.id, review)
        return { review_id: fresh.id, status: review.status, review_pass: review.reviewPass, max_review_pass: review.maxReviewPass }
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_collect_review',
    description: 'Collect the red-team experts\' objections from the transcript into review.json (viewpoints), then the Web review window becomes ready. Call this after the experts have spoken (roundtable_speak). Idempotent: already-collected utterances are skipped. Requires the captain.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          collected: { type: 'integer', required: true },
          split_attempts: { type: 'integer', required: true },
          split_failures: { type: 'integer', required: true },
          status: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Review collected: ${value.collected} viewpoint(s) (${value.split_attempts} split attempt(s)`
          + `${value.split_failures > 0 ? `, ${value.split_failures} fell back to the local splitter` : ''}`
          + `), status ${value.status}.`,
      }],
    },
    async execute(_args, exec) {
      const captain = requireCaptain(exec)
      const stateRoot = stateRootOf(workspaceOf(captain), config.stateDir)
      const located = await locateCaptainMeeting(stateRoot, captain.id)

      // ── 第一段（持锁，短）──
      // 只做「读 transcript + 算出待收集集合 + 置 reviewing」，**不调 LLM**。
      //
      // 早先整段（含 N 次 LLM 调用）都在 `withCaptainLock` 里：拆分器单次超时
      // 60s，20 条待拆就是最坏 20 分钟持续持锁，期间 speak / status /
      // send_message / 所有 RPC 全部排队 —— 用户看到的是"界面卡住、状态不刷新"。
      // LLM 是外呼，绝不能占着会议锁。
      const pending = await withCaptainLock(stateRoot, located.id, captain.id, 'collect review', async (fresh) => {
        const review = await readReview(stateRoot, fresh.id)
        if (review === undefined) throw new Error('no review in progress — call roundtable_start_review first')
        // 幂等键 = utteranceId 集合（观点拆分后 viewpoint.id 已变，不能用作去重）。
        const collectedUtteranceIds = new Set(review.viewpoints.map((viewpoint) => viewpoint.utteranceId))
        const utterances = await readTranscript(stateRoot, fresh.id)
        const queue: { id: string; nodeKey: string; content: string; ts: number }[] = []
        for (const utterance of utterances) {
          if (utterance.nodeKey === CAPTAIN_KEY) continue
          if (utterance.kind !== 'speech' && utterance.kind !== 'proxy-thinking') continue
          if (utterance.ts < review.startedAt) continue
          if (collectedUtteranceIds.has(utterance.id)) continue
          const content = utterance.content.replace(/\s+/g, ' ').trim()
          if (content === '') continue // 空发言跳过
          queue.push({ id: utterance.id, nodeKey: utterance.nodeKey, content, ts: utterance.ts })
        }
        return queue
      })

      // ── 第二段（不持锁）──
      // 观点拆分（三道防线）：LLM 优先，任何失败 → 本地启发式兜底（零 token）→
      // 仍失败则整条兜底（seq=0）。这段可能在锁外跑很久，所以结果先攒在内存。
      const llm = ctx.get('llm') as SplitLlmLike | undefined
      const splitConfig = config.reviewSplit
      const splitOutcomes: {
        id: string
        nodeKey: string
        content: string
        ts: number
        lines: Awaited<ReturnType<typeof splitUtterance>> | null
      }[] = []
      let splitAttempts = 0
      let splitFailures = 0
      for (const item of pending) {
        let lines: Awaited<ReturnType<typeof splitUtterance>> | null = null
        if (llm !== undefined && splitConfig !== undefined) {
          try {
            lines = await splitUtterance(llm, splitConfig, item.nodeKey, item.content)
            splitAttempts += 1
          } catch (error: unknown) {
            // 失败必须计数：早先两层 `catch {}` 全静默，输出里的「0 次尝试」
            // 既可能是"没配 LLM"也可能是"每次都失败"，主持人无从判断（H3）。
            lines = null
            splitFailures += 1
            ctx.logger.warn(`roundtable: splitting utterance ${item.id} via LLM failed: ${String(error)}`)
          }
        }
        if (lines === null) {
          // 无 LLM 或 LLM 拆分失败：按「观点 N（…）」段落结构本地切分。
          try {
            lines = splitByMarkers(item.content)
          } catch (error: unknown) {
            lines = null
            ctx.logger.warn(`roundtable: local marker split of utterance ${item.id} failed: ${String(error)}`)
          }
        }
        splitOutcomes.push({ ...item, lines })
      }

      // ── 第三段（持锁，短）──合并结果。
      return withCaptainLock(stateRoot, located.id, captain.id, 'collect review', async (fresh) => {
        const review = await readReview(stateRoot, fresh.id)
        if (review === undefined) throw new Error('no review in progress — call roundtable_start_review first')
        // 锁外这段时间里可能已经有别的 collect 跑过：按 utteranceId 再滤一次，
        // 保证幂等（同一发言不会因为两段之间的时间窗口被重复收进来）。
        const already = new Set(review.viewpoints.map((viewpoint) => viewpoint.utteranceId))
        let collected = 0
        for (const outcome of splitOutcomes) {
          if (already.has(outcome.id)) continue
          const { lines } = outcome
          if (lines !== null && lines.length > 0) {
            lines.forEach((line, index) => {
              review.viewpoints.push({
                id: `${outcome.id}#${index + 1}`,
                utteranceId: outcome.id,
                nodeKey: outcome.nodeKey,
                content: line.content,
                status: 'pending',
                quote: line.quote,
                dimension: line.dimension,
                evidence: line.evidence,
                ts: outcome.ts,
                seq: index + 1,
              })
              collected += 1
            })
          } else {
            review.viewpoints.push({
              id: `${outcome.id}#0`,
              utteranceId: outcome.id,
              nodeKey: outcome.nodeKey,
              content: outcome.content,
              status: 'pending',
              dimension: '其他',
              ts: outcome.ts,
              seq: 0,
            })
            collected += 1
          }
        }
        if (collected > 0) review.status = 'ready'
        await writeReview(stateRoot, fresh.id, review)
        return { collected, split_attempts: splitAttempts, split_failures: splitFailures, status: review.status }
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_finish_review',
    description: 'Finish the current 针锋相对 review pass: marks it done (closed loop 闭环 can then start the next pass with roundtable_start_review). Records remaining endorsed (已认定) defects as the known-flaws checklist. Call this after the user finished endorsing/rejecting viewpoints and you have revised the plan (or decided to stop). Requires the captain.',
    parameters: {
      revised_plan_summary: { type: 'string', description: 'Optional one-line summary of how the endorsed defects were addressed in the revised plan (写入历史，供下一轮核对).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', required: true },
          review_pass: { type: 'integer', required: true },
          endorsed_count: { type: 'integer', required: true },
          can_review_again: { type: 'boolean', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Review pass ${value.review_pass} finished (status ${value.status}, ${value.endorsed_count} endorsed defect(s)). ${value.can_review_again ? 'You may start the next re-review pass with roundtable_start_review.' : 'Re-review cap reached — export the record and present the consolidated result.'}`,
      }],
    },
    async execute(args, exec) {
      const captain = requireCaptain(exec)
      const stateRoot = stateRootOf(workspaceOf(captain), config.stateDir)
      const located = await locateCaptainMeeting(stateRoot, captain.id)
      return withCaptainLock(stateRoot, located.id, captain.id, 'finish the review', async (fresh) => {
        const review = await readReview(stateRoot, fresh.id)
        if (review === undefined) throw new Error('no review in progress — call roundtable_start_review first')
        if (review.status === 'done') {
          return { status: review.status, review_pass: review.reviewPass, endorsed_count: countEndorsed(review), can_review_again: review.reviewPass < review.maxReviewPass }
        }
        if (review.status === 'reviewing') {
          throw new Error('review is still collecting viewpoints — call roundtable_collect_review before finishing')
        }
        review.status = 'done'
        review.finishedAt = Date.now()
        const summary = String(args.revised_plan_summary ?? '').trim()
        if (summary !== '') {
          // 本轮修订说明并入最后一条历史（无历史则新建），供下一轮"旧缺陷是否修复"核对。
          const last = review.history.length > 0 ? review.history[review.history.length - 1] : undefined
          if (last !== undefined && last.pass === review.reviewPass) {
            last.revisedPlanSummary = summary
          } else {
            review.history.push({
              pass: review.reviewPass,
              question: review.question,
              plan: review.plan,
              viewpoints: review.viewpoints,
              finishedAt: Date.now(),
              revisedPlanSummary: summary,
            })
          }
        }
        await writeReview(stateRoot, fresh.id, review)
        return {
          status: review.status,
          review_pass: review.reviewPass,
          endorsed_count: countEndorsed(review),
          can_review_again: review.reviewPass < review.maxReviewPass,
        }
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_export_review',
    description: 'Export the full 针锋相对 review record (all passes, viewpoints, endorsements, reject reasons, revision summaries) as a Markdown deliverable with a prefilled issue header (plugin version, mode, expert providers/models) — ready to paste into a GitHub issue or keep as a review record. Requires the captain.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          markdown: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.markdown }],
    },
    async execute(_args, exec) {
      const captain = requireCaptain(exec)
      const stateRoot = stateRootOf(workspaceOf(captain), config.stateDir)
      const located = await locateCaptainMeeting(stateRoot, captain.id)
      return withCaptainLock(stateRoot, located.id, captain.id, 'export the review', async (fresh) => {
        const review = await readReview(stateRoot, fresh.id)
        if (review === undefined) throw new Error('no review record yet — call roundtable_start_review first')
        return { markdown: renderReviewMarkdown(review, fresh) }
      }, { allowMuted: true })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_export_meeting',
    description: 'Export the meeting as a Markdown deliverable. format="brief" (preferred first result for the user) is a one-page decision brief: goal, adopted decisions with reasons/deciders, open/rejected/parked claims, dissent, next actions and reading caveats. format="full" is the complete archive with every transcript line. Writes export-brief.md or export.md under the meeting directory unless save=false. Works in progress/muted. Requires the captain.',
    parameters: {
      save: { type: 'boolean', description: 'Write the brief to <meetingDir>/export-brief.md or the full archive to <meetingDir>/export.md (default true). Pass false to only return the text.' },
      format: { type: 'string', enum: ['brief', 'full'], description: 'brief = 一页式决策收口报告（默认）；full = 完整会议档案。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          markdown: { type: 'string', required: true },
          saved_to: { type: 'string', required: true },
          bytes: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.saved_to === ''
          ? value.markdown
          : `${value.markdown}\n\n---\n（已同时写入 ${value.saved_to}，${value.bytes} 字节）`,
      }],
    },
    async execute(args, exec) {
      const captain = requireCaptain(exec)
      const stateRoot = stateRootOf(workspaceOf(captain), config.stateDir)
      const located = await locateCaptainMeeting(stateRoot, captain.id)
      return withCaptainLock(stateRoot, located.id, captain.id, 'export the meeting', async (fresh) => {
        const utterances = await readTranscript(stateRoot, fresh.id)
        const { actions } = await readUserActionsReport(stateRoot, fresh.id)
        const review = await readReview(stateRoot, fresh.id)
        const claims = await readClaimList(stateRoot, fresh.id)
        const brief = args.format !== 'full'
        const markdown = brief
          ? renderDecisionBrief(buildDecisionBrief({ meeting: fresh, claims, utterances, review }))
          : renderMeetingMarkdown(fresh, utterances, actions, review, claims)
        const bytes = Buffer.byteLength(markdown, 'utf8')
        if (args.save === false) return { markdown, saved_to: '', bytes }
        const file = join(meetingDirOf(stateRoot, fresh.id), brief ? 'export-brief.md' : 'export.md')
        await writeTextAtomic(file, markdown)
        return { markdown, saved_to: file, bytes }
      }, { allowMuted: true })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_set_budget',
    description: 'Adjust the meeting budget. Top up max_rounds/max_tokens to unmute (闭麦后恢复) a muted meeting, or tighten them. Requires the captain.',
    parameters: {
      max_rounds: { type: 'integer', description: 'New round cap.' },
      max_tokens: { type: 'integer', description: 'New spoken-text estimate quota (not real model spend).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', required: true },
          max_rounds: { type: 'integer', required: true },
          max_tokens: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Budget updated: ${value.max_rounds} rounds / ${value.max_tokens} tokens (meeting status ${value.status}).`,
      }],
    },
    async execute(args, exec) {
      const captain = requireCaptain(exec)
      // 数值校验（L7）：这里此前只判 `typeof === 'number'`，于是 0、负数与
      // NaN 全部照收。`NaN` 一旦落盘，`budgetExceeded` 的两个比较恒为 false
      // —— **预算永不熔断**，而界面上显示的是 "NaN / 200000"，看不出问题。
      // 口径与 create / 设置页保持一致：轮数 ≥ 1，token ≥ 1000。
      const nextRounds = args.max_rounds === undefined ? undefined : Math.floor(Number(args.max_rounds))
      const nextTokens = args.max_tokens === undefined ? undefined : Math.floor(Number(args.max_tokens))
      if (nextRounds !== undefined && (!Number.isFinite(nextRounds) || nextRounds < 1)) {
        throw new Error(`max_rounds must be an integer >= 1, got ${String(args.max_rounds)}`)
      }
      if (nextTokens !== undefined && (!Number.isFinite(nextTokens) || nextTokens < 1000)) {
        throw new Error(`max_tokens must be an integer >= 1000, got ${String(args.max_tokens)}`)
      }
      const stateRoot = stateRootOf(workspaceOf(captain), config.stateDir)
      const located = await locateCaptainMeeting(stateRoot, captain.id)
      return withCaptainLock(stateRoot, located.id, captain.id, 'change the budget', async (fresh) => {
        if (nextRounds !== undefined) fresh.budget.maxRounds = nextRounds
        if (nextTokens !== undefined) fresh.budget.maxTokens = nextTokens
        // Escalation path: once the budget no longer exceeds its caps, the mute
        // is lifted. This tool is reachable while muted (see allowMuted below) —
        // it is the escape hatch, not another victim of the gate.
        if (fresh.status === 'muted' && budgetExceeded(fresh) === undefined) {
          fresh.status = 'active'
        }
        await writeMeeting(stateRoot, fresh)
        return { status: fresh.status, max_rounds: fresh.budget.maxRounds, max_tokens: fresh.budget.maxTokens }
      }, { allowMuted: true })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_close',
    description: 'End your meeting: interrupts all nodes (best effort) and marks the meeting ended. The record stays on disk for review.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          closed: { type: 'boolean', required: true },
          meeting_name: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `Meeting "${value.meeting_name}" closed.` }],
    },
    async execute(_args, exec) {
      const captain = requireCaptain(exec)
      const workspace = workspaceOf(captain)
      const stateRoot = stateRootOf(workspace, config.stateDir)
      const located = await locateCaptainMeeting(stateRoot, captain.id)
      const nodes = await withCaptainLock(stateRoot, located.id, captain.id, 'close it', async (fresh) => {
        const roster = fresh.nodes.map((node) => ({ ...node }))
        for (const node of fresh.nodes) {
          if (node.status !== 'removed') node.status = 'removed'
        }
        fresh.status = 'ended'
        await writeMeeting(stateRoot, fresh)
        config.toolPolicy?.remove(fresh.id, workspace)
        return roster
      }, { allowMuted: true })
      for (const node of nodes) {
        if (node.id !== '') interruptNode(ctx, captain, node.id)
      }
      return { closed: true, meeting_name: located.name }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'roundtable_proxy_think',
    description: 'Proxy Thinking (代理思考): prepare to hand a task to a black-box worker model (no visible reasoning). Returns the director-side template you must fill in: write [DeepSeek 代理思考] reasoning, translate the task into exact worker parameters, and state expectations/fallbacks. Then deliver the translated parameters to the worker model.',
    parameters: {
      worker_model: { type: 'string', required: true, description: 'The black-box worker model (e.g. seedance, an image model).' },
      task: { type: 'string', required: true, description: 'The goal to translate for the worker model.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          template: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.template }],
    },
    async execute(args, exec) {
      const caller = requireCaptain(exec)
      const workspace = workspaceOf(caller)
      const stateRoot = stateRootOf(workspace, config.stateDir)
      const located = await findMeetingByParticipant(stateRoot, caller.id)
      const workerModel = String(args.worker_model ?? '').trim()
      const task = String(args.task ?? '').trim()
      if (workerModel === '' || task === '') throw new Error('worker_model and task must not be empty')
      if (located !== undefined) {
        await withMeetingLock(meetingLockKey(stateRoot, located.id), async () => {
          const { meeting, identity } = await requireFreshParticipant(stateRoot, located.id, caller.id)
          const speaker = identity.kind === 'captain' ? CAPTAIN_KEY : identity.name
          await recordUtterance(stateRoot, meeting, {
            nodeKey: speaker,
            kind: 'proxy-thinking',
            content: `[代理思考 → ${workerModel}] ${task}`,
          })
        })
      }
      return { template: proxyThinkingPrompt(workerModel, task) }
    },
  }))
}

/** Render the status snapshot as compact text for the model. */
/** 知识库摘要缓存概览（C2）。
 *
 *  每条都用磁盘现状标注 valid：主持人据此决定"直接用摘要"还是"重读文件"，
 *  不必自己猜 mtime。条目上限 50、每条摘要上限 2000 字符（见 kb-digest.ts）。 */
async function kbDigestOverview(stateRoot: string, meetingId: string): Promise<{
  count: number
  valid_count: number
  entries: { path: string; size: number; mtime_ms: number; digest: string; valid: boolean; updated_at: string }[]
}> {
  const cache = await readKbDigest(stateRoot, meetingId)
  const evaluated = await evaluateKbDigests(cache.entries)
  return {
    count: evaluated.length,
    valid_count: evaluated.filter((entry) => entry.valid).length,
    entries: evaluated.map((entry) => ({
      path: entry.path,
      size: entry.size,
      mtime_ms: Math.round(entry.mtimeMs),
      digest: entry.digest,
      valid: entry.valid,
      updated_at: new Date(entry.ts).toISOString(),
    })),
  }
}

/** 状态行里最多列几条缓存、每条摘要最多显示多少字符（避免状态输出失控）。 */
const KB_DIGEST_RENDER_LIMIT = 10
const KB_DIGEST_RENDER_CHARS = 800
/** KB 摘要的默认呈现宽度（只印首行）：每次轮询都重印整份缓存是最容易被忽视
 *  的重复成本 —— 正文只在主持人真要照它干活时才用 kb_full=true 取。 */
const KB_DIGEST_PREVIEW_CHARS = 120
/** 无 since 时返回的尾部条数（与原行为一致）。 */
const STATUS_TAIL_DEFAULT = 10
/** 单次最多返回条数；超出部分留给下一次 since 调用，绝不跳过任何一条。 */
const STATUS_TAIL_MAX = 40
/** status 里每条发言的字符上限（已先用 extractCore 取出核心产出）。 */
const STATUS_LINE_CHARS = 240

/** 取摘要的第一行作为预览（跳过空行）。 */
function digestFirstLine(digest: string, limit: number): string {
  const line = digest.split('\n').map((part) => part.trim()).find((part) => part !== '') ?? ''
  return line.length > limit ? `${line.slice(0, limit)}…` : line
}

function renderStatus(value: Record<string, unknown>): string {
  const nodes = Array.isArray(value.nodes) ? value.nodes as Record<string, unknown>[] : []
  const edges = Array.isArray(value.edges) ? value.edges as Record<string, unknown>[] : []
  const budget = (value.budget ?? {}) as Record<string, unknown>
  const pending = Array.isArray(value.pending_decisions) ? value.pending_decisions as Record<string, unknown>[] : []
  const pendingActions = Array.isArray(value.pending_actions) ? value.pending_actions as Record<string, unknown>[] : []
  const recent = Array.isArray(value.recent_utterances) ? value.recent_utterances as Record<string, unknown>[] : []
  const kbDigest = (value.kb_digest ?? {}) as Record<string, unknown>
  const real = (value.tokens_real ?? {}) as Record<string, unknown>
  const realMeasured = Number(real.measured_sessions ?? 0)
  const realMissing = Number(real.unmeasured_sessions ?? 0)
  const realLine = realMeasured === 0
    ? 'Real token usage: not measurable right now (provider-reported usage requires a live child session)'
    : `Real token usage (provider-reported): ${String(real.measured_total ?? 0)} tokens across ${realMeasured} expert session(s)${realMissing > 0 ? `; ${realMissing} not measurable` : ''}`
  // 决策账本：未裁决的主张**逐条印出**，而不是只给计数。
  // 一个"7 条未裁决"的数字会被无视；把 7 条摆出来，主持人才有东西可处理。
  const ledger = (value.ledger ?? {}) as Record<string, unknown>
  const openClaims = Array.isArray(value.open_claims) ? value.open_claims as Record<string, unknown>[] : []
  const ledgerLine = `Decision ledger: ${String(ledger.summary ?? '—')}`
  const ledgerLines = openClaims.length === 0
    ? []
    : [
        ...openClaims.map((claim) => `  - [未裁决] ${String(claim.id)} ← ${String(claim.by)} R${String(claim.round)}（${CLAIM_KIND_LABEL[(String(claim.kind)) as keyof typeof CLAIM_KIND_LABEL] ?? String(claim.kind)}）：${String(claim.text)}`),
        '  → 每条都要有去向：用 roundtable_request_decision（带 claim_ids）交给用户拍板，或 roundtable_adjudicate 写明理由自行裁决。',
      ]
  const kbEntries = Array.isArray(kbDigest.entries) ? kbDigest.entries as Record<string, unknown>[] : []
  const kbListed = kbEntries.slice(0, KB_DIGEST_RENDER_LIMIT)
  const kbFull = value.kb_full === true
  const nextSince = Number(value.next_since ?? 0)
  const hasMore = value.has_more === true
  const lines: string[] = [
    `Meeting "${String(value.meeting_name)}" (id ${String(value.meeting_id)}, mode ${String(value.mode)}, status ${String(value.status)}, round ${String(value.round)})`,
    `Knowledge base path: ${String(value.kb_path ?? '') === '' ? '(none)' : String(value.kb_path)}`,
    `Quota: ${String(budget.used_rounds)}/${String(budget.max_rounds)} activity turns, ${String(budget.used_tokens)}/${String(budget.max_tokens)} spoken-text estimate (NOT the real LLM spend)`,
    realLine,
    ledgerLine,
    ...ledgerLines,
    `Nodes (${nodes.length}):`,
    ...nodes.map((node) => {
      const effort = String(node.reasoning_effort ?? '')
      const activity = String(node.activity ?? '')
      const base = `  - ${String(node.key)} [${String(node.role ?? '')}] ${String(node.status)}/${activity} · ${String(node.provider ?? '')}/${String(node.model ?? '')}${effort === '' ? '' : ` @${effort}`}`
      // 第 1 批：接入宿主子代理树与请求失败事件之后，节点的真实处境可以直接
      // 印在行下 —— 主持人不必再从"催办"里猜它是没唤醒、跑崩了还是已经没了。
      const orphan = activity === 'missing'
        ? '\n      ⚠ 宿主已不认识该专家的子代理（消息会投进虚空，建议重加）'
        : ''
      const error = String(node.last_error ?? '')
      // 上下文压力：≥80% 时明确警告"它快装不下了"，主持人据此缩减转发。
      // 这条警告刻意写成祈使句 —— 它要导致一个动作，不是一条读数。
      const pressure = (node.context_pressure ?? undefined) as Record<string, unknown> | undefined
      const ratio = pressure === undefined ? 0 : Number(pressure.ratio ?? 0)
      const pressureNote = ratio >= 0.8
        ? `\n      ⚠ 上下文已用 ${Math.round(ratio * 100)}%（${String(pressure?.projected_tokens ?? 0)}/${String(pressure?.window ?? 0)}）：下一轮缩减转发内容，别再把整段背景贴给它`
        : ratio > 0 ? ` · ctx ${Math.round(ratio * 100)}%` : ''
      return `${base}${pressureNote}${orphan}${error === '' ? '' : `\n      ⚠ ${error}`}`
    }),
    `Edges (${edges.length}):`,
    ...edges.map((edge) => `  - ${String(edge.from)} → ${String(edge.to)} (${String(edge.direction)})`),
    `Pending decisions: ${pending.length === 0 ? 'none' : pending.map((decision) => `"${String(decision.question)}"`).join('; ')}`,
    `Pending user actions (${pendingActions.length}): ${pendingActions.length === 0 ? 'none' : pendingActions.map((action) => (action.kind === 'claim-decision'
      ? `[专家请求拍板] ${String(action.node_key ?? '')} 要求裁决主张 ${String(action.text)}`
      : `"${String(action.text)}"`)).join('; ')}`,
    ...(pendingActions.some((action) => action.kind === 'claim-decision')
      ? ['  → 专家请你把上面这些主张交给用户：用 roundtable_request_decision，带 claim_ids=[...]，问题里写清选项。给完卡再 roundtable_actions_clear。']
      : []),
    `KB digest cache: ${String(kbDigest.count ?? 0)} entry(ies), ${String(kbDigest.valid_count ?? 0)} still valid (HIT = reuse the digest; STALE = the file changed, read it again):`,
    ...kbListed.map((entry) => {
      const digest = String(entry.digest ?? '')
      const shown = kbFull
        ? (digest.length > KB_DIGEST_RENDER_CHARS ? `${digest.slice(0, KB_DIGEST_RENDER_CHARS)}…` : digest)
        : digestFirstLine(digest, KB_DIGEST_PREVIEW_CHARS)
      return `  - [${entry.valid === true ? 'HIT' : 'STALE'}] ${String(entry.path)}: ${shown}`
    }),
    ...(kbEntries.length > kbListed.length ? [`  - …and ${kbEntries.length - kbListed.length} more cached entr(ies)`] : []),
    ...(!kbFull && kbListed.length > 0 ? ['  (pass kb_full=true only if you actually need these digests in full)'] : []),
    `Transcript${hasMore ? ' (more new lines remain — poll again with the cursor below)' : ''}:`,
    ...recent.map((utterance) => {
      const kind = String(utterance.kind ?? '')
      // 第 1 批：把「subagent/end 自动捕获的产出」与专家主动发言区分开。
      const tag = kind === '' || kind === 'speech' ? '' : ` {${kind}}`
      return `  [R${String(utterance.round)}] ${String(utterance.speaker)}${tag}${String(utterance.to ?? '') === '' ? '' : ` → ${String(utterance.to)}`}: ${String(utterance.content)}`
    }),
    `Cursor: pass since=${nextSince} on the next poll to receive only new lines.`,
  ]
  return lines.join('\n')
}

/** Count endorsed (已认定) viewpoints in the current pass. */
function countEndorsed(review: ReviewRecord): number {
  return review.viewpoints.filter((viewpoint) => viewpoint.status === 'endorsed').length
}

/** One-line viewpoint marker inside the exported markdown. */
function viewpointStatusLabel(status: string): string {
  if (status === 'endorsed') return '✅ 已认定'
  if (status === 'rejected') return '❌ 已驳回'
  return '⬜ 未表态'
}

/** Evidence line inside the exported markdown. */
function evidenceLine(evidence: { kind: string; text: string } | undefined): string {
  if (evidence === undefined) return ''
  const label = evidence.kind === 'repro' ? '证据（可复现步骤）' : '证据（论证链）'
  return `\n  - **${label}**：${evidence.text}`
}

/** Render the full review record as a Markdown deliverable (C5/E2).
 *  The header carries prefilled issue metadata: plugin version, meeting mode,
 *  expert providers/models and budget usage — ready to paste into a
 *  GitHub issue. */
function renderReviewMarkdown(review: ReviewRecord, meeting: Meeting): string {
  const out: string[] = []
  out.push('# 针锋相对评审记录', '')
  out.push('---')
  out.push('<!-- 以下为预填的 issue 元数据，可整段作为 GitHub issue 模板 -->')
  out.push(`- **插件**：${PLUGIN_ID}（${HARNESS_RANGE}）`)
  out.push(`- **协作模式**：${meeting.mode}`)
  const expertRoutes = meeting.nodes
    .filter((node) => node.status !== 'removed')
    .map((node) => `${node.key}（${node.provider ?? '-'}/${node.model ?? '-'}）`)
  out.push(`- **专家**：${expertRoutes.length === 0 ? '-' : expertRoutes.join('、')}`)
  out.push(`- **额度用量**：${meeting.budget.usedRounds}/${meeting.budget.maxRounds} 条活动 · ${meeting.budget.usedTokens}/${meeting.budget.maxTokens} 发言文本估算（不是真实花费）`)
  out.push(`- **真实用量**：${realUsageLine(meeting)}`)
  out.push('---', '')
  out.push(renderReviewBody(review))
  return out.join('\n')
}

/**
 * 导出物里的「真实用量」一行。
 *
 * ## 为什么是三态而不是一个数字
 *
 * 这个数字来自 provider 上报的会话用量，但**只覆盖"还活着、并且被测到"的专家
 * 子会话**：主持人自己的会话不算，已经结束的专家会话也测不到。早先这里写的是
 * `${usedTokensReal ?? 0}` —— 那等于把"没测到"渲染成"0 token"，并且与同一份
 * 导出里"发言文本粗估"的数字并排出现，读者会错误地把它当作账单口径，进而质疑
 * "为什么预算没熔断"（两个数差一个数量级时最明显）。
 *
 * 所以：
 *   - 一个都没测到 → 直说不可测，不给 0；
 *   - 部分测到     → 给出数字并写明"只是其中一部分"；
 *   - 全部测到     → 给数字 + 说明它仍不含主持人。
 */
function realUsageLine(meeting: Meeting): string {
  const real = meeting.budget.usedTokensReal
  // 只统计"在用且可测"的专家会话；`usedTokensReal` 是它们的合计。
  const liveExperts = meeting.nodes.filter((node) => node.status !== 'removed' && node.id !== '')
  const measured = liveExperts.length
  if (real === undefined || real <= 0) {
    return `不可测（此刻没有可读取的 provider 用量；上面的 token 数是发言文本粗估，不是账单）`
  }
  if (measured === 0) {
    return `${real} token（provider 上报；当前没有在用专家会话，不含主持人自身消耗）`
  }
  // 覆盖率（L5）：只说"N 位在用专家"会让读者误以为这是全场总数。明确写出
  // 分母（全场专家数）与"冷会话测不到"这件事。
  const total = meeting.nodes.filter((node) => node.status !== 'removed').length
  return `${real} token（provider 上报；覆盖 ${measured}/${total} 位专家的 live 会话，`
    + `已结束的专家会话无法回读，**不含主持人自身消耗**；上面的 token 数是发言文本粗估）`
}

/** 评审主体（不含 issue 头部）：整场会议导出复用它，避免头部重复。 */
function renderReviewBody(review: ReviewRecord): string {
  const out: string[] = []
  out.push(`## 评审轮次 ${review.reviewPass}/${review.maxReviewPass} · ${review.status === 'done' ? '已完成' : review.status === 'ready' ? '待表态' : '收集中'}`)
  out.push('', '## 原始问题', '', review.question, '', '## 本轮方案（待攻击对象）', '', review.plan, '')
  const endorsed = review.viewpoints.filter((viewpoint) => viewpoint.status === 'endorsed')
  const rejected = review.viewpoints.filter((viewpoint) => viewpoint.status === 'rejected')
  const pending = review.viewpoints.filter((viewpoint) => viewpoint.status === 'pending')
  out.push(`## 本轮观点（${review.viewpoints.length} 条：已认定 ${endorsed.length} / 已驳回 ${rejected.length} / 未表态 ${pending.length}）`, '')
  if (review.viewpoints.length === 0) {
    out.push('（暂无观点）')
  }
  for (const viewpoint of review.viewpoints) {
    out.push(
      `- **[${viewpointStatusLabel(viewpoint.status)}]** 观点 ${viewpoint.seq}（${viewpoint.dimension}，来自 ${viewpoint.nodeKey}）`,
      '',
      `  ${viewpoint.content}`,
      evidenceLine(viewpoint.evidence),
    )
    if (viewpoint.quote !== undefined) out.push(`\n  > 原文引用：${viewpoint.quote}`)
    if (viewpoint.status === 'rejected' && viewpoint.rejectReason !== undefined) {
      out.push(`\n  - **驳回理由**：${viewpoint.rejectReason}`)
    }
    out.push('')
  }
  if (review.history !== undefined && review.history.length > 0) {
    out.push('---', '', '## 历史轮次（闭环复审对照）', '')
    for (const pass of review.history) {
      out.push(`### 第 ${pass.pass} 轮`, '', `- 问题：${pass.question}`, `- 方案：${pass.plan}`)
      if (pass.revisedPlanSummary !== undefined) out.push(`- 修订说明：${pass.revisedPlanSummary}`)
      const endorsedInPass = pass.viewpoints.filter((viewpoint) => viewpoint.status === 'endorsed')
      if (endorsedInPass.length > 0) {
        out.push('- 该轮已认定缺陷：')
        for (const viewpoint of endorsedInPass) out.push(`  - ${viewpoint.content}`)
      }
      out.push('')
    }
  }
  return out.join('\n')
}

/** 单条发言在导出里的字符上限（超出截断并标注，避免导出物失控）。 */
const EXPORT_UTTERANCE_CHARS = 4000

/** 本地时区的可读时间戳（导出物是给人看的，不用 UTC）。 */
function formatStamp(ts: number): string {
  const date = new Date(ts)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/**
 * 把一场会议整体渲染成 Markdown 交付物（B6）。
 *
 * 只读既有磁盘状态（`meeting.json` / `transcript.jsonl` / `review.json` /
 * `user-actions.jsonl`），**不新增任何状态**；会议进行中也能导出，此时头部
 * 会标注"进行中快照"，避免把半场会议误当成结论。
 */
export function renderMeetingMarkdown(
  meeting: Meeting,
  utterances: readonly MeetingUtterance[],
  userActions: readonly UserAction[],
  review: ReviewRecord | undefined,
  claims?: readonly MeetingClaim[],
): string {
  const out: string[] = []
  // 「进行中快照」只对 active / muted 成立：`archived` 是保留态，不是"还在跑"，
  // 早先 `status !== 'ended'` 会把它也标成进行中，导出物头部因此说错状态（L4）。
  const running = meeting.status === 'active' || meeting.status === 'muted'
  out.push(`# 圆桌会议记录 · ${meeting.name}`, '')
  out.push('---')
  out.push('<!-- 以下为预填的会议元数据，可整段作为 issue / 归档记录的头部 -->')
  out.push(`- **插件**：${PLUGIN_ID}（${HARNESS_RANGE}）`)
  out.push(`- **会议 id**：${meeting.id}`)
  out.push(`- **协作模式**：${meeting.mode}`)
  out.push(`- **状态**：${meeting.status}${running ? '（进行中快照）' : ''}`)
  out.push(`- **创建时间**：${formatStamp(meeting.createdAt)}`)
  out.push(`- **${running ? '最后更新' : '结束时间'}**：${formatStamp(meeting.updatedAt)}`)
  out.push(`- **额度用量**：${meeting.budget.usedRounds}/${meeting.budget.maxRounds} 条活动 · ${meeting.budget.usedTokens}/${meeting.budget.maxTokens} 发言文本估算（不是真实花费）`)
  out.push(`- **真实用量**：${realUsageLine(meeting)}`)
  if ((meeting.kbPath ?? '') !== '') out.push(`- **知识库**：${meeting.kbPath}`)
  if ((meeting.skills ?? []).length > 0) {
    out.push(`- **skill**：${(meeting.skills ?? []).map((skill) => `\`${skill}\``).join('、')}（传递方式 ${meeting.skillDelivery ?? 'relay'}）`)
  }
  out.push('---', '')

  out.push('## 议题 / 目标', '', meeting.goal.trim() === '' ? '（未提供）' : meeting.goal.trim(), '')

  out.push(`## 专家名单（${meeting.nodes.length}）`, '')
  if (meeting.nodes.length === 0) out.push('（无）')
  for (const node of meeting.nodes) {
    const route = `${node.provider ?? '（继承主持人）'}/${node.model ?? '（继承主持人）'}`
    const effort = (node.reasoningEffort ?? '') === '' ? '' : ` @${node.reasoningEffort}`
    const role = (node.role ?? '') === '' ? '（未填角色）' : node.role
    out.push(`- \`${node.key}\` — ${role} — ${route}${effort} — 状态 ${node.status}`)
  }
  out.push('')

  out.push(`## 决策记录（${meeting.decisions.length}）`, '')
  if (meeting.decisions.length === 0) out.push('（无）')
  for (const decision of meeting.decisions) {
    out.push(`- **[${decision.status === 'resolved' ? '已决' : '待决'}]** ${decision.question}`)
    out.push(`  - 选项：${decision.options.length === 0 ? '（无）' : decision.options.join(' / ')}`)
    if (decision.chosen !== undefined) out.push(`  - 用户选择：${decision.chosen}`)
    if (decision.customAnswer !== undefined) out.push(`  - 自定义答案：${decision.customAnswer}`)
    // 这张卡裁决了哪些主张：账本与决策记录互相可查，否则两处各说各话。
    if ((decision.claimIds ?? []).length > 0) out.push(`  - 关联主张：${(decision.claimIds ?? []).join('、')}`)
    out.push(`  - 时间：${formatStamp(decision.ts)}`)
  }
  out.push('')

  // 决策账本：本次审查/讨论里"谁提了什么、最后怎么定的"。
  // 放在「决策记录」之后、「发言记录」之前 —— 先看结论，再看逐轮过程。
  //
  // 为什么这一段是导出物的重点而不是附录：逐轮发言是过程，账本才是资产。
  // 一份只能从头读的会议记录，三天后就没人读了；一张"12 条主张、5 条定了、
  // 7 条没人管"的表，是可以直接拿去催办的东西。
  if (claims !== undefined) {
    out.push(renderClaimLedger(claims), '')
  }

  // 发言按轮次分组；同一轮内保持写入顺序（读取顺序即发言顺序）。
  out.push(`## 发言记录（${utterances.length} 条）`, '')
  if (utterances.length === 0) {
    out.push('（无）', '')
  } else {
    const rounds = [...new Set(utterances.map((utterance) => utterance.round))].sort((a, b) => a - b)
    for (const round of rounds) {
      out.push(`### 第 ${round} 轮`, '')
      for (const utterance of utterances.filter((candidate) => candidate.round === round)) {
        const audience = (utterance.to ?? '') === '' ? '汇聚网关' : utterance.to
        const kind = utterance.kind === 'speech' ? '' : ` · ${utterance.kind}`
        out.push(`**${utterance.nodeKey} → ${audience}** · ${formatStamp(utterance.ts)}${kind}`)
        const shown = utterance.content.length > EXPORT_UTTERANCE_CHARS
          ? `${utterance.content.slice(0, EXPORT_UTTERANCE_CHARS)}\n\n…（已截断，原长 ${utterance.content.length} 字符）`
          : utterance.content
        out.push('', shown, '')
      }
    }
  }

  if (review !== undefined) {
    out.push('---', '', '# 针锋相对评审记录', '', renderReviewBody(review), '')
  }

  out.push('---', '', `## 用户调整记录（${userActions.length}）`, '')
  out.push('> 只包含尚未被主持人清空的记录；已执行并清空的调整不会出现在导出里。', '')
  if (userActions.length === 0) out.push('（无）')
  for (const action of userActions) {
    const key = (action.nodeKey ?? '') === '' ? '' : ` · ${action.nodeKey}`
    out.push(`- ${formatStamp(action.ts)} · ${action.kind}${key}：${action.text}`)
  }
  out.push('')
  return out.join('\n')
}
