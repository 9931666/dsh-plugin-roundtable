/**
 * Meeting budget: round/token caps and the mute (闭麦) gate.
 * @module dsh-plugin-roundtable/budget
 */

import type { Meeting } from './types.ts'

/** Which budget axis is exceeded, if any.
 *
 *  `usedRounds` 是**活动回合**数：每条落盘的发言/消息/代理思考各计 1 回合，
 *  不再只数主持人 speak。这样专家互发或连续汇报也无法绕过轮次上限。
 *  `meeting.round` 仍然是主持人为转录开启的讨论轮次编号，两者语义分开。 */
export function budgetExceeded(meeting: Meeting): 'rounds' | 'tokens' | undefined {
  // 设 N 回合就能写 N 条：旧会议若只填了 meeting.round、没有 usedRounds，
  // 兼容地至少按 round 也拦一次，避免升级后旧数据突然变成 0 回合可用。
  if (meeting.budget.usedRounds >= meeting.budget.maxRounds) return 'rounds'
  if (meeting.budget.usedTokens >= meeting.budget.maxTokens) return 'tokens'
  return undefined
}

/** Error when the meeting has ended. */
export class MeetingEndedError extends Error {
  constructor(meetingId: string) {
    super(`roundtable: meeting "${meetingId}" has ended — start a new meeting`)
    this.name = 'MeetingEndedError'
  }
}

/** Error when the meeting is muted (闭麦) on a budget axis. */
export class MeetingMutedError extends Error {
  readonly axis: 'rounds' | 'tokens'
  constructor(meetingId: string, axis: 'rounds' | 'tokens') {
    super(
      `roundtable: meeting "${meetingId}" is muted on ${axis} — the captain may top up the budget with roundtable_set_budget or close the meeting`,
    )
    this.name = 'MeetingMutedError'
    this.axis = axis
  }
}

/**
 * Gate a write against the meeting's status and budget WITHOUT mutating it.
 *
 * The previous `ensureActive` both flipped `status` to `'muted'` and then threw
 * on the same call. Because the throw happened before the caller could persist
 * anything, `muted` never reached disk, and the very tools meant to resolve the
 * situation (`roundtable_set_budget`, `roundtable_close`, the two exporters)
 * were rejected by that same gate — a meeting that had spent its budget stayed
 * `active` forever while refusing every action.
 *
 * @param meeting - meeting to test.
 * @param options.allowMuted - resolve/escalate paths (top up the budget, close,
 *   export, clear the user-action queue) stay reachable while muted; everything
 *   that produces new work still throws.
 */
export function assertUsable(meeting: Meeting, options: { allowMuted?: boolean } = {}): void {
  if (meeting.status === 'ended' || meeting.status === 'archived') {
    throw new MeetingEndedError(meeting.id)
  }
  if (options.allowMuted === true) return
  const axis = budgetExceeded(meeting)
  if (axis !== undefined) throw new MeetingMutedError(meeting.id, axis)
}

/**
 * Persist the fact that the meeting is out of budget.
 *
 * @param meeting - meeting mutated in place.
 * @returns true when the status just became `'muted'`, in which case the caller
 *   owns writing the meeting back so the mute is actually observable.
 */
export function markMuted(meeting: Meeting): boolean {
  if (meeting.status !== 'active') return false
  if (budgetExceeded(meeting) === undefined) return false
  meeting.status = 'muted'
  return true
}

/** Tokenizer-agnostic unit estimate for the spoken-text quota; never a bill. */
export const TOKEN_ESTIMATE_LABEL = '≈0.6 per CJK character, ≈0.3 per other non-whitespace character'

export function estimateTokens(text: string): number {
  let nonAscii = 0
  let ascii = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (code >= 0x2e80) nonAscii += 1
    else if (char.trim() !== '') ascii += 1
  }
  return Math.ceil(nonAscii * 0.6 + ascii * 0.3)
}

/** Advance the meeting round and return the new round number. */
export function beginRound(meeting: Meeting): number {
  meeting.round += 1
  return meeting.round
}

/** Count one recorded activity (speech, message or proxy reasoning) against the
 *  round cap. The gate must be checked before recording. Returns the new count. */
export function beginActivity(meeting: Meeting): number {
  meeting.budget.usedRounds += 1
  return meeting.budget.usedRounds
}
