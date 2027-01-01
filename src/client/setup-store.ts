/**
 * 设置卡共享状态（rc.21 M1）。
 *
 * 全局浮层与侧边栏面板必须看到同一份待确认草案、同一份“已最小化”集合。这里用
 * 一个模块级 external store + `useSyncExternalStore` 共享轮询和 ping：
 *   - 每秒拉 `roundtable/plan.pending`（有 pending 就自动弹浮层）；
 *   - 每 5 秒发 `roundtable/plan.ping` 心跳（没有心跳时服务端回退 Markdown 卡）；
 *   - 用户关闭/最小化只是把 planId 记进 dismissed，pending 仍在侧边栏可重开；
 *   - 订阅者为 0 时停止定时器，插件不被页面加载但从未渲染时不需要空转。
 *
 * @module @y9931666/dsh-plugin-roundtable/client/setup-store
 */

import { useSyncExternalStore } from 'react'
import type {
  RpcCaller,
  WireAdvancedSettings,
  WireConfirmedPlan,
  WireMeetingDefaults,
  WireMeetingDraft,
  WirePendingPlan,
} from './wire.ts'

export interface SetupStoreState {
  pending: WirePendingPlan[]
  recent: WireConfirmedPlan | null
  dismissed: ReadonlySet<string>
  /** 用户在当前 pending 卡片上尚未提交的编辑，按 planId 共享给浮层与侧栏。 */
  drafts: Readonly<Record<string, WireMeetingDraft>>
  loaded: boolean
  error: string
}

const POLL_MS = 1000
const PING_MS = 5000

let callerRef: RpcCaller | null = null
let current: SetupStoreState = {
  pending: [],
  recent: null,
  dismissed: new Set<string>(),
  drafts: {},
  loaded: false,
  error: '',
}
const listeners = new Set<() => void>()
let subscriberCount = 0
let pollTimer: ReturnType<typeof setInterval> | undefined
let pingTimer: ReturnType<typeof setInterval> | undefined
let refreshing = false

function emit(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // 一个组件抛错不应影响其它订阅者。
    }
  }
}

function setState(next: SetupStoreState): void {
  current = next
  emit()
}

/** 客户端 apply 时注入 RPC caller；组件真正渲染后才开始轮询。 */
export function configureSetupStore(caller: RpcCaller): void {
  callerRef = caller
}

async function ping(): Promise<void> {
  const caller = callerRef
  if (caller === null) return
  try {
    await caller('roundtable/plan.ping', {})
  } catch {
    // 心跳失败只意味着下一步可能回退到 Markdown 卡，不影响当前界面。
  }
}

async function refresh(): Promise<void> {
  if (refreshing) return
  const caller = callerRef
  if (caller === null) return
  refreshing = true
  try {
    const result = await caller<{ pending?: WirePendingPlan[]; recent?: WireConfirmedPlan | null }>(
      'roundtable/plan.pending',
      {},
    )
    if (!result.ok) {
      setState({ ...current, loaded: true, error: result.error?.message ?? 'failed to load pending plans' })
      return
    }
    const pending = Array.isArray(result.value?.pending) ? result.value.pending : []
    const recent = result.value?.recent ?? null
    const liveIds = new Set(pending.map((plan) => plan.planId))
    const dismissed = new Set([...current.dismissed].filter((id) => liveIds.has(id)))
    const drafts: Record<string, WireMeetingDraft> = {}
    for (const [planId, draft] of Object.entries(current.drafts)) {
      if (liveIds.has(planId)) drafts[planId] = draft
    }
    setState({ ...current, pending, recent, dismissed, drafts, loaded: true, error: '' })
  } catch (error: unknown) {
    setState({ ...current, loaded: true, error: error instanceof Error ? error.message : String(error) })
  } finally {
    refreshing = false
  }
}

function start(): void {
  if (pollTimer !== undefined || pingTimer !== undefined) return
  void ping()
  void refresh()
  pollTimer = setInterval(() => { void refresh() }, POLL_MS)
  pingTimer = setInterval(() => { void ping() }, PING_MS)
}

function stop(): void {
  if (pollTimer !== undefined) clearInterval(pollTimer)
  if (pingTimer !== undefined) clearInterval(pingTimer)
  pollTimer = undefined
  pingTimer = undefined
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (subscriberCount === 0) start()
  subscriberCount += 1
  return () => {
    listeners.delete(listener)
    subscriberCount = Math.max(0, subscriberCount - 1)
    if (subscriberCount === 0) stop()
  }
}

function snapshot(): SetupStoreState {
  return current
}

