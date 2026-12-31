/**
 * 决策账本：把 `[核心产出]` 变成**可裁决的主张**。
 *
 * ## 一句话
 *
 * 专家的产出格式本来就是结构化协议（`[核心产出]` 是网关抓取的固定片段），
 * 但此前它只被用来**压缩上下文**。本模块把同一份协议**再读一遍**，
 * 拆成一条条带 id 的主张，交给 `adjudicate` 记录去向 —— 会议结束时就能
 * 导出「主张 → 裁决 → 裁决者 → 依据」的表。
 *
 * ## 为什么要确定性地本地拆，而不是调 LLM 拆
 *
 * 1. **零 token**：会议全程每轮都要读，任何 LLM 调用都会把成本乘进轮数；
 * 2. **可解释**：每条主张都能反查到来源发言的原文（`utteranceId`），
 *    一旦被质疑，能立刻给出它从哪一行来的；
 * 3. **不会编造**：LLM 拆分最容易的失败是"把没说过的话总结成一条主张"，
 *    而账本的全部价值建立在"每条主张都真的有人说过"之上。
 *
 * 拆不准的部分由人兜底：主持人可以用 `claim` 工具显式登记，账本不丢。
 *
 * ## 拆法（按优先级）
 *
 * 1. 找 `[核心产出]` 段（网关抓取的就是这一段）；
 * 2. 段内按 `-` / `*` / `1.` 列表项切分；没有列表项就按句号级切分，取结论句；
 * 3. 纯客套、纯过程叙述（"我先看一下""已完成"）直接丢弃；
 * 4. 每条压成一句话（≤ 一个阈值字符），超过就截断并保留省略号。
 *
 * @module dsh-plugin-roundtable/claims
 */

import type { ClaimKind, MeetingClaim } from './types.ts'

/** 一条主张文本的上限：账本是给人读的表，不是第二份 transcript。 */
export const CLAIM_TEXT_LIMIT = 160

/** 一次发言最多拆出的主张数：防止一位专家刷屏把账本撑爆。 */
export const CLAIMS_PER_UTTERANCE = 6

/**
 * 丢弃阈值：短于此长度的条目几乎一定是连接词或残留，不是主张。
 *
 * **8 而不是 10**：`"接口增加鉴权"` 是 6 字，`"接口缺少鉴权校验"` 是 8 字 ——
 * 中文一条完整的最小主张很短，阈值定太高会把真实结论（尤其是安全类短句）
 * 整批误杀，而账本**漏一条**比多一条连接词严重得多。
 */
const MIN_CLAIM_CHARS = 6

/**
 * 无信息量的过程叙述 / 客套。**命中即丢弃整条**。
 *
 * 这里刻意用"整条匹配 + 允许尾部标点"，而不是"包含"：一句真正的结论
 * 里完全可能出现"已确认"三个字（"已确认的瓶颈是 N+1 查询"），
 * 用包含匹配会把它误杀。
 */
const NOISE_PATTERNS: readonly RegExp[] = [
  /^(好的|收到|明白|了解|没问题|可以|同意|谢谢|辛苦)[，,。.!！~～\s]*$/u,
  // 「收到，我明白了」：开头是应答词、且整句不含任何结论性内容
  /^(好的|收到|明白|了解|没问题|可以|同意)[，,]?[^。；]{0,6}$/u,
  // 「我先看一下…」：主语是"我"、动词是"看看/查查"、且后面没有结论 —— 纯过程叙述
  /^(我先|我先去|接下来我|下面我|现在我来?)[^。]{0,24}?(看一下|读一下|查一下|确认一下|分析一下)[^。]{0,10}$/u,
  /^(已|已经)?(完成|处理完毕|搞定)[了。.!！\s]*$/u,
  /^(暂无|无|没有|n\/a|N\/A|无内容)[。.]?$/u,
  /^[\[（(]?(当前状态|下一步建议)[\]）)]?/u,
]

/** 句末标点：按句子兜底切分时用。 */
const SENTENCE_END = /[。！？!?；;]+/u

/** 列表项前缀（`-` `*` `•` `1.` `1、` `(1)`）。 */
const LIST_PREFIX = /^\s*(?:[-*•·]|\(?\d{1,2}[.)、）]|[一二三四五六七八九十][、.])\s*/u

