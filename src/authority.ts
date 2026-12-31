/**
 * 账本权限：工具参数不能自证“这是用户裁决”。
 *
 * - 只有会议主持人能记录主持人裁决；
 * - 用户裁决只能来自真实决策卡回答的结算（由 tools 的 request_decision 路径
 *   写入），任何模型调用都不能通过参数字段把结论署名为用户。
 */

import type { Meeting } from './types.ts'
import { CAPTAIN_KEY } from './types.ts'

export type AuthorityRefusal = string | undefined

/** 一位会话在会议中的身份；undefined 表示非参与者。 */
export function authorityOf(meeting: Meeting, agentId: string): { kind: 'captain' } | { kind: 'node'; key: string } | undefined {
  if (meeting.captainSessionId === agentId) return { kind: 'captain' }
  const node = meeting.nodes.find((candidate) => candidate.id === agentId && candidate.status !== 'removed')
  return node === undefined ? undefined : { kind: 'node', key: node.key }
}

/**
 * 校验 roundtable_adjudicate 的调用。不通过就给出可读原因；通过返回 undefined。
 * `rawArgs` 是模型传入的完整参数，用于拒绝旧客户端仍传 adjudged_by 的情况。
 */
export function adjudicationRefusal(
  meeting: Meeting,
  agentId: string,
  rawArgs: Record<string, unknown>,
): AuthorityRefusal {
  const authority = authorityOf(meeting, agentId)
  if (authority === undefined) return `you are not a participant in meeting "${meeting.name}"`
  if (authority.kind !== 'captain') {
    return `only the captain may adjudicate claims; expert "${authority.key}" should raise roundtable_claim instead`
  }
  if (rawArgs.adjudged_by !== undefined) {
    return 'adjudged_by is not accepted: this tool records only captain verdicts; user verdicts come exclusively from a real decision-card answer'
  }
  return undefined
}

/** 仅用于文案/测试：判断一个裁决者是否只能是主持人的账本写入。 */
export function isCaptainKey(key: string): boolean {
  return key === CAPTAIN_KEY
}
