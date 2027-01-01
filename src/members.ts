/**
 * Expert-node subagent lifecycle: spawn one continuable child per node,
 * deliver messages into its next FIFO turn, interrupt it, and observe its
 * live activity. Mirrors the AgentTeams member pattern against the
 * 0.1.2-rc.1 subagent seam.
 *
 * Node personas are the《全局协作总纲》plus node-specific rules; the charter
 * is injected so every node carries the four-section protocol.
 * @module dsh-plugin-roundtable/members
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolRestriction } from '@deepseek-ai/dsh-tools'
import type { Meeting, MeetingNode, SkillDelivery } from './types.ts'
import { ACTIVE_NODE_STATUSES, CAPTAIN_KEY } from './types.ts'
import { nodePersona, nodeWelcome } from './prompt.ts'
import type { ExpertLimits, NodeSkillContext } from './prompt.ts'

/**
 * 本插件自己声明的 `MessageSourceMap` 条目。
 *
 * 0.1.5-rc.3 的宿主有一个 catch-all 的 `plugin` kind
 * （`{ kind: 'plugin', plugin: string }`），本插件曾用它标注注入给主持人的
 * steering 内容。**0.2.0-rc.2 移除了它**：`@deepseek-ai/dsh-llm` 的
 * `MessageSourceMap` 只保留 `user` / `model` / `tool` / `system-prompt`，
 * 其余一律由**生产者在自己的模块里声明**——宿主的 `tool-registry`、
 * `ptc-mode`、`agent-message`、`subagent-settled` 都是这么做的。原文注释写得很
 * 直白："there is no shared catch-all `plugin` kind"。
 *
 * 所以这里按同一模式补上本插件的 kind，而不是退化成匿名的 `user` 消息：
 * 转录消费者据此把"插件注入的提示"与"用户自己说的话"分开显示。
 * 运行时无影响——`kind` 是归属标签，未知值一律 fall through。
 *
 * 0.4.0-alpha.3 起声明落点是 `@deepseek-ai/dsh-llm/types`（不再是包根入口）。
 */
declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    /** 圆桌会议插件注入的 steering / 系统侧提示。 */
    roundtable: {
      kind: 'roundtable'
      /** 生产者标识，便于在转录里追溯来源。 */
      plugin: string
    }
  }
}

/** Runtime knobs for node spawning, resolved from plugin config. */
export interface MemberRuntimeConfig {
  /** Registered `ctx.subagents` provider name (must support continuable + persona). */
  provider: string
  /** Node delegation depth cap (1 by default: experts may not spawn teams of their own). */
  maxDepth?: number
}

/** Node display label prefix persisted as the child's creation label. */
const NODE_LABEL_PREFIX = 'roundtable:'

/** Captain-only RoundTable tools hidden from expert nodes. */
const NODE_DENIED_TOOLS: readonly string[] = [
  'roundtable_create',
  'roundtable_plan_meeting',
  'roundtable_add_node',
  'roundtable_remove_node',
  'roundtable_route_expert',
  'roundtable_connect',
  'roundtable_disconnect',
  'roundtable_request_decision',
  'roundtable_set_budget',
  'roundtable_close',
  'roundtable_collect_review',
  'roundtable_finish_review',
  'roundtable_export_review',
  'roundtable_export_meeting',
  'roundtable_kb_digest',
]

/**
 * 专家节点在 direct 模式下可以保留的工具白名单。
 *
 * `allow` 的语义是"只有列出的全局工具保持可见"，因此这里必须列全专家
 * 真正需要的工具（文件/搜索/shell/技能/协作/自身管理）；一旦宿主改名，
 * 专家会失去该能力但**不会**因此获得额外权限 —— 这是刻意选择的失败方向。
 * `deny` 仍然保留（两者是与关系）：它保证将来有人从本清单里删掉某项时，
 * 主持人专属工具不会顺带被放开。
 *
 * ## 适用范围（重要，别误以为它在所有宿主上都生效）
 *
 * 0.2.1 起宿主把 per-child 的 `toolFilter` 从 `startActivation` 契约里去掉了，
 * 所以**在 0.2.2 上 `allow` 分支根本走不到**：专家的工具边界退化为 persona 里
 * 的文字约束（见 prompt.ts 的「你是专家不是主持人」那条）。本清单只对仍走
 * `startContinuable` 的旧宿主有效。
 *
 * 不删的原因：删掉等于放弃旧宿主上的硬边界；而且它是将来把边界补回新宿主时
 * 现成的声明。真正要修的是**新宿主上的落点**，不是这份清单本身。
 */
