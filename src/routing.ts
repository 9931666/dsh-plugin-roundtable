/**
 * 会议内的通信路由：拓扑图上的有向边必须同时是实际的通信约束。
 *
 * 系统通道始终存在（主持人与专家之间、专家向汇聚网关汇报），不依赖用户
 * 画线；否则专家连任务都收不到。专家之间的直达通道由显式边授予：
 *   - forward：只允许 from → to；
 *   - bidirectional：允许两个方向；
 * 且只在 egalitarian（专家可平级讨论）模式生效；orchestrated / redteam
 * 仍由主持人中转。
 */

import type { Meeting } from './types.ts'
import { CAPTAIN_KEY, AGGREGATOR_KEY } from './types.ts'

function nodeKeyOf(meeting: Meeting, agentId: string): string | undefined {
  if (meeting.captainSessionId === agentId) return CAPTAIN_KEY
  const node = meeting.nodes.find((candidate) => candidate.id === agentId && candidate.status !== 'removed')
  return node?.key
}

/** 从调用者会话 id 解析出路由身份（主持人 / 存活节点 key）。 */
export function routeIdentityOf(meeting: Meeting, agentId: string): string | undefined {
  return nodeKeyOf(meeting, agentId)
}

/**
 * 判断一位参与者能否向另一参与者发送有方向的消息。
 * 返回 undefined 表示允许，否则返回可读的拒绝原因。
 */
export function routeDenial(meeting: Meeting, from: string, to: string): string | undefined {
  if (from === to) return '消息不能发给自己'
  // 系统通道：主持人与专家之间的布置/汇报始终可用；汇聚网关是只读汇总端。
  if (from === CAPTAIN_KEY || to === CAPTAIN_KEY || to === AGGREGATOR_KEY) return undefined
  if (from === AGGREGATOR_KEY) return '汇聚网关只接收发言，不能主动发送消息'
  if (meeting.mode !== 'egalitarian') {
    return '当前模式由主持人中转：专家之间不能直接发送消息；请用 roundtable_speak 汇报，由主持人转达'
  }
  const edges = meeting.edges.filter((edge) => edge.direction === 'bidirectional'
    ? (edge.from === from && edge.to === to) || (edge.from === to && edge.to === from)
    : edge.from === from && edge.to === to)
  if (edges.length === 0) {
    return `没有从 "${from}" 到 "${to}" 的通道；请让主持人先用 roundtable_connect 连线（forward 为单向、bidirectional 可对答）`
  }
  return undefined
}