/** 订阅共享设置卡状态（浮层与侧栏面板共用）。 */
export function useSetupStore(): SetupStoreState {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

/** 最小化/关闭浮层：不代表取消，pending 仍在，侧边栏可重开。 */
export function dismissPlan(planId: string): void {
  if (current.dismissed.has(planId)) return
  const dismissed = new Set(current.dismissed)
  dismissed.add(planId)
  setState({ ...current, dismissed })
}

/** 某个待确认草案是否已被用户最小化（浮层不再自动弹它）。 */
export function isPlanDismissed(planId: string): boolean {
  return current.dismissed.has(planId)
}

/**
 * 更新某条 pending 草案的未提交编辑（共享给浮层与侧栏，最小化/重开不丢）。
 * 已确认的 readOnly 快照不走这里。
 */
export function updatePlanDraft(
  planId: string,
  updater: (previous: WireMeetingDraft) => WireMeetingDraft,
): void {
  const plan = current.pending.find((candidate) => candidate.planId === planId)
  if (plan === undefined) return
  const previous = current.drafts[planId] ?? plan.draft
  setState({ ...current, drafts: { ...current.drafts, [planId]: updater(previous) } })
}

/** 提交卡片结果；成功后立即刷新，让浮层/侧栏同步消失或切换。 */
export async function answerPlan(
  caller: RpcCaller,
  plan: WirePendingPlan,
  action: 'approve' | 'revise' | 'cancel',
  draft?: WireMeetingDraft,
  note?: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  let result
  try {
    result = await caller<{ accepted?: boolean }>('roundtable/plan.answer', {
      planId: plan.planId,
      sessionId: plan.captainSessionId,
      workspace: plan.workspace,
      action,
      ...(draft === undefined ? {} : { draft }),
      ...(note === undefined ? {} : { note }),
    })
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  if (!result.ok) return { ok: false, error: result.error?.message ?? '设置卡提交失败' }
  if (callerRef === null) callerRef = caller
  await refresh()
  return { ok: true }
}

/** 单场高级设置 → 写回 `meetingDefaults` 的全局默认形状（不含逐专家覆盖）。 */
export function advancedToMeetingDefaults(advanced: WireAdvancedSettings | undefined): WireMeetingDefaults {
  const value = advanced ?? {}
  return {
    tools: {
      enabled: value.tools?.enabled === true,
      selectedIds: Array.isArray(value.tools?.selectedIds) ? [...value.tools.selectedIds] : [],
    },
    directionGate: value.directionGate !== false,
    kbGuard: {
      enabled: value.kbGuard?.enabled === true,
      smallFileBytes: value.kbGuard?.smallFileBytes ?? 1_048_576,
      defaultLimit: value.kbGuard?.defaultLimit ?? 5,
      trustedFolders: [...(value.kbGuard?.trustedFolders ?? [])],
    },
    prompts: {
      enabled: value.prompts?.enabled === true,
      ...(value.prompts?.answerFormat === undefined ? {} : { answerFormat: value.prompts.answerFormat }),
      ...(value.prompts?.customAnswerFormat === undefined
        ? {}
        : { customAnswerFormat: value.prompts.customAnswerFormat }),
      ...(Array.isArray(value.prompts?.fragmentIds) ? { fragmentIds: [...value.prompts.fragmentIds] } : {}),
      ...(Array.isArray(value.prompts?.charterFragmentIds)
        ? { charterFragmentIds: [...value.prompts.charterFragmentIds] }
        : {}),
    },
    routing: { enabled: value.routing?.enabled === true },
    redteamStyle: value.redteamStyle === 'emotional' ? 'emotional' : 'objective',
    kbReminder: value.kbReminder !== false,
    feedbackEnabled: value.feedbackEnabled !== false,
  }
}

/**
 * “保存为默认”：只写会议无关的默认项（模式/预算/传递方式/高级开关），
 * 不写会议名称、目标、知识库路径、skills、专家阵容（v2 §2.1.2）。
 */
export async function savePlanDefaults(
  caller: RpcCaller,
  draft: WireMeetingDraft,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const meetingDefaults = advancedToMeetingDefaults(draft.advanced)
  const toolDefaults = Array.isArray(draft.advanced?.tools?.selectedIds)
    ? [...draft.advanced.tools.selectedIds]
    : []
  try {
    const result = await caller('roundtable/prefs.set', {
      defaultMode: draft.mode,
      maxRounds: draft.maxRounds,
      maxTokens: draft.maxTokens,
      skillDelivery: draft.skillDelivery,
      meetingDefaults,
      toolDefaults,
      feedbackEnabled: meetingDefaults.feedbackEnabled,
    })
    if (!result.ok) return { ok: false, error: result.error?.message ?? '保存默认设置失败' }
    return { ok: true }
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
