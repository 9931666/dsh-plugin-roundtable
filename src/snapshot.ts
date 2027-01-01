/**
 * Web snapshot collection: reads the disk truth under every workspace's
 * state root and merges live node activity. The browser topology tab polls
 * `/plugins/dsh-plugin-roundtable/state` for this.
 * @module dsh-plugin-roundtable/snapshot
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { listMeetings, readClaimList, readMeeting, readReview, readTranscriptCached, readUserActions } from './state.ts'
import { tallyClaims } from './claims.ts'
import { reconcileNodeLiveness } from './node-events.ts'
import { aggregateUtterances } from './aggregator.ts'
import { ACTIVE_NODE_STATUSES, AGGREGATOR_KEY, CAPTAIN_KEY } from './types.ts'
import type { Meeting, MeetingNode, MeetingUtterance, UserAction } from './types.ts'

/** 快照里最多带几条未裁决主张：界面只需要看到缺口，不需要读完整账本。 */
const LEDGER_OPEN_SNAPSHOT_LIMIT = 8

/** 按 key 去重节点列表：同名 key 多次加入（删了重建）时保留最新一条，
 *  且非 removed 优先。返回顺序 = meeting.nodes 首次出现顺序。 */
function dedupeNodesByKey(nodes: MeetingNode[]): MeetingNode[] {
  const byKey = new Map<string, MeetingNode>()
  for (const node of nodes) {
    const prev = byKey.get(node.key)
    if (prev === undefined) {
      byKey.set(node.key, node)
      continue
    }
    const prevActive = prev.status !== 'removed'
    const nodeActive = node.status !== 'removed'
    if (nodeActive !== prevActive) {
      if (nodeActive) byKey.set(node.key, node)
      continue
    }
    if ((node.joinedAt ?? 0) >= (prev.joinedAt ?? 0)) byKey.set(node.key, node)
  }
  return [...byKey.values()]
}

/** One meeting snapshot for the Web UI. */
export interface MeetingSnapshot {
  id: string
  name: string
  goal: string
  mode: string
  status: string
  round: number
  workspace: string
  /** 主持（创建）该会议的会话 id —— 用于"来源对话"前缀与互通过滤。 */
  captainSessionId: string
  /** 知识库目录（阅览版）；空 = 未设置。 */
  kbPath: string
  /** M6：知识库整理提醒开关（默认开；单场高级区可关）。 */
  kbReminder: boolean
  /** R2：本次会议选中的 skill 名称清单；空 = 未选。 */
  skills: string[]
  /** R2.2/D5：skill 传递方式（relay / direct）。 */
  skillDelivery: string
  budget: {
    maxRounds: number
    maxTokens: number
    usedRounds: number
    usedTokens: number
    usedTokensReal?: number
  }
  nodes: {
    id: string
    key: string
    role: string
    provider: string
    model: string
    status: string
    activity: string
  }[]
  edges: {
    id: string
    from: string
    to: string
    direction: string
  }[]
  pendingDecisions: {
    id: string
    question: string
    options: string[]
  }[]
  /** Pending user actions recorded by the Web UI, awaiting the captain. */
  pendingActions: {
    id: string
    kind: string
    nodeKey: string
    role: string
    provider: string
    model: string
    text: string
  }[]
  /**
   * 决策账本概览（2026-12-06）。
   *
   * 只带计数与未裁决条目 —— 界面要回答的是"还有几条没人管"，
   * 完整账本在导出物里。`openClaims` 在这里截断，是为了不让 1s 一次的
   * 快照被一场开了 40 轮的会议撑爆。
   */
  ledger: {
    total: number
    open: number
    accepted: number
    rejected: number
    parked: number
    openClaims: {
      id: string
      by: string
      round: number
      kind: string
      text: string
      status: string
    }[]
  }
  /** 针锋相对评审（无则 null）。 */
  review: {
    status: string
    reviewPass: number
    maxReviewPass: number
    question: string
    plan: string
    /**
     * 观点的线上形状。
     *
     * 这里必须与 `client/wire.ts` 的 `WireReviewViewpoint` **逐字段对齐**：
     * 早先只声明了 5 个字段而实现写了 13 个，靠 `MeetingSnapshot['review']`
     * 的可空联合把多出来的键吞掉了 —— `tsc` 不报错，类型却在骗人（H6）。
     * 现在把实现真正输出的字段全列出来，少写一个或多写一个都会编译失败。
     */
    viewpoints: {
      id: string
      utteranceId: string
      nodeKey: string
      content: string
      /** 三态：pending / endorsed / rejected。 */
      status: string
      /** 派生（旧视图仍读）：status === 'endorsed'。 */
      endorsed: boolean
      /** 派生：status === 'rejected'。 */
      rejected: boolean
      /** 驳回理由（C2：驳回必填）。 */
      rejectReason?: string
      /** 证据分级（C1）。 */
      evidence?: { kind: 'repro' | 'argument'; text: string }
      /** 原文引用子串。 */
      quote?: string
      /** 维度标签。 */
      dimension: string
      /** 发言内序号（0 = 整条未拆分）。 */
      seq: number
    }[]
  } | null
  digest: string
  messages: {
    id: string
    from: string
    to: string
    ts: number
    /** 发言类型：让流线上能区分代理思考脉动与普通发言。 */
    kind: string
  }[]
  recent: {
    id: string
    from: string
    to: string
    text: string
    ts: number
    round: number
    /** 发言类型：界面据此把「代理思考」与普通发言分开呈现。 */
    kind: string
    /** 完整原文（裁剪到 {@link RECENT_FULL_CHARS}）：界面据此解析「思考路径」。 */
    full: string
  }[]
}

