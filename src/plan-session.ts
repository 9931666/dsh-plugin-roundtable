/**
 * 待确认会议草案服务（rc.21 M1，v2 §1.1 / §2.1）。
 *
 * `roundtable_plan_meeting` 在浏览器侧有 Web 设置卡客户端时创建一条 pending
 * 草案并阻塞等待；浏览器通过 RPC 拉取草案、提交确认/修改/取消，服务端据此
 * 唤醒工具调用。没有心跳时工具回退到宿主的 Markdown `userQuestions` 卡片。
 *
 * 生命周期与校验：
 *   - 每条 pending 绑定 captain session + workspace；回答时必须三者一致。
 *   - 确认后得到一条一次性 `plan_id`；`roundtable_create(plan_id)` 再按调用者
 *     session + workspace 取用，并消费它，避免 AI 忘掉卡片里的修改。
 *   - 工具被中止、用户取消、超时都会清理 pending 并让等待中的 Promise 结束。
 *
 * @module dsh-plugin-roundtable/plan-session
 */

import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import type { InheritedRoute, MeetingDraft, SkillListEntry } from './plan.ts'
import { meetingDefaultsFromAdvanced, sanitizeAdvancedSettings } from './preferences.ts'

/** 浏览器设置卡的心跳有效期：超过即认为没有 Web 客户端，回退到 Markdown 卡。 */
export const WEB_CLIENT_TTL_MS = 30_000
/** 一条 pending 草案的默认有效期。 */
export const PENDING_TTL_MS = 30 * 60_000
/** 一条已确认 `plan_id` 的默认有效期（等待 roundtable_create 取用）。 */
export const CONFIRMED_TTL_MS = 30 * 60_000

/** 浏览器看到的待确认草案（不包含等待器/定时器等内部字段）。 */
export interface PlanPendingView {
  planId: string
  captainSessionId: string
  workspace: string
  draft: MeetingDraft
  revised: boolean
  changes: string[]
  availableSkills: SkillListEntry[]
  inheritedRoute?: InheritedRoute
  kbHasIndex?: boolean
  createdAt: number
  expiresAt: number
}

/** 最近一次已确认草案（侧边栏在无 pending 时展示只读快照）。 */
export interface PlanConfirmedView {
  planId: string
  captainSessionId: string
  workspace: string
  draft: MeetingDraft
  confirmedAt: number
  expiresAt: number
}

/** 工具侧等待到的决定。 */
export type PlanDecision =
  | { kind: 'approved'; draft: MeetingDraft; planId: string }
  | { kind: 'revise'; note: string; draft: MeetingDraft }
  | { kind: 'cancelled'; note: string }
  | { kind: 'unavailable'; note: string }

/** 创建一条 pending 草所需的输入。 */
export interface PlanPendingInput {
  captainSessionId: string
  workspace: string
  draft: MeetingDraft
  revised: boolean
  changes: string[]
  availableSkills: readonly SkillListEntry[]
  inheritedRoute?: InheritedRoute
  kbHasIndex?: boolean
}

/** `plan.answer` 的动作。 */
export type PlanAnswerAction = 'approve' | 'revise' | 'cancel'

/** `plan.answer` 的输入。 */
export interface PlanAnswerInput {
  planId: string
  sessionId: string
  workspace: string
  action: PlanAnswerAction
  /** 用户在卡片左栏修改后的最终草案（approve/revise 时可选）。 */
  draft?: unknown
  /** revise 时的修改说明。 */
  note?: string
}

interface PendingEntry extends PlanPendingView {
  settle(decision: PlanDecision): void
  timer?: ReturnType<typeof setTimeout>
}

interface ConfirmedEntry extends PlanConfirmedView {
  consumed: boolean
  timer?: ReturnType<typeof setTimeout>
}

export interface PlanSessionOptions {
  now?: () => number
  pendingTtlMs?: number
  confirmedTtlMs?: number
  webTtlMs?: number
}

function rawObject(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function normalizeSkillNames(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (out.length >= 50) break
    if (typeof item !== 'string') continue
    const name = item.trim()
    if (name === '' || out.includes(name)) continue
    out.push(name.slice(0, 128))
  }
  return out
}

