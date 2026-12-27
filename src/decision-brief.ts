/**
 * 决策收口报告：从会议账本、决策卡、评审与转录派生一份可交付的一页式结论。
 *
 * 与完整会议档案的分工：export_meeting 保留完整证据链；本模块只回答
 * “这场会最后定了什么、为什么、还要注意什么”，每条结论尽量带来源。
 * 不从对话里重新猜结论——只整理已经落在账本/记录上的事实；缺失就明说。
 */

import type { Meeting, MeetingClaim, MeetingDecision, MeetingUtterance, ReviewRecord, ReviewViewpoint } from './types.ts'
import { CLAIM_STATUS_LABEL, tallyClaims } from './claims.ts'
import { collectEvidenceCards, type EvidenceCard } from './evidence-card.ts'
import { createHash } from 'node:crypto'

export interface DecisionBriefInput {
  meeting: Meeting
  claims: readonly MeetingClaim[]
  utterances: readonly MeetingUtterance[]
  review?: ReviewRecord
}

/** 观点/动作/证据卡在原文中的范围；一条记录只展示一个选区，不伪造不存在的引文。 */
export type BriefExcerpt = {
  text: string
  truncated: boolean
  /** 0-based UTF-16 索引，right 不含。 */
  span: { left: number; right: number }
}

export type BriefOriginMiss = 'not-recorded' | 'utterance-not-found' | 'speaker-mismatch'
  | 'quote-not-found' | 'core-not-found' | 'action-not-found' | 'evidence-not-found'

export interface BriefOrigin {
  kind: 'claim' | 'viewpoint' | 'action' | 'evidence-card'
  recordId: string
  utteranceId: string
  subject: string
  nodeKey?: string
  by?: string
  round?: number
  /** 原文里实际存在的选区；未解析时为空并标 missing，不从 content/reason 填假摘录。 */
  excerpt: BriefExcerpt
  missing?: BriefOriginMiss
  speakerMatches?: boolean
  extraction?: 'evidence' | 'next-action' | 'full-utterance'
  evidenceKind?: 'repro' | 'argument'
  quoteTruncated?: true
}

/** 按首次出现顺序编号；同一原文选区复用编号但保留各自的 kind/recordId。 */
export interface BriefSource extends Omit<BriefOrigin, 'label' | 'quoteTruncated'> {
  id: string
  label: string
  round: number
  ts: number
  /** 用角色及真实轮次定位来源，不依赖记录顺序。 */
  key: string
}

/** 同段原文可被主张、观点、证据或行动复用；元数据独立，来源编号稳定。 */
/** 可按原文的 [left,right) 选区打开来源；仅收录实际存在且有范围的位置。 */
export interface BriefSourceNavigator {
  sourceId: string
  key: string
  kind: BriefOrigin['kind']
  recordId: string
  utteranceId: string
  text: string
  left: number
  right: number
  truncated: boolean
  round: number
  ts: number
}

export interface BriefDecisionSource extends BriefSource {
  claimId: string
  status: 'missing-reference' | 'utterance-not-found' | 'resolved' | 'truncated'
}