/** Orchestrated meetings show an implicit star topology even before the
 * captain wires explicit edges: captain ⇄ each node, each node → aggregator.
 *
 * Real edges (the ones the user drags) are always included AND the synthetic
 * skeleton is kept as a faded backdrop for any pair not explicitly wired, so
 * dragging a new channel never makes the whole topology jump/vanish — the
 * user sees their wire land on top of a stable skeleton instead of the
 * skeleton disappearing the moment they add one edge.
 */
function synthesizedEdges(meeting: Meeting): MeetingSnapshot['edges'] {
  // 已移除的专家从拓扑彻底消失：其真实连线也不再返回（前端拓扑不渲染 removed 节点）。
  const removedKeys = new Set(meeting.nodes.filter((node) => node.status === 'removed').map((node) => node.key))
  const real = meeting.edges
    .filter((edge) => !removedKeys.has(edge.from) && !removedKeys.has(edge.to))
    .map((edge) => ({
      id: edge.id,
      from: edge.from,
      to: edge.to,
      direction: edge.direction,
    }))
  if (meeting.mode === 'egalitarian') return real
  const covered = new Set(real.flatMap((edge) => [`${edge.from}→${edge.to}`, `${edge.to}→${edge.from}`]))
  const out: MeetingSnapshot['edges'] = [...real]
  for (const node of meeting.nodes) {
    if (node.status === 'removed') continue
    if (!covered.has(`${CAPTAIN_KEY}→${node.key}`)) {
      out.push({ id: `synthetic:${CAPTAIN_KEY}:${node.key}`, from: CAPTAIN_KEY, to: node.key, direction: 'bidirectional' })
    }
    if (!covered.has(`${node.key}→${AGGREGATOR_KEY}`)) {
      out.push({ id: `synthetic:${node.key}:${AGGREGATOR_KEY}`, from: node.key, to: AGGREGATOR_KEY, direction: 'forward' })
    }
  }
  return out
}