/** 归一化空白：主张要能放进一张表，不能带换行。 */
function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** 是否值得作为一条主张保留。 */
export function isSubstantiveClaim(text: string): boolean {
  const value = normalize(text)
  if (value.length < MIN_CLAIM_CHARS) return false
  return !NOISE_PATTERNS.some((pattern) => pattern.test(value))
}

/** 压到 {@link CLAIM_TEXT_LIMIT} 以内，按字符而非字节切（中文安全）。 */
export function clampClaimText(text: string): string {
  const value = normalize(text)
  if (value.length <= CLAIM_TEXT_LIMIT) return value
  return `${value.slice(0, CLAIM_TEXT_LIMIT - 1)}…`
}

/**
 * 抽取 `[核心产出]` 段；没有该标记时返回 undefined。
 *
 * 与 `aggregator.extractCore` 的区别：那个函数要**兜底**（找不到就整段压缩），
 * 因为它服务于"必须给出点东西"的摘要；这里必须**严格**，因为账本宁可少一条，
 * 也不能把 `[当前状态]` 的过程叙述当成结论收进去。
 */
export function coreSectionOf(content: string): string | undefined {
  const match = /\[核心产出\]\s*([\s\S]*?)(?=\n\s*\[|$)/u.exec(content)
  const core = match?.[1]?.trim()
  return core === undefined || core === '' ? undefined : core
}

/**
 * 去掉句末标点（只削尾部的 `。.；;，,`，不动句中）。
 *
 * 为什么必须做：`"缓存拆两级"` 与 `"缓存拆两级。"` 是同一条主张，
 * 而按"前 24 字去重"时结尾标点会让它们**进不同的桶**——
 * 账本里就会出现两条一模一样的话，读者会以为是两件事。
 */
function trimTrailingPunctuation(text: string): string {
  return text.replace(/[。.；;，,\s]+$/u, '')
}

/**
 * 把一段 `[核心产出]` 拆成候选主张文本（已过滤、已压缩、已去重）。
 *
 * 顺序：先按列表项切；如果没有列表项（一段连续散文），退回按句切。
 * **不混用两种策略** —— 混用会把"列表里的一条"再按句切碎，一条主张变三条。
 */
export function splitClaimTexts(core: string): string[] {
  const lines = core.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '')
  const bullets = lines.filter((line) => LIST_PREFIX.test(line))
  let candidates: string[]
  if (bullets.length > 0) {
    candidates = bullets.map((line) => normalize(line.replace(LIST_PREFIX, '')))
  } else {
    const joined = normalize(core)
    candidates = joined.split(SENTENCE_END).map((part) => normalize(part)).filter((part) => part !== '')
  }

  const out: string[] = []
  const seen = new Set<string>()
  for (const candidate of candidates) {
    // 先削尾标点再判长度：`"接口缺少鉴权校验。"` 折行后不该因为标点占位被区别对待。
    const trimmed = trimTrailingPunctuation(candidate)
    if (!isSubstantiveClaim(trimmed)) continue
    const text = clampClaimText(trimmed)
    // 去重按"归一化后的前 24 字"：同一主张被专家换个标点重说一遍不该记两条。
    const key = text.slice(0, 24)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(text)
    if (out.length >= CLAIMS_PER_UTTERANCE) break
  }
  return out
}

/**
 * 归类一条主张。
 *
 * 判据是**陈述的语法形状**，不是内容语义 —— 语义判断交给模型在登记时显式指定。
 * 这里只做"没有显式指定时的合理默认"，并且默认值刻意选 `proposal`（最常见的形态）。
 */
export function classifyClaim(text: string): ClaimKind {
  if (/[？?]\s*$/u.test(text) || /^(是否|要不要|能不能|该不该|何时|为什么)/u.test(text)) return 'question'
  if (/(风险|隐患|漏洞|可能(会)?(导致|造成)|缺少|缺失|不可用|失败|崩溃|泄漏|越权|不一致)/u.test(text)) return 'risk'
  return 'proposal'
}

/**
 * 从一条发言派生主张（纯函数，无 IO）。
 *
 * `utteranceId` 必须由调用方给（transcript 行 id），因为主张 id 要与它绑定：
 * 账本里每一条都要能反查原文，这是"不会编造"的工程保证。
 */
