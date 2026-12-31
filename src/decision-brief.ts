/**
 * 决策收口报告：从会议账本、决策卡、评审与转录派生一份可交付的一页式结论。
 *
 * 与完整会议档案的分工：export_meeting 保留完整证据链；本模块只回答
 * “这场会最后定了什么、为什么、还要注意什么”，每条结论尽量带来源。
 * 不从对话里重新猜结论——只整理已经落在账本/记录上的事实；缺失就明说。
 */

import type { Meeting, MeetingClaim, MeetingDecision, MeetingUtterance, ReviewRecord } from './types.ts'
import { CLAIM_STATUS_LABEL, tallyClaims } from './claims.ts'
import { collectEvidenceCards, type EvidenceCard } from './evidence-card.ts'

export interface DecisionBriefInput {
  meeting: Meeting
  claims: readonly MeetingClaim[]
  utterances: readonly MeetingUtterance[]
  review?: ReviewRecord
}

/** 一段可回溯的来源引用。 */
export interface BriefSource {
  label: string
  utteranceId?: string
}

export interface BriefDecision {
  claimId: string
  text: string
  status: MeetingClaim['status']
  statusLabel: string
  decidedBy?: string
  reason?: string
  source?: string
}

/** 结构化收口数据，供 Markdown 与后续 UI 使用。 */
export interface DecisionBrief {
  title: string
  goal: string
  status: string
  mode: string
  rounds: string
  quotas: string
  decided: BriefDecision[]
  parked: BriefDecision[]
  rejected: BriefDecision[]
  open: BriefDecision[]
  dissent: ReviewDissent[]
  decisions: { question: string; chosen: string; customAnswer?: string }[]
  nextActions: string[]
  evidenceCards: EvidenceCard[]
  caveats: string[]
  totalClaims: number
}

export interface ReviewDissent {
  id: string
  content: string
  by: string
  dimension?: string
  evidence?: string
  status: 'pending' | 'endorsed' | 'rejected'
}

const STATUS_LABEL: Record<MeetingClaim['status'], string> = {
  open: '未决',
  accepted: '已采纳',
  rejected: '已驳回',
  parked: '已搁置',
}

const ADJUDICATOR_LABEL: Record<string, string> = { user: '用户', captain: '主持人', host: '系统' }

function toBriefDecision(claim: MeetingClaim): BriefDecision {
  return {
    claimId: claim.id,
    text: claim.text,
    status: claim.status,
    statusLabel: CLAIM_STATUS_LABEL[claim.status] ?? STATUS_LABEL[claim.status],
    ...(claim.adjudgedBy === undefined ? {} : { decidedBy: ADJUDICATOR_LABEL[claim.adjudgedBy] ?? claim.adjudgedBy }),
    ...(claim.reason === undefined || claim.reason === '' ? {} : { reason: claim.reason }),
    ...(claim.utteranceId === '' ? {} : { source: claim.utteranceId }),
  }
}

/** 从下一次行动建议的发言里抽取候选行动；没有标记就返回空。 */
function nextActionsFrom(utterances: readonly MeetingUtterance[]): string[] {
  const out: string[] = []
  for (let i = utterances.length - 1; i >= 0; i--) {
    const text = utterances[i]?.content ?? ''
    const match = /\[下一步建议\]\s*([\s\S]*?)(?=\n\s*\[|$)/.exec(text)
    const body = match?.[1]?.trim()
    if (body === undefined || body === '') continue
    const lines = body.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '')
    for (const line of lines) {
      const cleaned = line.replace(/^[-*•]\s*/, '').trim()
      if (cleaned === '' || out.includes(cleaned)) continue
      out.push(cleaned)
      if (out.length >= 6) return out
    }
  }
  return out
}

export function buildDecisionBrief(input: DecisionBriefInput): DecisionBrief {
  const { meeting, claims, utterances, review } = input
  const decided = claims.filter((c) => c.status === 'accepted').map(toBriefDecision)
  const rejected = claims.filter((c) => c.status === 'rejected').map(toBriefDecision)
  const parked = claims.filter((c) => c.status === 'parked').map(toBriefDecision)
  const open = claims.filter((c) => c.status === 'open').map(toBriefDecision)
  const tally = tallyClaims(claims)
  const dissent: ReviewDissent[] = (review?.viewpoints ?? [])
    .filter((v) => v.status !== 'rejected' || (v.rejectReason ?? '') !== '')
    .map((v) => ({
      id: v.id, content: v.content, by: v.nodeKey,
      ...(v.dimension ? { dimension: v.dimension } : {}),
      ...(v.evidence ? { evidence: v.evidence.text } : {}),
      status: v.status,
    }))
  const answered = meeting.decisions
    .filter((d) => d.status === 'resolved')
    .map((d) => ({
      question: d.question,
      chosen: d.chosen ?? '',
      ...(d.customAnswer ? { customAnswer: d.customAnswer } : {}),
    }))
  const caveats: string[] = []
  if (open.length > 0) caveats.push(`还有 ${open.length} 条主张未裁决——未决不等于通过或拒绝。`)
  if (claims.length === 0) caveats.push('账本为空：没有登记可裁决的主张，不能把讨论内容当作已形成决定。')
  if (utterances.some((u) => u.kind === 'auto-capture')) {
    caveats.push('包含自动捕获的专家输出；自动捕获不等于已完成主张登记或裁决。')
  }
  const sourceCount = claims.filter((c) => c.utteranceId !== '').length
  if (sourceCount > 0) caveats.push('带 utteranceId 的主张可回到 transcript.jsonl 查原文；主持人手工登记的主张没有这条自动来源。')

  return {
    title: meeting.name,
    goal: meeting.goal,
    status: meeting.status,
    mode: meeting.mode,
    rounds: `${meeting.budget.usedRounds}/${meeting.budget.maxRounds}`,
    quotas: `${meeting.budget.usedTokens}/${meeting.budget.maxTokens}`,
    decided, rejected, parked, open, dissent, decisions: answered,
    nextActions: nextActionsFrom(utterances),
    evidenceCards: collectEvidenceCards(utterances),
    caveats,
    totalClaims: tally.total,
  }
}