/** Recent directed message pulses for the flow animation (newest first). */
function recentDirectedMessages(utterances: readonly MeetingUtterance[]): MeetingSnapshot['messages'] {
  const out: MeetingSnapshot['messages'] = []
  for (let i = utterances.length - 1; i >= 0 && out.length < 8; i--) {
    const utterance = utterances[i]
    if (utterance === undefined) continue
    if (utterance.kind !== 'speech' && utterance.kind !== 'proxy-thinking') continue
    out.push({
      id: utterance.id,
      from: utterance.nodeKey,
      to: utterance.to ?? AGGREGATOR_KEY,
      ts: utterance.ts,
      kind: utterance.kind,
    })
  }
  return out
}

/** One-line compaction for the sidebar timeline. */
function compactText(text: string, limit: number): string {
  const single = text.replace(/\s+/g, ' ').trim()
  return single.length > limit ? `${single.slice(0, limit)}…` : single
}

/** Recent contributions for the sidebar activity log (newest first). */
function recentUtterances(utterances: readonly MeetingUtterance[]): MeetingSnapshot['recent'] {
  const out: MeetingSnapshot['recent'] = []
  for (let i = utterances.length - 1; i >= 0 && out.length < 20; i--) {
    const utterance = utterances[i]
    if (utterance === undefined) continue
    if (utterance.kind !== 'speech' && utterance.kind !== 'proxy-thinking') continue
    out.push({
      id: utterance.id,
      from: utterance.nodeKey,
      to: utterance.to ?? AGGREGATOR_KEY,
      // `text` 保持"压缩后的核心产出"不变（一是行内摘要，二是兼容旧前端）。
      text: compactText(utterance.summary ?? utterance.content, 90),
      ts: utterance.ts,
      round: utterance.round,
      kind: utterance.kind,
      // `full` 是**原文**，必须保留换行：界面按行解析出「当前状态 / 推理 /
      // 核心产出 / 下一步建议」，把换行压平成空格会让解析器一条都认不出来
      // （第一版就是栽在这里：字段传过去了，内容是扁平的，展开区一片空白）。
      full: utterance.content.length > RECENT_FULL_CHARS
        ? `${utterance.content.slice(0, RECENT_FULL_CHARS)}…`
        : utterance.content,
    })
  }
  return out
}

/**
 * 单条发言原文的传输上限。
 *
 * 留得很大（16k）是为了**真的能看到推理**；同时不是无限，因为快照 1s 一次，
 * 单条异常长（模型跑飞）的发言不该把轮询流量拖垮。超出时尾部打省略号，
 * 用户仍能从导出里拿到全文。
 */
const RECENT_FULL_CHARS = 16000

