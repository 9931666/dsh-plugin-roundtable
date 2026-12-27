/**
 * 圆桌会议的实际模型用量账本：记录 adapter/stream 交付的用量，不改预算单位。
 * 与 budget.ts 的发言估算并存；调用上下文重复发送不等于新增内容，费用立场也不推测。
 */
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { createHash } from 'node:crypto'

export interface ModelMeterEntry {
  kind: 'model-meter'
  callId: string
  meetingId?: string
  nodeKey?: string
  source: 'agent' | 'split' | 'unknown'
  provider?: string
  model?: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  reasoningTokens?: number
  totalTokens?: number
  finish?: string
  /** 首次为新发言支付的终结流，幂等回执不重复记账。 */
  settledBy?: string
}

type Counts = Pick<ModelMeterEntry, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'reasoningTokens' | 'totalTokens'>
const count = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && Number.isSafeInteger(value)
function acceptedFinish(reason: { kind?: unknown } | undefined): boolean {
  return reason?.kind === 'stop' || reason?.kind === 'length' || reason?.kind === 'tool-calls'
}

/** 核验已知字段，不把无法归属的用量平摊到会议或专家。 */
export function parseUsageChunk(raw: unknown): Counts | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const chunk = raw as { type?: unknown; usage?: unknown }
  if (chunk.type !== 'usage' || chunk.usage === null || typeof chunk.usage !== 'object') return undefined
  const usage = chunk.usage as Record<string, unknown>
  if (!count(usage.inputTokens) || !count(usage.outputTokens)) return undefined
  const result: Counts = { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 }
  for (const key of ['cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'] as const) {
    if (usage[key] === undefined) continue
    if (!count(usage[key])) return undefined
    result[key] = usage[key]
  }
  if (usage.totalTokens !== undefined) {
    if (!count(usage.totalTokens)) return undefined
    result.totalTokens = usage.totalTokens
  }
  return result
}

/** 用量缓存合并相同 callId；input/output/缓存字段不重复累加。 */
export class ModelMeter {
  private readonly settled = new Map<string, ModelMeterEntry>()
  private readonly owners = new Map<string, { owner: { meetingId: string; nodeKey: string }; serial: number }>()
  private queue: Promise<unknown> = Promise.resolve()
  private lost = 0
  private serial = 0
  /** 仅记录同一个流交付的最终用量，临时/重放值不污染已结算数据。 */
  private readonly file: string
  private readonly write: (path: string, text: string) => Promise<void>
  constructor(file: string, write?: (path: string, text: string) => Promise<void>) {
    this.file = file
    this.write = write ?? (async (path, text) => {
      await mkdir(dirname(path), { recursive: true })
      await appendFile(path, text, 'utf8')
    })
  }
  private persist(entry: ModelMeterEntry): void {
    this.queue = this.queue.then(async () => {
      await this.write(this.file, JSON.stringify(entry) + '\n')
    }).catch(() => { this.lost += 1 })
  }
  record(entry: Omit<ModelMeterEntry, 'kind'>, final = true): ModelMeterEntry | undefined {
    if (!final || entry.callId.length < 8 || entry.callId.length > 200) { this.lost += 1; return }
    if (!count(entry.inputTokens) || !count(entry.outputTokens) || !count(entry.cacheReadTokens) || !count(entry.cacheWriteTokens)) { this.lost += 1; return }
    if (entry.reasoningTokens !== undefined && !count(entry.reasoningTokens)) { this.lost += 1; return }
    if (entry.totalTokens !== undefined && !count(entry.totalTokens)) { this.lost += 1; return }
    // 同 ID 不覆盖原调用归属，也不将重放记成第二笔；无法确认能去重的适配器不启用此记录器。
    if (this.settled.has(entry.callId)) return undefined
    this.settled.set(entry.callId, { kind: 'model-meter', ...entry })
    this.persist(this.settled.get(entry.callId)!)
    return this.settled.get(entry.callId)
  }
  /** 临时调用归属仅用于签发的独立拆分 span，不覆盖丢弃的调用；重启后仍保持未知。 */
  bind(sessionId: string, owner: { meetingId: string; nodeKey: string }): () => void {
    const previous = this.owners.get(sessionId)
    const binding = { owner: { ...owner }, serial: ++this.serial }
    this.owners.set(sessionId, binding)
    return () => {
      if (this.owners.get(sessionId) !== binding) return
      if (previous === undefined) this.owners.delete(sessionId)
      else this.owners.set(sessionId, previous)
    }
  }
  ownerOf(sessionId: string): { meetingId: string; nodeKey: string } | undefined {
    return this.owners.get(sessionId)?.owner
  }
  async flush(): Promise<void> { await this.queue }
  snapshot(): { entries: ModelMeterEntry[]; writeFailures: number } { return { entries: [...this.settled.values()], writeFailures: this.lost } }
  attach(callId: string, patch: Partial<Pick<ModelMeterEntry, 'meetingId' | 'nodeKey' | 'settledBy'>>): void {
    const item = this.settled.get(callId)
    if (item === undefined || (patch.meetingId !== undefined && item.meetingId !== undefined && item.meetingId !== patch.meetingId) || (patch.nodeKey !== undefined && item.nodeKey !== undefined && item.nodeKey !== patch.nodeKey)) return
    const updated = { ...item, ...patch }
    this.settled.set(callId, updated)
    this.persist(updated)
  }
}

