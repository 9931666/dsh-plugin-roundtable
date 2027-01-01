/**
 * 工具库策略与提示词（rc.21 M2，v2 §2.2.4）。
 *
 * - 每次会议/节点加入时，把「谁可以用哪些工具」写进一个进程内注册表；
 * - `ctx.tools.guard` 用注册表做**同步**准入（未选中的工具直接拒绝）；
 * - 主持人提示由动态 system-prompt 段读取注册表；专家 persona 在启动时
 *   按同一规则生成工具清单；
 * - 工具调用本体（`roundtable_tool_call`）仍会在会议锁外重新读盘校验一次，
 *   形成“guard + 自身校验”的双保险。
 *
 * 提示词只列本场可用工具的名称/介绍/参数摘要；禁用工具库或没有选中工具时
 * 返回空串，不增加任何 token 开销。
 *
 * @module dsh-plugin-roundtable/tool-policy
 */

import type { ToolGuard } from '@deepseek-ai/dsh-tools'
import type { Meeting } from './types.ts'
import { ACTIVE_NODE_STATUSES } from './types.ts'
import type { ToolManifest } from './tool-library.ts'
import { toolAvailableInWorkspace } from './tool-library.ts'

/** 一个调用者在本场会议里可用的工具集合。 */
export interface ToolActorPolicy {
  agentId: string
  /** null = 主持人。 */
  nodeKey: string | null
  isCaptain: boolean
  toolsEnabled: boolean
  allowed: ReadonlySet<string>
}

export interface ToolMeetingPolicy {
  meetingId: string
  workspace: string
  toolsEnabled: boolean
  /** M5：本场是否开启「路由偏好」（默认关；单场高级开关可覆盖）。 */
  routingEnabled: boolean
  actors: Map<string, ToolActorPolicy>
  prompts: Map<string, string>
}

function normalizeIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (id === '' || out.includes(id)) continue
    out.push(id)
  }
  return out
}

/** 计算某位参与者在当前草案下可用的工具 id（已按工作区可用性过滤）。 */
export function allowedToolIdsFor(
  meeting: Meeting,
  actor: { isCaptain: boolean; nodeKey?: string | null },
  manifests: readonly ToolManifest[],
  workspace?: string,
): string[] {
  const config = meeting.advanced?.tools
  if (config?.enabled !== true) return []
  const override = actor.isCaptain
    ? undefined
    : (actor.nodeKey === null || actor.nodeKey === undefined ? undefined : config.perExpert?.[actor.nodeKey])
  const selected = normalizeIds(Array.isArray(override) ? override : config.selectedIds)
  const available = new Map<string, ToolManifest>()
  for (const manifest of manifests) {
    if (workspace !== undefined && !toolAvailableInWorkspace(manifest, workspace)) continue
    available.set(manifest.id, manifest)
  }
  return selected.filter((id) => available.has(id))
}

/** 参数摘要：`city:string（必填）、days:integer`，最多列出 6 项。 */
export function summarizeParameters(parameters: unknown): string {
  const record = parameters !== null && typeof parameters === 'object' && !Array.isArray(parameters)
    ? parameters as Record<string, unknown>
    : {}
  const properties = record.properties !== null && typeof record.properties === 'object' && !Array.isArray(record.properties)
    ? record.properties as Record<string, unknown>
    : {}
  const required = Array.isArray(record.required) ? record.required.filter((item): item is string => typeof item === 'string') : []
  const keys = Object.keys(properties)
  if (keys.length === 0) return '无参数'
  const parts: string[] = []
  for (const key of keys.slice(0, 6)) {
    const schema = properties[key] !== null && typeof properties[key] === 'object' && !Array.isArray(properties[key])
      ? properties[key] as Record<string, unknown>
      : {}
    const type = typeof schema.type === 'string' ? schema.type : 'any'
    const description = typeof schema.description === 'string' ? schema.description.trim().replace(/\s+/g, ' ') : ''
    const requiredMark = required.includes(key) ? '（必填）' : ''
    parts.push(`${key}:${type}${requiredMark}${description === '' ? '' : ` — ${description.slice(0, 40)}`}`)
  }
  if (keys.length > 6) parts.push(`…另有 ${keys.length - 6} 项`)
  return parts.join('、')
}

/**
 * 生成某位参与者的工具清单提示。只列本场启用且可用（manifest 存在、工作区允许）
 * 的工具；没有可列工具时返回空串。
 */
export function buildToolsPrompt(
  meeting: Meeting,
  actor: { isCaptain: boolean; nodeKey?: string | null },
  manifests: readonly ToolManifest[],
  workspace?: string,
): string {
  const ids = allowedToolIdsFor(meeting, actor, manifests, workspace)
  if (ids.length === 0) return ''
  const byId = new Map(manifests.map((manifest) => [manifest.id, manifest]))
  const lines: string[] = ['本场可用适配器工具（用 roundtable_tool_call 调用；name=工具 id，arguments=参数对象）：']
  const MAX_CHARS = 2000
  let length = lines[0]?.length ?? 0
  let listed = 0
  for (const id of ids) {
    const manifest = byId.get(id)
    if (manifest === undefined) continue
    const label = manifest.name.trim() === '' ? id : manifest.name.trim()
    const description = manifest.description.replace(/\s+/g, ' ').trim().slice(0, 160)
    const line = `- \`${id}\`（${label}）：${description}。参数：${summarizeParameters(manifest.parameters)}`
    if (listed > 0 && length + line.length + 1 > MAX_CHARS) break
    lines.push(line)
    length += line.length + 1
    listed += 1
  }
  if (listed < ids.length) {
    lines.push(`（另有 ${ids.length - listed} 个工具未列出；调用前先向主持人确认工具 id）`)
  }
  return lines.join('\n')
}