const NODE_ALLOWED_TOOLS: readonly string[] = [
  // 只读本地信息 + 写自己的产出
  'read',
  'read_image',
  'write',
  'edit',
  'str_replace_editor',
  'glob',
  'grep',
  'pwsh',
  'bash',
  'todo_write',
  'web_search',
  'web_fetch',
  // 会话自身管理（maxDepth=1 限制专家不得再开团队）
  'send_message',
  'interrupt_agent',
  'list_agents',
  'list_subagent_models',
  'job_list',
  'job_output',
  'job_kill',
  // 协作通道（与主持人共享）
  'roundtable_speak',
  'roundtable_send_message',
  'roundtable_summarize',
  'roundtable_status',
  'roundtable_actions_clear',
  'roundtable_kb_read',
  'roundtable_start_review',
  'roundtable_proxy_think',
  // R2.3：direct 模式下专家自行加载 skill
  'skill',
]

/** The node's tool restriction: deny captain-only tools, and — in direct
 *  skill-delivery mode — narrow the surface to the explicit expert allowlist
 *  so the host's `skill` loader is reachable from a node. */
export function nodeToolRestriction(skillDelivery: SkillDelivery = 'relay'): ToolRestriction {
  if (skillDelivery === 'direct') {
    return { allow: [...NODE_ALLOWED_TOOLS], deny: [...NODE_DENIED_TOOLS] }
  }
  return { deny: [...NODE_DENIED_TOOLS] }
}

// 提示词资产（usage 段 / 专家 persona / 交接信封）集中在 prompt.ts：它是纯文本
// 生成、零运行时依赖，因此可以被 test/ 直接 import 做体积护栏。这里只做转发
// 与类型再导出，保证既有调用点不受影响。
export { nodePersona, nodeWelcome }
export type { ExpertLimits, NodeSkillContext }

/**
 * Spawn one node as a durable continuable subagent of the captain and fill
 * `node.id` with its child session id. On failure nothing is persisted.
 */