function mdCell(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()
}

/** 渲染一页式 Markdown 报告（用于导出与对话展示）。 */
export function renderDecisionBrief(brief: DecisionBrief): string {
  const out: string[] = []
  out.push(`# 决策收口报告 · ${brief.title}`, '')
  out.push(`- **议题**：${brief.goal.trim() === '' ? '（未记录）' : brief.goal.trim()}`)
  out.push(`- **状态**：${brief.status}（${brief.mode}）`)
  out.push(`- **用量**：${brief.rounds} 条活动 · ${brief.quotas} 发言文本估算（不是真实花费）`, '')
  out.push('## 最终决定', '')
  if (brief.decided.length === 0) {
    out.push('（没有已采纳的主张——尚未形成结论）', '')
  } else {
    out.push('| 决定 | 提出/来源 | 裁决者 | 依据 |', '| --- | --- | --- | --- |')
    for (const item of brief.decided) {
      const source = item.source ? `来源 ${item.source}` : item.claimId
      out.push(`| ${mdCell(item.text)} | ${mdCell(source)} | ${mdCell(item.decidedBy ?? '未记录')} | ${mdCell(item.reason ?? '未记录')} |`)
    }
    out.push('')
  }
  out.push('## 未决 / 待办', '')
  if (brief.open.length === 0) out.push('（没有未裁决主张）', '')
  else {
    out.push('| 主张 | 状态 | 来源 |', '| --- | --- | --- |')
    for (const item of brief.open) out.push(`| ${mdCell(item.text)} | 未决 | ${mdCell(item.claimId)} |`)
    out.push('')
  }
  out.push('## 已驳回 / 已搁置', '')
  const rest = [...brief.rejected, ...brief.parked]
  if (rest.length === 0) out.push('（无）', '')
  else {
    out.push('| 主张 | 去向 | 裁决者 | 理由 |', '| --- | --- | --- | --- |')
    for (const item of rest) out.push(`| ${mdCell(item.text)} | ${item.statusLabel} | ${mdCell(item.decidedBy ?? '未记录')} | ${mdCell(item.reason ?? '未记录')} |`)
    out.push('')
  }
  if (brief.decisions.length > 0) {
    out.push('## 人类决策卡', '')
    for (const d of brief.decisions) out.push(`- **${d.question}** → ${d.chosen}${d.customAnswer ? `（自定义：${d.customAnswer}）` : ''}`)
    out.push('')
  }
  out.push('## 关键异议与证据', '')
  if (brief.dissent.length === 0) out.push('（无评审异议记录）', '')
  else {
    for (const v of brief.dissent) {
      const label = v.status === 'endorsed' ? '已认定' : v.status === 'rejected' ? '已驳回' : '未表态'
      out.push(`- [${label}] ${v.content} — ${v.by}${v.dimension ? `（${v.dimension}）` : ''}`)
      if (v.evidence) out.push(`  - 证据：${v.evidence}`)
    }
    out.push('')
  }
  out.push('## 下一步行动', '')
  if (brief.nextActions.length === 0) out.push('（发言里没有 [下一步建议] 标记；请主持人补充负责人和完成标准）', '')
  else for (const a of brief.nextActions) out.push(`- ${a}`)
  out.push('')
  out.push('## 证据卡', '')
  const withEvidence = brief.evidenceCards.filter((card) => !card.missingEvidence)
  const withoutEvidence = brief.evidenceCards.length - withEvidence.length
  if (brief.evidenceCards.length === 0) out.push('（没有按 [证据] 标记记录的结论；模型自述的思考路径不作为可核查凭据）', '')
  else {
    for (const card of withEvidence) {
      out.push(`- **${card.claim}**`, `  - 证据：${card.evidence}`)
      if (card.assumptions.length > 0) out.push(`  - 假设：${card.assumptions.join('；')}`)
      if (card.falsifiers.length > 0) out.push(`  - 可推翻条件：${card.falsifiers.join('；')}`)
    }
    if (withoutEvidence > 0) out.push(`- 另有 ${withoutEvidence} 条带 [核心产出] 的发言未附可核查证据（仅自述）。`)
    out.push('')
  }
  out.push('## 阅读边界', '')
  for (const c of brief.caveats) out.push(`- ${c}`)
  if (brief.caveats.length === 0) out.push('- 无额外提醒')
  out.push('', '---', '_本报告只整理账本/决策卡/评审中已记录的事实；模型自述的思考路径不等于可验证证据。_')
  return out.join('\n')
}