/** 进程内策略注册表：guard 与主持人动态提示读取同一份数据。 */
export class ToolPolicyRegistry {
  private readonly meetings = new Map<string, ToolMeetingPolicy>()
  private readonly agents = new Map<string, { meetingId: string; workspace: string; actor: ToolActorPolicy }>()

  private keyOf(meetingId: string, workspace: string): string {
    return `${workspace}\u0000${meetingId}`
  }

  /** 用一份最新会议记录刷新策略（meeting 已结束/归档时会移除）。 */
  update(meeting: Meeting, workspace: string, manifests: readonly ToolManifest[]): void {
    this.remove(meeting.id, workspace)
    if (meeting.status === 'ended' || meeting.status === 'archived') return
    const toolsEnabled = meeting.advanced?.tools?.enabled === true
    const routingEnabled = meeting.advanced?.routing?.enabled === true
    const actors = new Map<string, ToolActorPolicy>()
    const prompts = new Map<string, string>()
    const addActor = (agentId: string, nodeKey: string | null, isCaptain: boolean): void => {
      if (agentId === '') return
      const allowed = new Set(allowedToolIdsFor(meeting, { isCaptain, nodeKey }, manifests, workspace))
      const actor: ToolActorPolicy = {
        agentId,
        nodeKey,
        isCaptain,
        toolsEnabled,
        allowed,
      }
      actors.set(agentId, actor)
      if (toolsEnabled && allowed.size > 0) {
        prompts.set(agentId, buildToolsPrompt(meeting, { isCaptain, nodeKey }, manifests, workspace))
      }
    }
    addActor(meeting.captainSessionId, null, true)
    for (const node of meeting.nodes) {
      if (node.status === 'removed' || !ACTIVE_NODE_STATUSES.includes(node.status)) continue
      addActor(node.id, node.key, false)
    }
    const record: ToolMeetingPolicy = {
      meetingId: meeting.id,
      workspace,
      toolsEnabled,
      routingEnabled,
      actors,
      prompts,
    }
    this.meetings.set(this.keyOf(meeting.id, workspace), record)
    for (const actor of actors.values()) {
      this.agents.set(actor.agentId, { meetingId: meeting.id, workspace, actor })
    }
  }

  /** 移除一场会议的全部策略（结束/删除/重置时调用）。 */
  remove(meetingId: string, workspace?: string): void {
    if (workspace !== undefined) {
      this.removeKey(this.keyOf(meetingId, workspace))
      return
    }
    for (const key of [...this.meetings.keys()]) {
      if (this.meetings.get(key)?.meetingId === meetingId) this.removeKey(key)
    }
  }

  private removeKey(key: string): void {
    const previous = this.meetings.get(key)
    if (previous === undefined) return
    for (const agentId of previous.actors.keys()) {
      const current = this.agents.get(agentId)
      if (current !== undefined
        && current.meetingId === previous.meetingId
        && current.workspace === previous.workspace) {
        this.agents.delete(agentId)
      }
    }
    this.meetings.delete(key)
  }

  /** 查某位 agent 属于哪场进行中的会议、可用哪些工具。 */
  actorOf(agentId: string): { meetingId: string; workspace: string; actor: ToolActorPolicy } | undefined {
    return this.agents.get(agentId)
  }

  /** 主持人动态 system-prompt 段：按 captain session id 取清单。 */
  promptFor(agentId: string): string {
    const binding = this.agents.get(agentId)
    if (binding === undefined) return ''
    return this.meetings.get(this.keyOf(binding.meetingId, binding.workspace))?.prompts.get(agentId) ?? ''
  }

  /**
   * M5：该主持人当前是否处于一场已开启「路由偏好」的进行中会议。
   * 只认主持人 session（专家不应看到、也不该使用路由偏好提示）。
   */
  routingEnabledFor(agentId: string): boolean {
    const binding = this.agents.get(agentId)
    if (binding === undefined || !binding.actor.isCaptain) return false
    return this.meetings.get(this.keyOf(binding.meetingId, binding.workspace))?.routingEnabled === true
  }

  clear(): void {
    this.meetings.clear()
    this.agents.clear()
  }
}

/** `ctx.tools.guard` 用：只拦 `roundtable_tool_call`，按注册表做同步准入。 */
export function createToolGuard(registry: ToolPolicyRegistry): ToolGuard {
  return (execution) => {
    if (execution.name !== 'roundtable_tool_call') return undefined
    const agent = execution.agent
    if (agent === undefined) {
      return 'roundtable_tool_call requires a calling agent in an active roundtable meeting'
    }
    const found = registry.actorOf(agent.id)
    if (found === undefined) {
      return 'roundtable_tool_call is only available to participants of an active roundtable meeting'
    }
    if (!found.actor.toolsEnabled) {
      return 'the tool library is disabled for this meeting'
    }
    const args = execution.arguments !== null && typeof execution.arguments === 'object'
      ? execution.arguments as Record<string, unknown>
      : {}
    const toolName = typeof args.name === 'string' ? args.name.trim() : ''
    if (toolName === '') return 'roundtable_tool_call requires a non-empty tool name'
    if (!found.actor.allowed.has(toolName)) {
      return found.actor.isCaptain
        ? `tool "${toolName}" is not selected for this meeting`
        : `tool "${toolName}" is not enabled for this expert in this meeting`
    }
    return undefined
  }
}