/**
 * 把用户在卡片左栏改过的值合并进服务端草案。
 *
 * 右栏（目标）与中栏（专家阵容）是只读的：即使请求里带了不同的值，也一律以
 * 服务端 pending 草案为准，避免卡片越权改动。左栏基础参数与高级设置则采用
 * 用户提交的值（净化后）。
 */
export function finalizeMeetingDraft(
  base: MeetingDraft,
  requested: unknown,
  options: { requireName?: boolean } = {},
): { ok: true; draft: MeetingDraft } | { ok: false; error: string } {
  const raw = rawObject(requested)
  const requireName = options.requireName !== false
  const rawName = typeof raw.name === 'string' ? raw.name.trim() : base.name
  if (requireName && rawName === '') return { ok: false, error: 'meeting name must not be empty' }
  const name = rawName === '' ? base.name : rawName
  const mode: MeetingDraft['mode'] = raw.mode === 'orchestrated' || raw.mode === 'egalitarian' || raw.mode === 'redteam'
    ? raw.mode
    : base.mode
  const maxRounds = typeof raw.maxRounds === 'number' && Number.isFinite(raw.maxRounds) && raw.maxRounds >= 1
    ? Math.floor(raw.maxRounds)
    : base.maxRounds
  const maxTokens = typeof raw.maxTokens === 'number' && Number.isFinite(raw.maxTokens) && raw.maxTokens >= 1000
    ? Math.floor(raw.maxTokens)
    : base.maxTokens
  const kbPath = typeof raw.kbPath === 'string' ? raw.kbPath.trim() : base.kbPath
  const skills = Array.isArray(raw.skills) ? normalizeSkillNames(raw.skills) : base.skills
  const skillDelivery: MeetingDraft['skillDelivery'] = raw.skillDelivery === 'relay' || raw.skillDelivery === 'direct'
    ? raw.skillDelivery
    : base.skillDelivery
  const advanced = raw.advanced === undefined
    ? base.advanced
    : sanitizeAdvancedSettings(raw.advanced, meetingDefaultsFromAdvanced(base.advanced))
  return {
    ok: true,
    draft: {
      ...base,
      name,
      mode,
      maxRounds,
      maxTokens,
      kbPath,
      skills,
      skillDelivery,
      ...(advanced === undefined ? {} : { advanced }),
    },
  }
}

/** 知识库根目录是否已有可识别索引（M1 只做非阻断提醒；完整索引模块在 M6）。 */
export async function kbHasIndex(kbPath: string, workspace: string): Promise<boolean> {
  const trimmed = kbPath.trim()
  if (trimmed === '') return false
  const dir = isAbsolute(trimmed) ? trimmed : resolve(workspace, trimmed)
  for (const name of ['AI-INDEX.md', 'INDEX.md', 'index.json']) {
    try {
      const info = await stat(join(dir, name))
      if (info.isFile()) return true
    } catch {
      // 索引文件缺失是常态：继续看下一个候选名。
    }
  }
  return false
}

/**
 * 待确认草案的进程内存储。
 *
 * 不落盘：草案只在一次 `roundtable_plan_meeting` 工具调用存活期间有意义，
 * 宿主重启/插件卸载时工具调用本身也已中断。工具节点重启后重新调用即可。
 */
export class PlanSessionService {
  private readonly pending = new Map<string, PendingEntry>()
  private readonly confirmed = new Map<string, ConfirmedEntry>()
  private readonly now: () => number
  private readonly pendingTtlMs: number
  private readonly confirmedTtlMs: number
  private readonly webTtlMs: number
  private lastPingAt = 0

  constructor(options: PlanSessionOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.pendingTtlMs = options.pendingTtlMs ?? PENDING_TTL_MS
    this.confirmedTtlMs = options.confirmedTtlMs ?? CONFIRMED_TTL_MS
    this.webTtlMs = options.webTtlMs ?? WEB_CLIENT_TTL_MS
  }

  /** 浏览器设置卡心跳。 */
  ping(): void {
    this.lastPingAt = this.now()
  }