export function deriveClaims(
  utterance: { id: string; nodeKey: string; round: number; content: string; ts: number },
): MeetingClaim[] {
  const core = coreSectionOf(utterance.content)
  if (core === undefined) return []
  const texts = splitClaimTexts(core)
  return texts.map((text, index) => ({
    id: `${utterance.id}#${index + 1}`,
    utteranceId: utterance.id,
    by: utterance.nodeKey,
    round: utterance.round,
    text,
    kind: classifyClaim(text),
    status: 'open' as const,
    ts: utterance.ts,
  }))
}

/** 裁决去向的中文标签（导出与界面共用，避免两处各写一份）。 */
export const CLAIM_STATUS_LABEL: Readonly<Record<MeetingClaim['status'], string>> = {
  open: '未裁决',
  accepted: '采纳',
  rejected: '驳回',
  parked: '搁置',
}

/** 裁决者的中文标签。 */
export const CLAIM_ADJUDICATOR_LABEL: Readonly<Record<NonNullable<MeetingClaim['adjudgedBy']>, string>> = {
  user: '用户',
  captain: '主持人',
  host: '系统',
}

/** 归类的中文标签。 */
export const CLAIM_KIND_LABEL: Readonly<Record<ClaimKind, string>> = {
  proposal: '主张',
  risk: '风险',
  question: '待澄清',
}

/** 账本统计。 */
export interface ClaimTally {
  total: number
  open: number
  accepted: number
  rejected: number
  parked: number
}

/** 统计一张账本。`open` 就是「未裁决」数 —— 它是这张表最该被看见的数字。 */
export function tallyClaims(claims: readonly MeetingClaim[]): ClaimTally {
  const tally: ClaimTally = { total: claims.length, open: 0, accepted: 0, rejected: 0, parked: 0 }
  for (const claim of claims) tally[claim.status] += 1
  return tally
}

/** 一句话总结账本（给 `roundtable_status` 与导出头部用）。 */
export function summarizeTally(tally: ClaimTally): string {
  if (tally.total === 0) return '账本为空（本次会议没有登记任何主张）'
  const decided = tally.accepted + tally.rejected + tally.parked
  const head = `共 ${tally.total} 条主张，已裁决 ${decided} 条`
  if (tally.open === 0) return `${head}（全部有去向）`
  return `${head}，**${tally.open} 条未裁决**`
}

/** Markdown 转义：主张文本来自模型，可能包含 `|`，会把表格撑坏。 */
function cell(text: string): string {
  return normalize(text).replace(/\|/gu, '\\|')
}

/**
 * 渲染决策账本表格（Markdown）。
 *
 * **未裁决的排在最前面**，而不是按时间排：一张账本如果按时间排，读者会
 * 从第一条读到第 N 条才发现"有 7 条没人管"；把缺口放在第一屏是在帮人
 * 面对它 —— 这是这个功能的设计意图，不是排版偏好。
 */
export function renderClaimLedger(claims: readonly MeetingClaim[], options: { emptyHint?: string } = {}): string {
  if (claims.length === 0) {
    return options.emptyHint ?? '_本次会议没有登记任何主张。_'
  }
  const order: readonly MeetingClaim['status'][] = ['open', 'accepted', 'rejected', 'parked']
  const sorted = [...claims].sort((a, b) => {
    const byStatus = order.indexOf(a.status) - order.indexOf(b.status)
    if (byStatus !== 0) return byStatus
    return a.round - b.round || a.id.localeCompare(b.id)
  })
  const tally = tallyClaims(claims)
  const lines = [
    `**决策账本** — ${summarizeTally(tally)}`,
    '',
    '| 主张 id | 提出者 | 轮 | 归类 | 主张 | 去向 | 裁决者 | 依据 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ]
  for (const claim of sorted) {
    const status = claim.status === 'open' ? '**未裁决**' : CLAIM_STATUS_LABEL[claim.status]
    const adjudicator = claim.adjudgedBy === undefined ? '' : CLAIM_ADJUDICATOR_LABEL[claim.adjudgedBy]
    lines.push(
      `| ${cell(claim.id)} | ${cell(claim.by)} | R${claim.round} | ${CLAIM_KIND_LABEL[claim.kind]} `
      + `| ${cell(claim.text)} | ${status} | ${cell(adjudicator)} | ${cell(claim.reason ?? '')} |`,
    )
  }
  if (tally.open > 0) {
    lines.push('', `> ⚠️ 仍有 ${tally.open} 条主张**没有任何去向**。这是本次会议的缺口，不是留白。`)
  }
  return lines.join('\n')
}