export async function spawnNode(
  ctx: Context,
  config: MemberRuntimeConfig,
  meeting: Meeting,
  node: MeetingNode,
  captain: Agent,
  stateDir: string,
  signal: AbortSignal,
  limits: ExpertLimits = {},
  skill: NodeSkillContext = {},
): Promise<void> {
  const provider = ctx.subagents.getProvider(config.provider)
  if (provider === undefined) {
    throw new Error(
      `roundtable: no subagent provider "${config.provider}" is registered — `
      + 'check that the subagent provider row (e.g. subagent-spawn) is mounted in the composition',
    )
  }
  // 0.3.0 起宿主用 `continuable: true` 声明可续聊（替代 0.2.x 的 prepareContinuable()）。
  // 两个形状都认，旧宿主不走这条分支也不会被新检查拒掉。
  const continuable = (provider as { continuable?: unknown; prepareContinuable?: unknown })
  if (continuable.continuable !== true && continuable.prepareContinuable === undefined) {
    throw new Error(`roundtable: provider "${config.provider}" does not support continuable nodes`)
  }

  const label = `${NODE_LABEL_PREFIX}${meeting.id}:${node.key}`
  // Per-request output cap: model max_tokens applied to every conversation
  // request the node makes (0/unset = the provider's own default).
  const agentOptions: {
    provider?: string
    model?: string
    reasoningEffort?: ReasoningEffortId
    maxTokens?: number
  } = {}
  if (node.provider !== undefined && node.model !== undefined) {
    agentOptions.provider = node.provider
    agentOptions.model = node.model
  }
  // Reasoning effort is an adapter-owned OPAQUE id: this plugin stores and
  // forwards the string, and the selected model's capability decides whether
  // it means anything. Absent = the child inherits the captain's
  // route-owned effort (see @deepseek-ai/dsh-subagent resolveChildAgentOptions).
  const reasoningEffort = node.reasoningEffort?.trim() ?? ''
  if (reasoningEffort !== '') {
    agentOptions.reasoningEffort = ReasoningEffortId(reasoningEffort)
  }
  if (limits.maxTokens !== undefined && limits.maxTokens > 0) {
    agentOptions.maxTokens = limits.maxTokens
  }
  const delivery = skill.delivery ?? meeting.skillDelivery ?? 'relay'
  // The `skill` tool is only reachable when the host actually registered it in
  // this agent's surface — never tell a node to call a loader it cannot see.
  const skillToolAvailable = ctx.tools.get('skill', captain) !== undefined

  // persona 只生成一次：0.2.1+ 把它并入首条 prompt，旧宿主仍走独立通道。
  const persona = nodePersona(meeting, node, stateDir, limits, { ...skill, delivery, skillToolAvailable })
  const prompt: ContentBlock[] = [{ type: 'text', text: nodeWelcome(meeting, node) }]
  const request: Record<string, unknown> = {
    prompt,
    parent: captain,
    ...(Object.keys(agentOptions).length > 0 ? { agentOptions } : {}),
    ...(config.maxDepth !== undefined ? { maxDepth: config.maxDepth } : {}),
  }

  // 0.2.1 收敛了子代理契约：`startContinuable` 与 per-child `persona`/`toolFilter`
  // 一起被移除（persona 归 system-prompt / agent preset，工具面由 preset 拥有）。
  // 这里按运行时形状二选一，**不把探测变成加载门禁**：两个入口都缺才报错。
  // 旧路径保留 persona/toolFilter 的硬限制；新路径把 persona 作为首条 prompt 的
  // 第二段下发（同一份文本），工具边界退化为 persona 里的文字约束。
  const subagents = ctx.subagents as unknown as {
    // 0.2.2-rc.5 起 `SubagentActivationSpec` 扁平化：prompt / parent /
    // agentOptions / maxDepth 直接放在 spec 顶层，不再有 `request` 子对象。
    // 基线已指向 0.2.2-rc.5，更早的嵌套形状由 peer 区间排除。
    startActivation?: (spec: Record<string, unknown>) => Promise<{ childId: unknown }>
    startContinuable?: (spec: {
      provider: string
      label: string
      request: Record<string, unknown>
      signal: AbortSignal
    }) => Promise<{ childId: unknown }>
  }

  let childId: unknown
  if (typeof subagents.startActivation === 'function') {
    request.prompt = [...prompt, { type: 'text', text: persona }]
    const started = await subagents.startActivation({
      provider: config.provider,
      label,
      ...request,
      signal,
      delivery: 'parent',
    })
    childId = started.childId
  } else if (typeof subagents.startContinuable === 'function') {
    const started = await subagents.startContinuable({
      provider: config.provider,
      label,
      request: { ...request, persona, toolFilter: nodeToolRestriction(delivery) },
      signal,
    })
    childId = started.childId
  } else {
    throw new Error('roundtable: the host exposes neither startActivation (0.2.1+) nor startContinuable (older) — cannot spawn a node')
  }
  node.id = String(childId)
}

/**
 * Deliver one message to a node as its next FIFO turn. Best effort: a failure
 * is logged and reported as `false` so the caller can decide.
 */
export async function deliverToNode(
  ctx: Context,
  captain: Agent,
  childId: string,
  text: string,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    await ctx.subagents.sendMessage(
      captain,
      childId as SessionId,
      [{ type: 'text', text }],
      { signal },
    )
    return true
  } catch (error: unknown) {
    ctx.logger.warn(`roundtable: followup to node ${childId} failed: ${String(error)}`)
    return false
  }
}