  /** 最近是否有 Web 设置卡客户端心跳。 */
  isWebClientAlive(): boolean {
    if (this.lastPingAt <= 0) return false
    return this.now() - this.lastPingAt <= this.webTtlMs
  }

  /** 读取待确认草案（可按会话/工作区过滤，供侧边栏与测试使用）。 */
  listPending(filter: { sessionId?: string; workspace?: string } = {}): PlanPendingView[] {
    this.pruneExpired()
    return [...this.pending.values()]
      .filter((entry) => filter.sessionId === undefined || entry.captainSessionId === filter.sessionId)
      .filter((entry) => filter.workspace === undefined || entry.workspace === filter.workspace)
      .map((entry) => ({
        planId: entry.planId,
        captainSessionId: entry.captainSessionId,
        workspace: entry.workspace,
        draft: entry.draft,
        revised: entry.revised,
        changes: entry.changes,
        availableSkills: entry.availableSkills,
        ...(entry.inheritedRoute === undefined ? {} : { inheritedRoute: entry.inheritedRoute }),
        ...(entry.kbHasIndex === undefined ? {} : { kbHasIndex: entry.kbHasIndex }),
        createdAt: entry.createdAt,
        expiresAt: entry.expiresAt,
      }))
  }

  /** 最近一次已确认草案（包括已被 create 消费的，供侧边栏只读展示）。 */
  getRecentConfirmed(filter: { sessionId?: string; workspace?: string } = {}): PlanConfirmedView | undefined {
    this.pruneExpired()
    let latest: ConfirmedEntry | undefined
    for (const entry of this.confirmed.values()) {
      if (filter.sessionId !== undefined && entry.captainSessionId !== filter.sessionId) continue
      if (filter.workspace !== undefined && entry.workspace !== filter.workspace) continue
      if (latest === undefined || entry.confirmedAt > latest.confirmedAt) latest = entry
    }
    return latest === undefined ? undefined : this.toConfirmedView(latest)
  }

