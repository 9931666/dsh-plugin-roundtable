/**
 * 证据卡：把“思考路径”里最容易混淆的两样东西分开 ——
 * 模型自述的过程（reasoning）与可核查的凭据（evidence）。
 *
 * 提取规则刻意保守：只取显式 [证据] 段；没有标记时不从正文猜，避免把
 * 普通议论包装成“证据”。字段用简单行前缀，不引入新的结构化协议负担。
 */

export interface EvidenceCard {
  /** 主张/结论所属的发言 id。 */
  utteranceId?: string
  /** 主张原文（核心产出首条或整段）。 */
  claim: string
  /** 可核查凭据：文件:行号、复现步骤、论证链等。 */
  evidence: string
  /** 这条结论成立依赖的关键假设。 */
  assumptions: string[]
  /** 什么新证据会推翻它。 */
  falsifiers: string[]
  /** 是否缺少可核查证据（仅存在自述）。 */
  missingEvidence: boolean
}

const EVIDENCE_RE = /\[证据\]\s*([\s\S]*?)(?=\n\s*\[|$)/u
const ASSUMPTION_RE = /\[(?:假设|前提)\]\s*([\s\S]*?)(?=\n\s*\[|$)/u
const FALSIFIER_RE = /\[(?:反证|推翻条件|什么会推翻)\]\s*([\s\S]*?)(?=\n\s*\[|$)/u
const CORE_RE = /\[核心产出\]\s*([\s\S]*?)(?=\n\s*\[|$)/u

function listOf(body: string | undefined): string[] {
  if (body === undefined) return []
  const out: string[] = []
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.replace(/^\s*[-*•]\s*/, '').trim()
    if (line === '') continue
    out.push(line)
    if (out.length >= 6) break
  }
  return out
}

/** Extract one conservative evidence card from one utterance's content. */
export function parseEvidenceCard(content: string, utteranceId = ''): EvidenceCard | undefined {
  const text = content ?? ''
  const core = CORE_RE.exec(text)?.[1]?.trim() ?? ''
  const evidence = EVIDENCE_RE.exec(text)?.[1]?.trim() ?? ''
  if (core === '' && evidence === '') return undefined
  return {
    ...(utteranceId === '' ? {} : { utteranceId }),
    claim: core,
    evidence,
    assumptions: listOf(ASSUMPTION_RE.exec(text)?.[1]),
    falsifiers: listOf(FALSIFIER_RE.exec(text)?.[1]),
    missingEvidence: evidence === '',
  }
}

/** Evidence cards for all utterances that explicitly use the evidence markers. */
export function collectEvidenceCards(
  utterances: readonly { id: string; content: string; kind?: string }[],
): EvidenceCard[] {
  const out: EvidenceCard[] = []
  for (const utterance of utterances) {
    // 只认正式发言与代理思考；auto-capture 不是按协议写的，不能拼出证据卡。
    if (utterance.kind !== undefined && utterance.kind !== 'speech' && utterance.kind !== 'proxy-thinking') continue
    const card = parseEvidenceCard(utterance.content, utterance.id)
    if (card !== undefined) out.push(card)
  }
  return out
}