/** 主管内存中的 provider 路由映射仅用 callId 摘要，不对译文/提示保存哈希。 */
export function modelCallId(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts), 'utf8').digest('hex').slice(0, 32)
}

/** 按与会 agent 与独占 split span 关联，未知调用明确单列。 */
export function tagModelUsage(entries: readonly ModelMeterEntry[], route: (callId: string) => { meetingId: string; nodeKey: string; origin: 'agent' | 'split' } | undefined): ModelMeterEntry[] {
  return entries.map(entry => {
    const hit = route(entry.callId)
    return hit ? { ...entry, meetingId: hit.meetingId, nodeKey: hit.nodeKey, source: hit.origin } : { ...entry, source: 'unknown' }
  })
}

/** 仅汇总已经归属到会议的用量；返回真实 tokens、成功记录价格时的费用、缺口。 */
export function totalModelUsage(entries: readonly ModelMeterEntry[], price?: (entry: ModelMeterEntry) => number | undefined): {
  calls: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; unpricedCalls: number; cost?: number;
} {
  const out: { calls: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; unpricedCalls: number; cost?: number } = { calls: entries.length, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, unpricedCalls: 0 }
  let cost = 0
  for (const entry of entries) {
    out.inputTokens += entry.inputTokens; out.outputTokens += entry.outputTokens
    out.cacheReadTokens += entry.cacheReadTokens; out.cacheWriteTokens += entry.cacheWriteTokens
    const amount = price?.(entry)
    if (amount === undefined || !Number.isFinite(amount) || amount < 0) out.unpricedCalls += 1
    else cost += amount
  }
  return out.cost === undefined && out.unpricedCalls === 0 ? { ...out, cost } : out
}

/**
 * 挂到已发现的 llm/stream waterfall。install 只需确有 ctx.on 与 llm.stream；
 * 子代理/专家与拆分走同一 llm 服务时，由 options.sessionId 识别为 agent，由
 * 独占调用 span 识别 split。无法确认身份的用量不擅自归因给会议。
 * options 中的 sessionId/model/provider 只从真实调用读取。
 */
export function installModelMeter(llm: { stream(options: Record<string, unknown>): AsyncIterable<unknown> }, on: (event: string, listener: (...args: any[]) => any) => unknown, meter: ModelMeter): () => void {
  let seq = 0
  const dispose: unknown = on('llm/stream', (options: Record<string, unknown>, next: () => AsyncIterable<unknown>) => {
    const stream = next()
    const callId = modelCallId('model-meter', String(options.sessionId ?? ''), String(options.provider ?? ''), String(options.model ?? ''), String(options.requestId ?? ''), String(++seq))
    const sessionId = typeof options.sessionId === 'string' && options.sessionId.length <= 200 ? options.sessionId : undefined
    const boundOwner = sessionId === undefined ? undefined : meter.ownerOf(sessionId)
    const split = boundOwner !== undefined && sessionId!.startsWith('roundtable-split:')
    return (async function* () {
      const usage: { count: Counts; owner?: { meetingId: string; nodeKey: string } }[] = []
      let finish: string | undefined
      try {
        for await (const raw of stream) {
          const chunk = raw as { type?: unknown; usage?: unknown; reason?: { kind?: unknown } } | null
          if (chunk?.type === 'usage') {
            const parsed = parseUsageChunk(chunk)
            if (parsed) {
              usage.push({ count: parsed, ...(boundOwner === undefined ? {} : { owner: boundOwner }) })
            }
          }
          try {
            if (chunk?.type === 'finish') {
              const settledReason = chunk.reason?.kind
              finish = String(settledReason ?? 'unknown').slice(0, 80)
              if (acceptedFinish(chunk.reason)) {
                for (const seen of usage) {
                  const ownerHit = seen.owner
                  // 未签发 session 归属不按全局 ID 猜测；DEFAULT session 不足以证明属于哪个会议。
                  meter.record({
                    callId, ...(typeof options.provider === 'string' ? { provider: options.provider } : {}),
                    ...(typeof options.model === 'string' ? { model: options.model } : {}), ...seen.count, finish,
                    ...(ownerHit === undefined ? {} : ownerHit), source: ownerHit === undefined ? 'unknown' : split ? 'split' : 'agent',
                  }, true)
                }
              }
            }
          } finally { yield raw }
        }
      } finally {
        // 只保留成功终结的请求计数。中途终止/错误不是 0 token，也不允许算成完整成功用量。
      }
    })()
  })
  void llm
  return typeof dispose === 'function' ? dispose as () => void : () => {}
}

export async function readModelMeter(file: string): Promise<ModelMeterEntry[]> {
  try {
    const lines = (await readFile(file, 'utf8')).split('\n')
    const hits = new Map<string, ModelMeterEntry>()
    for (const line of lines) {
      try {
        const row = JSON.parse(line) as Partial<ModelMeterEntry>
        if (row.kind === 'model-meter' && typeof row.callId === 'string' && count(row.inputTokens) && count(row.outputTokens) && count(row.cacheReadTokens) && count(row.cacheWriteTokens)) {
          hits.set(row.callId, row as ModelMeterEntry)
        }
      } catch { /* report the loss as incomplete accounting, not zero. */ }
    }
    return [...hits.values()]
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}