  /**
   * 创建一条 pending 草案并等待确认。
   *
   * 中止信号触发、超时或 dispose 都会结束 Promise，工具层据此返回对应 decision。
   */
  create(input: PlanPendingInput, signal?: AbortSignal): Promise<PlanDecision> {
    this.pruneExpired()
    const planId = `plan-${randomUUID()}`
    const createdAt = this.now()
    const expiresAt = createdAt + this.pendingTtlMs
    const view: PlanPendingView = {
      planId,
      captainSessionId: input.captainSessionId,
      workspace: input.workspace,
      draft: input.draft,
      revised: input.revised,
      changes: input.changes,
      availableSkills: [...input.availableSkills],
      ...(input.inheritedRoute === undefined ? {} : { inheritedRoute: input.inheritedRoute }),
      ...(input.kbHasIndex === undefined ? {} : { kbHasIndex: input.kbHasIndex }),
      createdAt,
      expiresAt,
    }
    return new Promise<PlanDecision>((resolvePromise) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const onAbort = (): void => {
        entry.settle({ kind: 'cancelled', note: 'aborted' })
      }
      const settle = (decision: PlanDecision): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        this.pending.delete(planId)
        resolvePromise(decision)
      }
      const entry: PendingEntry = { ...view, settle }
      this.pending.set(planId, entry)
      timer = setTimeout(() => {
        entry.settle({ kind: 'unavailable', note: '设置卡已超时（未收到确认）' })
      }, this.pendingTtlMs)
      entry.timer = timer
      timer.unref?.()
      if (signal !== undefined) {
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
    })
  }

  /** 提交卡片结果：确认 / 仍需修改 / 取消。 */
  answer(input: PlanAnswerInput): { ok: true } | { ok: false; error: string } {
    this.pruneExpired()
    const entry = this.pending.get(input.planId)
    if (entry === undefined) return { ok: false, error: 'plan not found or already answered' }
    if (entry.captainSessionId !== input.sessionId || entry.workspace !== input.workspace) {
      return { ok: false, error: 'this plan does not belong to the caller session/workspace' }
    }
    if (input.action === 'cancel') {
      entry.settle({ kind: 'cancelled', note: '用户取消了本次会议设置' })
      return { ok: true }
    }
    if (input.action === 'revise') {
      const note = typeof input.note === 'string' ? input.note.trim() : ''
      if (note === '') return { ok: false, error: 'revise requires a non-empty note' }
      const merged = finalizeMeetingDraft(entry.draft, input.draft ?? entry.draft, { requireName: false })
      if (!merged.ok) return { ok: false, error: merged.error }
      entry.settle({ kind: 'revise', note, draft: merged.draft })
      return { ok: true }
    }
    if (input.action !== 'approve') return { ok: false, error: 'action must be approve | revise | cancel' }
    const merged = finalizeMeetingDraft(entry.draft, input.draft ?? entry.draft, { requireName: true })
    if (!merged.ok) return { ok: false, error: merged.error }
    const confirmedAt = this.now()
    const record: ConfirmedEntry = {
      planId: entry.planId,
      captainSessionId: entry.captainSessionId,
      workspace: entry.workspace,
      draft: merged.draft,
      confirmedAt,
      expiresAt: confirmedAt + this.confirmedTtlMs,
      consumed: false,
    }
    const timer = setTimeout(() => {
      this.confirmed.delete(record.planId)
    }, this.confirmedTtlMs)
    timer.unref?.()
    record.timer = timer
    this.confirmed.set(record.planId, record)
    entry.settle({ kind: 'approved', draft: merged.draft, planId: entry.planId })
    return { ok: true }
  }

  /** 只读校验一条已确认 plan 是否可被当前 captain/workspace 取用。 */
  peekConfirmed(
    planId: string,
    captainSessionId: string,
    workspace: string,
  ): { ok: true; plan: PlanConfirmedView } | { ok: false; error: string } {
    this.pruneExpired()
    const record = this.confirmed.get(planId)
    if (record === undefined) return { ok: false, error: 'plan_id not found or expired — run roundtable_plan_meeting again' }
    if (record.consumed) return { ok: false, error: 'plan_id was already used to create a meeting' }
    if (record.captainSessionId !== captainSessionId || record.workspace !== workspace) {
      return { ok: false, error: 'plan_id does not belong to this captain session/workspace' }
    }
    return { ok: true, plan: this.toConfirmedView(record) }
  }

  /** 标记一条已确认 plan 已被 `roundtable_create` 消费。 */
  consumeConfirmed(
    planId: string,
    captainSessionId: string,
    workspace: string,
  ): { ok: true; plan: PlanConfirmedView } | { ok: false; error: string } {
    const checked = this.peekConfirmed(planId, captainSessionId, workspace)
    if (!checked.ok) return checked
    const record = this.confirmed.get(planId)
    if (record !== undefined) record.consumed = true
    return checked
  }

  /** 清理过期条目（每个公开入口都会先调用；定时器负责唤醒等待者）。 */
  pruneExpired(): void {
    const at = this.now()
    for (const entry of [...this.pending.values()]) {
      if (at >= entry.expiresAt) entry.settle({ kind: 'unavailable', note: '设置卡已超时（未收到确认）' })
    }
    for (const [planId, record] of [...this.confirmed.entries()]) {
      if (at >= record.expiresAt) {
        if (record.timer !== undefined) clearTimeout(record.timer)
        this.confirmed.delete(planId)
      }
    }
  }

  /** 插件卸载：清理定时器，并让所有等待中的工具调用立刻结束。 */
  dispose(): void {
    for (const entry of [...this.pending.values()]) {
      entry.settle({ kind: 'unavailable', note: 'plugin disposed before confirmation' })
    }
    for (const record of this.confirmed.values()) {
      if (record.timer !== undefined) clearTimeout(record.timer)
    }
    this.confirmed.clear()
  }

  private toConfirmedView(record: ConfirmedEntry): PlanConfirmedView {
    return {
      planId: record.planId,
      captainSessionId: record.captainSessionId,
      workspace: record.workspace,
      draft: record.draft,
      confirmedAt: record.confirmedAt,
      expiresAt: record.expiresAt,
    }
  }
}

/** 创建待确认草案服务。 */
export function createPlanSession(options: PlanSessionOptions = {}): PlanSessionService {
  return new PlanSessionService(options)
}
