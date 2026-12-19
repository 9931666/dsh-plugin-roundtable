/**
 * 账本的裁决语义：把人的选择翻译成一条主张的去向。
 *
 * ## 为什么需要这一层
 *
 * 用户拍板的形态有三种，而账本要的是同一种东西：
 *   1. **决策卡**：用户点了一个选项（`roundtable_request_decision` 的返回值）；
 *   2. **多选卡**：用户勾了「哪几条是真的」（`multi_select`，答案以 ` · ` 拼接）；
 *   3. **自由文本**：用户直接回了一句「这条驳掉，那条先搁置」。
 *
 * 三种形态都不保证机器可读，所以这里提供**确定性判定**：先按选项字面匹配，
 * 再按关键词判断。**判断不出来就不猜** —— 返回 `undefined`，由调用方要求
 * 用户明确，绝不能把"没听懂"当成"采纳"（那会让账本说谎）。
 *
 * @module dsh-plugin-roundtable/claim-verdict
 */

import type { ClaimAdjudicator, MeetingClaim } from './types.ts'

/** 从一段人类文本里判出的去向（不含裁决者）。 */
export interface VerdictGuess {
  status: Exclude<MeetingClaim['status'], 'open'>
  /** 判定命中的关键词，用于向用户解释"我为什么这么记"。 */
  matched: string
}

/**
 * 关键词表。顺序即优先级：**先判否决类**。
 *
 * 为什么否决优先：中文里"不采纳""不要这个"往往同时含"采纳"两个字，
 * 先匹配正向词会把否定的意思读成肯定 —— 这是这类判定的经典翻车点。
 *
 * 为什么正向词表这么短：`可以`、`还行`、`看看` 这类含糊词**故意不收**。
 * 账本记的是人的决定，宁可返回 undefined 让主持人回头问一句，
 * 也不能把"再看看"读成"采纳"。
 */
const NEGATIVE_WORDS: readonly string[] = ['驳回', '否决', '不采纳', '不同意', '不做', '拒绝', '算了', '放弃']
const PARKED_WORDS: readonly string[] = ['搁置', '暂缓', '以后再说', '待定', '先放着', '缓一缓', '后续再议']
const POSITIVE_WORDS: readonly string[] = ['采纳', '接受', '同意', '认可', '通过', '照这个来']

/**
 * 从一段人类答复里猜出去向。
 *
 * 返回值里的 `matched` 必须能回显给用户 —— 账本记的是**人的决定**，
 * 机器只是抄写；抄错了要让人一眼看出来。
 */
export function guessVerdict(text: string): VerdictGuess | undefined {
  const value = text.trim()
  if (value === '') return undefined
  for (const word of NEGATIVE_WORDS) {
    if (value.includes(word)) return { status: 'rejected', matched: word }
  }
  for (const word of PARKED_WORDS) {
    if (value.includes(word)) return { status: 'parked', matched: word }
  }
  for (const word of POSITIVE_WORDS) {
    if (value.includes(word)) return { status: 'accepted', matched: word }
  }
  return undefined
}

/**
 * 去掉标点与空白，只留实义字符。
 *
 * 用处：主张原文里第 10 个字很可能正好是一个逗号（"缓存层应当拆成两级，否则…"），
 * 而选项文案往往不带那个逗号（"缓存层应当拆成两级：走方案 A"）。按含标点的
 * 前缀去比会**系统性错位**，这不是边角情况，而是最常见的情形。
 */