/** Request cancellation of one live node's current turn (fire and return). */
export function interruptNode(ctx: Context, captain: Agent, childId: string): void {
  try {
    ctx.subagents.interrupt(childId as SessionId, { kind: 'ancestor', agent: captain })
  } catch (error: unknown) {
    ctx.logger.warn(`roundtable: interrupt of node ${childId} failed: ${String(error)}`)
  }
}

/**
 * Interrupt one node **without** needing a live captain Agent.
 *
 * `ctx.subagents.interrupt` needs an ancestor Agent as its authority, so it is
 * useless on paths that only hold session ids (the RPC surface, or a captain
 * whose Agent is offline).
 *
 * ## 0.3.0 语义变化（rc.16 适配时记录，rc.17 补注）
 *
 * 0.2.x：`interruptByParent(childId, parentId, 'continuable')` —— 按**父会话**授权。
 * 0.3.0：`interruptByParent` 已移除，改为 `interruptByUser(childId)` —— 按**用户**
 * 授权（`interrupt(childId, { kind: 'user' })`）。
 *
 * 核对宿主实现（0.3.0-rc.4 `dsh-subagent/lib/index.js`）：`interruptByUser` 只校验
 * 请求形状，然后调 `interrupt(childId, { kind: 'user' })`；若该子会话当前没有
 * live activation 则**静默返回**（不抛错），并恒返回 `{ accepted: true }`。
 * 因此 `true` 的含义是「宿主接受了这次请求」，不是「确认打断了一个正在跑的专家」。
 * 对本插件唯一的调用场景（删会议前顺手打断仍存活的节点，随后无论结果都删目录）
 * 这完全满足需要：best-effort，不依赖父 Agent 是否在线。
 *
 * @returns true when the host accepted the request.
 */
export function interruptNodeByParent(ctx: Context, childId: string, _parentSessionId: string): boolean {
  if (childId === '') return false
  // 0.3.0 起宿主用 `interruptByUser(childId)` 取代了 `interruptByParent(...)`；
  // 旧宿主上的旧方法仍保留为兜底。
  const subagents = ctx.subagents as unknown as {
    interruptByUser?: (childId: SessionId) => { accepted?: boolean }
    interruptByParent?: (childId: SessionId, parentId: SessionId, mode: 'continuable') => unknown
  }
  try {
    if (typeof subagents.interruptByUser === 'function') {
      const receipt = subagents.interruptByUser(childId as SessionId)
      return receipt?.accepted !== false
    }
    if (typeof subagents.interruptByParent === 'function') {
      subagents.interruptByParent(childId as SessionId, _parentSessionId as SessionId, 'continuable')
      return true
    }
    return false
  } catch (error: unknown) {
    ctx.logger.warn(`roundtable: interrupt of node ${childId} failed: ${String(error)}`)
    return false
  }
}

/** Steer a live message into the captain at its nearest model boundary (best effort). */
export function steerCaptain(captain: Agent, text: string): boolean {
  try {
    captain.steer(createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: 'roundtable', plugin: 'dsh-plugin-roundtable' },
    }))
    return true
  } catch {
    return false
  }
}

// 已删除：`nodeActivity()`（M12）。
//
// 它是"根据 durable node id 读真实驱动状态"的旧实现，但**全仓零调用**：
// 快照路径（snapshot.ts）自己内联了同一段逻辑，而且两者已经分叉 ——
// `reconcileNodeLiveness`（node-events.ts）会给出 `missing`（宿主目录里已经没有
// 这个子代理），而这段旧实现只会给 `ready`。前端 `nodeStatusLabel` 专门处理
// `missing`，于是"进程已死"的节点在界面上永远显示"就绪"——正是 node-events.ts
// 文档里说要修的那个 bug 在快照路径上的残留。
//
// 保留两个行为点，别一起删：
//   - `reconcileNodeLiveness` 才是唯一真值来源（含 missing 判定）；
//   - 快照要接的是它，而不是再复制一份"live ? status : ready"。

export { CAPTAIN_KEY }