/** Collect snapshots across state roots, optionally filtered by captain session. */
export async function collectMeetingSnapshots(
  ctx: Context,
  roots: readonly { workspace: string; stateRoot: string }[],
  sessionFilter?: string,
): Promise<MeetingSnapshot[]> {
  const wireAction = (action: UserAction): MeetingSnapshot['pendingActions'][number] => ({
    id: action.id,
    kind: action.kind,
    nodeKey: action.nodeKey ?? '',
    role: action.role ?? '',
    provider: action.provider ?? '',
    model: action.model ?? '',
    text: action.text,
  })
  const snapshots: MeetingSnapshot[] = []
  for (const root of roots) {
    for (const meetingId of await listMeetings(root.stateRoot)) {
      const meeting = await readMeeting(root.stateRoot, meetingId)
      if (meeting === undefined) continue
      if (sessionFilter !== undefined && meeting.captainSessionId !== sessionFilter) continue
      // 带 stat 缓存：文件没变就复用上次解析出的数组（M6 —— 这里 1s 一次、
      // 每场会议全量解析，是轮询链路里最贵的一环）。
      const utterances = await readTranscriptCached(root.stateRoot, meetingId)
      const userActions = await readUserActions(root.stateRoot, meetingId)
      const review = await readReview(root.stateRoot, meetingId)
      // 决策账本概览：与上面四份文件同一轮轮询里读出，界面据此显示缺口。
      const claimList = await readClaimList(root.stateRoot, meetingId)
      const claimTally = tallyClaims(claimList)
      // 本场会议的节点存活真值（含 missing）。一次目录查询覆盖全场节点，
      // 不按节点各查一次。
      const liveness = await reconcileNodeLiveness(ctx, meeting.captainSessionId, meeting.nodes)
      snapshots.push({
        id: meeting.id,
        name: meeting.name,
        goal: meeting.goal,
        mode: meeting.mode,
        status: meeting.status,
        round: meeting.round,
        workspace: root.workspace,
        captainSessionId: meeting.captainSessionId,
        kbPath: meeting.kbPath ?? '',
        kbReminder: meeting.advanced?.kbReminder !== false,
        skills: meeting.skills ?? [],
        skillDelivery: meeting.skillDelivery ?? 'relay',
        budget: {
          maxRounds: meeting.budget.maxRounds,
          maxTokens: meeting.budget.maxTokens,
          usedRounds: meeting.budget.usedRounds,
          usedTokens: meeting.budget.usedTokens,
          usedTokensReal: meeting.budget.usedTokensReal ?? 0,
        },
        // 每个 key 只保留一条有效节点（删了重建 / 同名 key 多实例时取最新，
        // 非 removed 优先）。这样拓扑图与专家列表不会出现同一专家多条（避免
        // kimi+deepseek 同名残留）。removed 节点仍输出（status='removed'），
        // 由前端负责「拓扑图隐藏、专家列表置底」。
        nodes: dedupeNodesByKey(meeting.nodes).map((node) => {
          let activity = 'unspawned'
          if (node.status === 'removed') {
            activity = 'removed'
          } else if (node.id !== '' && ACTIVE_NODE_STATUSES.includes(node.status)) {
            // 用 reconcileNodeLiveness 的真值（含 missing），而不是
            // `live ? status : 'ready'`。
            //
            // 早先这里是内联的简化判定：宿主进程已经没了（目录里也查不到）的
            // 子代理会被报成 `ready`，界面上显示"就绪"，主持人以为还能唤醒 ——
            // 正是 node-events.ts 里"把消息投进死节点、静默丢一整轮"那个故障
            // 在快照路径上的残留（M12）。`liveness` 每场会议只查一次宿主目录。
            activity = liveness.get(node.key) ?? 'ready'
          }
          return {
            id: node.id,
            key: node.key,
            role: node.role ?? '',
            provider: node.provider ?? '',
            model: node.model ?? '',
            status: node.status,
            activity,
          }
        }),
        edges: synthesizedEdges(meeting),
        pendingDecisions: meeting.decisions
          .filter((decision) => decision.status === 'pending')
          .map((decision) => ({ id: decision.id, question: decision.question, options: decision.options })),
        pendingActions: userActions.map(wireAction),
        ledger: {
          ...claimTally,
          openClaims: claimList
            .filter((claim) => claim.status === 'open')
            .slice(0, LEDGER_OPEN_SNAPSHOT_LIMIT)
            .map((claim) => ({
              id: claim.id,
              by: claim.by,
              round: claim.round,
              kind: claim.kind,
              text: claim.text,
              status: claim.status,
            })),
        },
        review: review === undefined ? null : {
          status: review.status,
          reviewPass: review.reviewPass ?? 1,
          maxReviewPass: review.maxReviewPass ?? 3,
          question: review.question,
          plan: review.plan,
          viewpoints: review.viewpoints.map((viewpoint) => ({
            id: viewpoint.id,
            utteranceId: viewpoint.utteranceId,
            nodeKey: viewpoint.nodeKey,
            content: viewpoint.content,
            status: viewpoint.status,
            // 兼容派生：旧前端仍可读 endorsed。
            endorsed: viewpoint.status === 'endorsed',
            rejected: viewpoint.status === 'rejected',
            rejectReason: viewpoint.rejectReason,
            evidence: viewpoint.evidence,
            quote: viewpoint.quote,
            dimension: viewpoint.dimension,
            seq: viewpoint.seq,
          })),
        },
        digest: aggregateUtterances(utterances),
        messages: recentDirectedMessages(utterances),
        recent: recentUtterances(utterances),
      })
    }
  }
  return snapshots
}