export interface BriefDissent extends ReviewDissent {
  /** 三态原样保留；markdown 的未回应=pending，不代表用户已认定。 */
  status: ReviewDissent['status']
  utteranceId?: string
  reviewPass?: number
  quote?: string
  rejectReason?: string
  source?: string
  evidenceSource?: string
  /** 旧记录缺少状态时，保留缺失事实。 */
  endorsement?: 'not-recorded'
  /** 来源说话者与观点节点不一致时，仍可定位但显式提示。 */
  sourceMismatch?: true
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
  dissent: BriefDissent[]
  decisions: { question: string; chosen: string; customAnswer?: string }[]
  nextActions: string[]
  actionOrigins: BriefOrigin[]
  evidenceCards: EvidenceCard[]
  evidenceOrigins: BriefOrigin[]
  caveats: string[]
  totalClaims: number
  sources: BriefSource[]
  /** 只列在本次转录中实际存在且有范围的来源；已缺失的来源仍在 sources 中。 */
  sourceMap: BriefSourceNavigator[]
  claimSources: BriefDecisionSource[]
  /** 重排后完整评审观点（含未展示的无理由 rejected），不改变原 status。 */
  reviewViewpoints: BriefDissent[]
  /** 当前 ReviewRecord 的状态和无记录事实；历史快照只作来源，不能冒充当前评审判定。 */
  review?: { status: ReviewRecord['status']; reviewPass?: number; viewpointCount: number }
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

export const BRIEF_EXCERPT_LIMIT = 280
const SELECTION_LIMIT = BRIEF_EXCERPT_LIMIT

/** 选区不切坏代理对；索引始终指向原始转录。 */
function excerpt(text: string, length = SELECTION_LIMIT): BriefExcerpt {
  let right = Math.min(length, text.length)
  if ((text.charCodeAt(right - 1) & 0xfc00) === 0xd800) right--
  const raw = text.slice(0, right)
  const visible = raw.trimEnd()
  return { text: visible, truncated: right < text.length, span: { left: 0, right: raw.length } }
}

/** 仅接受逐字存在的引文；长引文只展示前缀，定位范围仍指向原文整段。 */
function quoteAt(text: string, quote: string): BriefExcerpt | undefined {
  if (quote.trim() === '') return undefined
  const left = text.indexOf(quote)
  if (left < 0) return undefined
  return quote.length <= SELECTION_LIMIT
    ? { text: quote, truncated: false, span: { left, right: left + quote.length } }
    : { text: excerpt(quote).text, truncated: true, span: { left, right: left + quote.length } }
}

function exactQuoteAt(text: string, quote: string): BriefExcerpt | undefined {
  const found = quoteAt(text, quote)
  return found === undefined ? undefined : { ...found, truncated: false }
}

/** 每个块只取自己的行；比较整个行，不让相同前缀命中另一条证据或行动。 */
function blockAt(text: string, marker: string, wanted?: string): BriefExcerpt | undefined {
  const tag = `[${marker}]`
  const rows: { at: number; row: string }[] = []
  let inBlock = false
  for (const line of text.matchAll(/[^\r\n]*/g)) {
    const raw = line[0]
    const tagAt = raw.indexOf(tag)
    const after = raw.slice(tagAt < 0 ? 0 : tagAt + tag.length)
    if (tagAt >= 0) inBlock = true
    else if (!inBlock) continue
    else if (raw.trimStart().startsWith('[')) break
    for (const item of after.matchAll(/[^\r\n]+/g)) {
      const row = item[0].replace(/^([^\S\r\n]*)(?:[-*•]([^\S\r\n]+))?/u, '').trimEnd()
      if (row.trim() !== '') rows.push({ at: (tagAt < 0 ? line.index : line.index + tagAt + tag.length) + item.index + item[0].length - row.length, row })
    }
  }
  const match = wanted === undefined ? rows[0] : rows.find(({ row }) => row.trim() === wanted.trim())
  if (match === undefined) return undefined
  const visible = excerpt(match.row)
  const left = wanted === undefined ? match.at : match.at + match.row.indexOf(wanted.trim())
  return { text: visible.text, truncated: visible.truncated, span: { left, right: match.at + match.row.length } }
}

function recordedPass(pass: unknown): number | undefined {
  return typeof pass === 'number' && Number.isInteger(pass) && pass >= 1 ? pass : undefined
}

function normalizedText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function utteranceBody(utterances: readonly MeetingUtterance[], id: string): MeetingUtterance | undefined {
  return id === '' ? undefined : utterances.find((u) => u.id === id)
}

type StoredViewpoint = Omit<ReviewViewpoint, 'status'> & { status?: unknown; endorsed?: unknown }
type ReviewPosition = { view: StoredViewpoint; pass?: number; state: BriefDissent['status'] }

/** 评审认定状态与账本裁决是两回事；只读，不补写或推断用户已经表态。 */
function storedState(view: StoredViewpoint, review: ReviewRecord): BriefDissent['status'] {
  if (view.status === 'pending' || view.status === 'endorsed' || view.status === 'rejected') return view.status
  if (typeof view.endorsed === 'boolean') return view.endorsed ? 'endorsed' : 'pending'
  return 'pending'
}

/**
 * 从下一次行动建议的发言里抽取候选行动；没有标记就返回空。
 * 每个条目保留原发言行；去重不吞掉其余条目。
 */
function nextActionsFrom(utterances: readonly MeetingUtterance[]) {
  const out: { text: string; utterance: MeetingUtterance }[] = []
  for (let i = utterances.length - 1; i >= 0; i--) {
    const utterance = utterances[i]!
    const text = utterance.content ?? ''
    const match = /\[下一步建议\]\s*([\s\S]*?)(?=\n\s*\[|$)/.exec(text)
  const body = match?.[1]
  if (body === undefined || normalizedText(body) === '') continue
    const lines = body.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '')
    for (const line of lines) {
      const cleaned = line.replace(/^[-*•]\s*/, '').trim()
      if (cleaned === '' || out.some((a) => a.text === cleaned)) continue
      out.push({ text: cleaned, utterance })
      if (out.length >= 6) return out
    }
  }
  return out
}

function viewpointOrder(review: ReviewRecord): ReviewPosition[] {
  const pass = recordedPass(review.reviewPass)
  const groups: ReviewPosition[][] = [[], []]
  function add(view: StoredViewpoint, p?: number): void {
    const state = storedState(view, review)
    groups[state === 'rejected' ? 1 : 0]!.push({ view, state, ...(p === undefined ? {} : { pass: p }) })
  }
  const ids = new Set(review.viewpoints.map((v) => v.id))
  for (const view of review.viewpoints) add(view, pass)
  for (const snapshot of review.history ?? []) {
    const previousPass = recordedPass(snapshot.pass)
    for (const view of snapshot.viewpoints) {
      if (!(ids.has(view.id) && (previousPass === pass || snapshot.viewpoints === review.viewpoints))) add(view, previousPass)
    }
  }
  return [...(groups[0] ?? []), ...(groups[1] ?? [])]
}

export function buildDecisionBrief(input: DecisionBriefInput): DecisionBrief {
  const { meeting, claims, utterances, review } = input
  // 保持原记录与顺序不变；只取可回到原文的字段。
  const origins: BriefOrigin[] = []
  const quoteExcerpts = new Map<string, BriefExcerpt>()
  function cachedQuote(text: string, quote: string): BriefExcerpt | undefined {
    const key = createHash('sha256').update(text).update('\0').update(quote).digest('hex')
    const cached = quoteExcerpts.get(key)
    if (cached !== undefined) return cached
    const found = quoteAt(text, quote)
    if (found !== undefined) {
      if (quoteExcerpts.size >= 256) quoteExcerpts.clear()
      quoteExcerpts.set(key, found)
    }
    return found
  }
  const empty: BriefExcerpt = { text: '', truncated: false, span: { left: 0, right: 0 } }
  function joinOrigin(origin: BriefOrigin): string {
    const index = origin.missing === undefined && origin.excerpt.span.left < origin.excerpt.span.right
      ? origins.findIndex((p) => p.missing === undefined && p.utteranceId === origin.utteranceId
        && p.excerpt.span.left === origin.excerpt.span.left && p.excerpt.span.right === origin.excerpt.span.right)
      : origins.indexOf(origin)
    if (index >= 0) return `S${String(index + 1).padStart(3, '0')}`
    origins.push(origin)
    return `S${String(origins.length).padStart(3, '0')}`
  }
function utteranceOrigin(kind: BriefOrigin['kind'], recordId: string, utteranceId: string, label: string,
    options: { by?: string; nodeKey?: string; round?: number; quote?: string; marker?: 'next-action' | 'evidence';
      quoteAt?: (content: string, quote: string) => BriefExcerpt | undefined;
      action?: string; evidenceKind?: 'repro' | 'argument' } = {}): BriefOrigin {
    const utterance = utteranceBody(utterances, utteranceId)
    const actor = options.by ?? options.nodeKey
    const mismatched = utterance !== undefined && actor !== undefined && actor !== utterance.nodeKey
    const base = { kind, recordId, utteranceId, label: excerpt(label), subject: label,
      ...(options.nodeKey === undefined ? {} : { nodeKey: options.nodeKey }),
      ...(options.by === undefined ? {} : { by: options.by }),
      ...(options.round === undefined ? {} : { round: options.round }),
      ...(mismatched ? { speakerMatches: false } : {}),
      ...(options.evidenceKind === undefined ? {} : { evidenceKind: options.evidenceKind }),
    }
    if (utterance === undefined) {
      return { ...base, excerpt: empty, extraction: 'full-utterance',
        missing: utteranceId === '' ? 'not-recorded' : 'utterance-not-found' }
    }
    const content = utterance.content ?? ''
    if (options.marker !== undefined) {
      const nextAction = options.marker === 'next-action'
      const matched = blockAt(content, nextAction ? '下一步建议' : '证据', options.action)
      if (matched === undefined) return { ...base, excerpt: empty, extraction: options.marker,
        missing: nextAction ? 'action-not-found' : 'evidence-not-found' }
      return { ...base, excerpt: matched, extraction: options.marker }
    }
    if (options.quote !== undefined) {
      const found = options.quoteAt === undefined ? cachedQuote(content, options.quote)
        : options.quoteAt(content, options.quote)
      if (found === undefined || options.quote === '') return { ...base, excerpt: empty, extraction: 'full-utterance', missing: 'quote-not-found' }
      return { ...base, excerpt: found, extraction: 'full-utterance',
        ...(found.truncated ? { quoteTruncated: true as const } : {}) }
    }
    return { ...base, excerpt: excerpt(content), extraction: 'full-utterance' }
  }
  const claimSources: BriefDecisionSource[] = claims.map((claim) => {
    const utterance = utteranceBody(utterances, claim.utteranceId)
    const content = utterance?.content ?? ''
    const start = utterance === undefined ? {} : { by: claim.by, round: utterance.round }
    const origin = utteranceOrigin('claim', claim.id, claim.utteranceId, claim.text,
      { ...start, quote: claim.text, quoteAt: exactQuoteAt })
    const source = joinOrigin(origin)
    const body = utteranceBody(utterances, claim.utteranceId)?.content
    const actual = origin.missing === undefined ? body?.slice(origin.excerpt.span.left, origin.excerpt.span.right) : undefined
    const round = utteranceBody(utterances, claim.utteranceId)?.round ?? claim.round ?? 0
    return {
      id: source, ...origin, label: claim.text,
      round,
      ts: utteranceBody(utterances, claim.utteranceId)?.ts ?? claim.ts,
      key: `claim:${claim.by}:${round}`, claimId: claim.id,
      status: claim.utteranceId === '' ? 'missing-reference' : body === undefined ? 'utterance-not-found'
        : actual === undefined ? 'utterance-not-found' : normalizedText(actual) !== normalizedText(claim.text) ? 'truncated' : 'resolved',
    }
  })
  const reviewPositions = review === undefined ? [] : viewpointOrder(review)
  const dissent: BriefDissent[] = []
  const decided = claims.filter((c) => c.status === 'accepted').map(toBriefDecision)
  const rejected = claims.filter((c) => c.status === 'rejected').map(toBriefDecision)
  const parked = claims.filter((c) => c.status === 'parked').map(toBriefDecision)
  const open = claims.filter((c) => c.status === 'open').map(toBriefDecision)
  const tally = tallyClaims(claims)
  for (const { view: v, pass, state } of reviewPositions) {
    const speaker = utteranceBody(utterances, v.utteranceId)
    const sourceText = speaker?.content ?? ''
    const sourceQuote = v.quote !== undefined ? quoteAt(sourceText, v.quote)
      : sourceText.trim() === '' ? undefined : excerpt(sourceText)
    const source = utteranceOrigin('viewpoint', v.id, v.utteranceId,
      v.quote ?? v.content, {
        ...(sourceQuote === undefined ? {} : { quote: v.quote ?? v.content, quoteAt: () => sourceQuote }),
        nodeKey: v.nodeKey, by: speaker?.nodeKey,
      })
    const { quoteTruncated: _quoteTruncated, ...keyedSource } = source
    const sourceId = joinOrigin(keyedSource)
    const viewEvidence = v.evidence === undefined ? undefined : cachedQuote(speaker?.content ?? '', v.evidence.text)
    const evidenceSource = v.evidence === undefined ? undefined : joinOrigin(utteranceOrigin(
      'viewpoint', v.id, v.utteranceId, v.evidence.text, { nodeKey: v.nodeKey, by: speaker?.nodeKey, ...(pass === undefined ? {} : { round: pass }),
        ...(v.evidence.kind === 'repro' || v.evidence.kind === 'argument' ? { evidenceKind: v.evidence.kind } : {}),
        ...(viewEvidence === undefined ? {} : { quote: v.evidence.text, quoteAt: () => viewEvidence }) }))
    const row: BriefDissent = {
      id: v.id, content: v.content, by: v.nodeKey,
      ...(v.dimension ? { dimension: v.dimension } : {}),
      ...(v.evidence ? { evidence: v.evidence.text } : {}),
      status: state,
      ...(typeof v.utteranceId === 'string' && v.utteranceId !== '' ? { utteranceId: v.utteranceId } : {}),
      ...(pass === undefined ? {} : { reviewPass: pass }),
      ...(typeof v.quote === 'string' ? { quote: v.quote } : {}),
      ...(typeof v.rejectReason === 'string' ? { rejectReason: v.rejectReason } : {}),
      ...(v.status === undefined && (v.endorsed === true || v.endorsed === false) ? { endorsed: v.endorsed } : {}),
      source: sourceId, ...(evidenceSource === undefined ? {} : { evidenceSource }),
    }
    if (v.status === undefined && typeof v.endorsed !== 'boolean') {
      row.endorsement = 'not-recorded'
    }
    if (state === 'rejected' && (v.rejectReason ?? '') === '') continue
    dissent.push(row)
  }
  const answered = meeting.decisions
    .filter((d) => d.status === 'resolved')
    .map((d) => ({
      question: d.question,
      chosen: d.chosen ?? '',
      ...(d.customAnswer ? { customAnswer: d.customAnswer } : {}),
    }))
  const caveats: string[] = []
  if (review === undefined) caveats.push('没有评审记录不等于没有异议，也不等于没有分歧。')
  else caveats.push('未表态、已驳回或没有收集到观点，不等于异议已被反驳；无评审也不等于没有分歧。')
  if (open.length > 0) caveats.push(`还有 ${open.length} 条主张未裁决——未决不等于通过或拒绝。`)
  if (claims.length === 0) caveats.push('账本为空：没有登记可裁决的主张，不能把讨论内容当作已形成决定。')
  if (utterances.some((u) => u.kind === 'auto-capture')) {
    caveats.push('包含自动捕获的专家输出；自动捕获不等于已完成主张登记或裁决。')
  }
  const sourceCount = claims.filter((c) => c.utteranceId !== '').length
  if (sourceCount > 0) caveats.push('带 utteranceId 的主张可回到 transcript.jsonl 按选区查原文；主张来源不等于已证实证据。主持人手工登记的主张没有这条自动来源。')
  const actionRows = nextActionsFrom(utterances)
  const actionOrigins = actionRows.map(({ utterance, text: action }, i) => {
    const origin = utteranceOrigin('action', `action-${i + 1}`, utterance.id, action,
      { by: utterance.nodeKey, round: utterance.round,
        ...(action.trim() === '' ? { marker: 'next-action' } : { quote: action }) })
    joinOrigin(origin)
    return origin
  })
  const evidenceCards = collectEvidenceCards(utterances)
  const evidenceOrigins: BriefOrigin[] = []
  const evidenceCardsWithOrigins = evidenceCards.map((card, i) => {
    const utterance = card.utteranceId === undefined ? undefined : utterances.find((u) => u.id === card.utteranceId)
    const found = utterance === undefined ? undefined : cachedQuote(utterance.content ?? '', card.evidence)
    const origin = utteranceOrigin('evidence-card', `evidence-${i + 1}`, card.utteranceId ?? '',
      card.evidence || card.claim, { ...(utterance === undefined ? {} : { by: utterance.nodeKey, round: utterance.round }),
        ...(found === undefined ? {} : { quote: card.evidence, quoteAt: () => found }) })
    joinOrigin(origin)
    evidenceOrigins.push(origin)
    return card
  })
  const sources: BriefSource[] = origins.map((origin, i) => {
    const utterance = utterances.find((u) => u.id === origin.utteranceId)
    const actor = origin.by ?? origin.nodeKey ?? ''
    const round = utterance?.round ?? origin.round ?? 0
    return {
      id: `S${String(i + 1).padStart(3, '0')}`, ...origin, label: origin.subject.slice(0, SELECTION_LIMIT),
      ...(origin.quoteTruncated ? { truncated: true as const } : {}),
      round, ts: utterance?.ts ?? 0, key: `${origin.kind}:${actor}:${round}`,
    }
  })
  const sourceMap: BriefSourceNavigator[] = sources.filter((s) => s.missing === undefined).map((s) => ({
    sourceId: s.id, key: s.key, kind: s.kind, recordId: s.recordId ?? '', utteranceId: s.utteranceId,
    text: utterances.find((u) => u.id === s.utteranceId)!.content.slice(s.excerpt.span.left, s.excerpt.span.right),
    left: s.excerpt.span.left, right: s.excerpt.span.right, truncated: s.excerpt.truncated,
    round: s.round, ts: s.ts,
  }))

  return {
    title: meeting.name,
    goal: meeting.goal,
    status: meeting.status,
    mode: meeting.mode,
    rounds: `${meeting.budget.usedRounds}/${meeting.budget.maxRounds}`,
    quotas: `${meeting.budget.usedTokens}/${meeting.budget.maxTokens}`,
    decided, rejected, parked, open, dissent, decisions: answered,
    nextActions: actionRows.map(({ text }) => text), actionOrigins, evidenceCards: evidenceCardsWithOrigins, evidenceOrigins,
    caveats,
    totalClaims: tally.total,
    sources, sourceMap, claimSources, reviewViewpoints: reviewPositions.map(({ view: v, pass }) => ({
      id: v.id, content: v.content, by: v.nodeKey, status: storedState(v, review!),
      ...(v.dimension ? { dimension: v.dimension } : {}), ...(v.evidence?.text ? { evidence: v.evidence.text } : {}),
      ...(typeof v.utteranceId === 'string' && v.utteranceId !== '' ? { utteranceId: v.utteranceId } : {}),
      ...(pass === undefined ? {} : { reviewPass: pass }),
      ...(v.status === undefined && typeof v.endorsed === 'boolean' ? { endorsed: v.endorsed } : {}),
      ...(typeof v.quote === 'string' ? { quote: v.quote } : {}),
      ...(typeof v.rejectReason === 'string' ? { rejectReason: v.rejectReason } : {}),
    })),
    ...(review === undefined ? {} : { review: { status: review.status,
      ...(recordedPass(review.reviewPass) === undefined ? {} : { reviewPass: review.reviewPass }),
      viewpointCount: review.viewpoints.length } }),
  }
}

function mdCell(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()
}

function mdOneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function originFor(brief: DecisionBrief, id: string | undefined): BriefSource | undefined {
  return id === undefined ? undefined : brief.sources.find((source) => source.id === id)
}

function sourceNote(source: BriefSource): string {
  const meta = [source.by ?? source.nodeKey, source.round > 0 ? `会中第 ${source.round} 轮` : ''].filter(Boolean).join(' · ')
  return `${source.id}${meta ? `（${meta}）` : ''}`
}

function sourceExcerpt(source: BriefSource, indent: string): string[] {
  if (source.missing !== undefined || source.excerpt.text === '') {
    const why = source.utteranceId === '' ? '来源 ID 未记录' : source.missing === 'quote-not-found'
      ? '引文无法在本次转录中逐字核对' : source.missing === 'utterance-not-found'
      ? '本次转录中找不到该发言'
      : source.missing === 'action-not-found' ? '发言中找不到行动条目（可能为多行动作来源）'
      : source.missing === 'evidence-not-found' ? '发言中没有该证据块的逐字原文'
      : '该内容的原文位置未找到'
    return [`${indent}- 原话缺失（${why}）：${source.utteranceId === '' ? '未记录 utteranceId' : `utteranceId: ${mdOneLine(source.utteranceId)}`}；不补写引文。`]
  }
  const first = `> ${mdOneLine(source.excerpt.text)}${source.excerpt.truncated ? ' …（摘录）/（截断）' : ''}`
  const more = source.excerpt.truncated
    ? `${indent}  - 定位：[${source.excerpt.span.left}, ${source.excerpt.span.right})，查看原转录完整片段。`
    : ''
  return [`${indent}${first}`, ...(more ? [more] : []), ...(source.speakerMatches === false
    ? [`${indent}- 此来源的发言节点（${mdOneLine(source.by ?? '未记录')}）与记录者 ${mdOneLine(source.nodeKey ?? '未记录')} 不同；保留来源，不认定为节点原话。`] : [])]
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
      const claim = brief.claimSources.find((c) => c.claimId === item.claimId)
      const source = claim?.utteranceId ? `${sourceNote(claim)} · utteranceId: ${claim.utteranceId}` : `${item.claimId} · 来源未记录`
      out.push(`| ${mdCell(item.text)} | ${mdCell(source)} | ${mdCell(item.decidedBy ?? '未记录')} | ${mdCell(item.reason ?? '未记录')} |`)
    }
    out.push('')
  }
  out.push('## 未决 / 待办', '')
  if (brief.open.length === 0) out.push('（没有未裁决主张）', '')
  else {
    out.push('| 主张 | 状态 | 来源 |', '| --- | --- | --- |')
    for (const item of brief.open) {
      const claim = brief.claimSources.find((c) => c.claimId === item.claimId)
      const from = claim?.utteranceId ? `${sourceNote(claim)} · utteranceId: ${claim.utteranceId}` : `${item.claimId} · 来源未记录`
      out.push(`| ${mdCell(item.text)} | 未决 | ${mdCell(from)} |`)
    }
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
  out.push('## 分歧导航 / 评审原话', '')
  if (brief.review === undefined) out.push('- 没有评审记录，不等于没有异议或没有分歧。')
  else if (brief.dissent.length === 0) out.push('- 没有收集到评审观点，不等于没有异议或没有分歧。')
  else {
    for (const v of brief.dissent) {
      const label = v.status === 'endorsed' ? '已认定' : v.status === 'rejected' ? '已驳回'
        : v.status === 'pending' && v.endorsement !== 'not-recorded' ? '未回应'
          : v.endorsement === 'not-recorded' ? '未记录认定' : '未表态'
      const source = originFor(brief, v.source)
      const reference = source ? ` · ${sourceNote(source)}` : ''
      out.push(`- **[${label}]** ${mdOneLine(v.content)} — ${mdOneLine(v.by)}${v.dimension ? `（${mdOneLine(v.dimension)}）` : ''}${reference}${v.reviewPass === undefined ? ' · 评审轮次未记录' : ` · 评审第 ${v.reviewPass} 轮`}`)
      if (source?.excerpt.truncated) out.push(`  - 原话定位：${source.utteranceId} · [${source.excerpt.span.left}, ${source.excerpt.span.right})`)
      if (v.quote !== undefined) out.push(`  - 记录引文：${mdOneLine(v.quote)}`)
      if (v.rejectReason) out.push(`  - 驳回理由：${mdOneLine(v.rejectReason)}`)
      if (source) out.push(...sourceExcerpt(source, '  '))
      if (v.evidence) {
        const evidence = originFor(brief, v.evidenceSource)
        out.push(`  - 评审证据（${v.evidence && evidence?.evidenceKind === 'repro' ? '可复现步骤' : '论证链'}${evidence ? ` · ${evidence.id}` : ''}）：${mdOneLine(v.evidence)}`)
        if (evidence && evidence.missing === undefined) out.push(...sourceExcerpt(evidence, '    '))
      }
    }
    out.push('')
  }
  out.push('## 下一步行动', '')
  if (brief.nextActions.length === 0) out.push('（发言里没有 [下一步建议] 标记；请主持人补充负责人和完成标准）', '')
  else for (const [i, action] of brief.nextActions.entries()) {
    const origin = brief.actionOrigins[i]
    const source = origin && origin.missing === undefined ? brief.sources.find((s) => s.kind === origin.kind && s.recordId === origin.recordId) : undefined
    out.push(`- ${mdOneLine(action)}${source ? ` · ${source.id} · ${source.utteranceId}` : origin?.missing !== undefined ? ' · 原文位置缺失' : ''}`)
    if (source?.excerpt.truncated) out.push(`  - 原话定位：${source.utteranceId} · [${source.excerpt.span.left}, ${source.excerpt.span.right})`)
  }
  out.push('')
  out.push('## 证据卡', '')
  const withEvidence = brief.evidenceCards.filter((card) => !card.missingEvidence)
  const withoutEvidence = brief.evidenceCards.length - withEvidence.length
  if (brief.evidenceCards.length === 0) out.push('（没有按 [证据] 标记记录的结论；模型自述的思考路径不作为可核查凭据）', '')
  else {
    for (const card of brief.evidenceCards) {
      const origin = brief.evidenceOrigins[brief.evidenceCards.indexOf(card)]
      const source = origin && origin.missing === undefined ? brief.sources.find((s) => s.kind === origin.kind && s.recordId === origin.recordId) : undefined
      const ref = source ? ` · ${source.id} · ${source.utteranceId}` : origin?.missing ? ' · 原文位置缺失' : ''
      if (card.missingEvidence) {
        out.push(`- **${mdOneLine(card.claim)}**${ref}`, '  - 未附可核查证据（仅自述）。')
        continue
      }
        out.push(`- **${mdOneLine(card.claim)}**`, `  - 证据：${card.evidence}`)
      if (ref) out.push(`  - 来源：${ref.slice(3)}`)
      if (source?.excerpt.truncated) out.push(`  - 原话定位：${source.utteranceId} · [${source.excerpt.span.left}, ${source.excerpt.span.right})`)
      if (source) out.push(...sourceExcerpt(source, '    '))
      if (card.assumptions.length > 0) out.push(`  - 假设：${card.assumptions.join('；')}`)
      if (card.falsifiers.length > 0) out.push(`  - 可推翻条件：${card.falsifiers.join('；')}`)
    }
    out.push('')
  }
  out.push('## 原话索引', '')
  if (brief.sources.length === 0) out.push('（没有登记可定位的来源。）')
  for (const src of brief.sources) {
    out.push(`- **${src.id}** · ${src.kind} · ${mdOneLine(src.utteranceId || '未记录 utteranceId')}${src.missing === undefined ? '' : ` · 原话缺失（${src.missing}）`}`)
    out.push(...sourceExcerpt(src, '  '))
  }
  out.push('', '## 阅读边界', '')
  for (const c of brief.caveats) out.push(`- ${c}`)
  if (brief.caveats.length === 0) out.push('- 无额外提醒')
  out.push('', '---', '_本报告只整理账本/决策卡/评审中已记录的事实；模型自述的思考路径不等于可验证证据。_')
  return out.join('\n')
}