function bareChars(text: string): string {
  return text.replace(/[\s，,。.；;：:、!！?？"“”‘’()（）[\]【】]/gu, '')
}

/**
 * 前缀匹配门槛：**8 个实义字**。
 *
 * 门槛定高会系统性错位 —— 主张原文第 9 个字常常正是逗号
 * （"缓存层应当拆成两级**，**否则…"），去掉标点后第 9 个字是别的实义字，
 * 而选项文案在这一刀上就断开了（"缓存层应当拆成两级**：**走方案 A"）。
 * 两条 9 字的短语足以判定"说的是同一件事"，再长反而是脆的。
 */
const COVER_PREFIX_CHARS = 8

/**
 * 判断一条决策卡的回答是否覆盖某条主张。
 *
 * 规则（宽松，但**只在用户确实表了态时才用**）：
 *   - 回答里出现了主张 id 的字面 → 命中；
 *   - 回答/选项**引用了**这条主张（按去标点后的前 {@link COVER_PREFIX_CHARS} 个实义字比较）→ 命中；
 *   - 单选卡且该卡 `claimIds` 恰好只有这一条 → 命中（用户只有这一件事可表态）。
 *
 * 刻意**不做**语义相似度匹配：那是猜，而账本不允许猜。
 */
export function answerCoversClaim(
  answer: string,
  option: string | undefined,
  claim: MeetingClaim,
  claimIdsOfCard: readonly string[],
  allowSingleClaimShortcut = true,
): boolean {
  const text = `${answer} ${option ?? ''}`
  if (text.includes(claim.id)) return true
  const head = Array.from(bareChars(claim.text)).slice(0, COVER_PREFIX_CHARS).join('')
  if (head !== '' && bareChars(text).includes(head)) return true
  return allowSingleClaimShortcut && claimIdsOfCard.length === 1 && claimIdsOfCard[0] === claim.id
}

/** 判决的最终形态（写入 claims.jsonl 的那部分）。 */
export interface Adjudication {
  claimId: string
  status: Exclude<MeetingClaim['status'], 'open'>
  adjudgedBy: ClaimAdjudicator
  reason?: string
}

/**
 * 决策卡结算：把一张卡上的主张全部结清。
 *
 * 关键约束：**用户没表过态的主张保持 `open`**。一张卡被回答，不等于卡上
 * 每条主张都被裁决了 —— 用户可能只回应了其中一条。把其余的一并记成
 * "采纳"是最常见、也最有害的自动化错误。
 */
export function settleDecisionCard(input: {
  answer: string
  chosen: string
  customAnswer?: string
  /** 多选卡单独勾选的选项文本；用于逐条主张分别判断，不得合并成一句再猜。 */
  selected?: readonly string[]
  claims: readonly MeetingClaim[]
  claimIds: readonly string[]
}): Adjudication[] {
  const { answer, chosen, customAnswer, claims, claimIds } = input
  const option = customAnswer !== undefined && customAnswer !== '' ? customAnswer : chosen
  // 多选答案是一个数组，可能同时包含 "采纳 A" 与 "驳回 B"。此前把整段
  // 拼成一个字符串再猜，否定词会吞掉所有主张。现在优先逐选项判定：只有明确
  // 指向当前主张的那个选项，才能决定它的去向。
  const choices = (input.selected ?? []).map((item) => item.trim()).filter((item) => item !== '')
  const out: Adjudication[] = []
  for (const claim of claims) {
    if (claim.status !== 'open') continue
    if (!claimIds.includes(claim.id)) continue
    let verdictText: string | undefined
    let matchedOption: string | undefined
    if (choices.length > 0) {
      // 逐条匹配“哪一个被勾选的选项在说这条主张”。多选逐项匹配禁用单选
      // 整卡命中特例，否则一个无指向的选项会被当成所有主张都覆盖。
      const hits: { choice: string; guess: VerdictGuess }[] = []
      for (const choice of choices) {
        if (!answerCoversClaim(choice, undefined, claim, claimIds, false)) continue
        const guess = guessVerdict(choice)
        if (guess === undefined) continue
        hits.push({ choice, guess })
      }
      // 同一主张被勾选了两个不同去向，或两个选项给出不同判断 —— 有歧义，
      // 宁可留 open 等主持人重问，也不取第一个猜。
      if (hits.length !== 1) continue
      verdictText = hits[0]!.choice
      matchedOption = hits[0]!.choice
    } else {
      if (!answerCoversClaim(answer, option, claim, claimIds)) continue
      verdictText = `${chosen} ${customAnswer ?? ''}`
    }
    const guess = guessVerdict(verdictText)
    if (guess === undefined) continue
    out.push({
      claimId: claim.id,
      status: guess.status,
      // 用户拍了板 —— 这条永远是 user，不是 captain。账本要能回答"谁定的"。
      adjudgedBy: 'user',
      reason: `${guess.matched}：${matchedOption ?? answer}`.slice(0, 200),
    })
  }
  return out
}
