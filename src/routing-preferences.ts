/**
 * 任务分配路由偏好（rc.21 M5，v2 §2.6）。
 *
 * 这是一个**纯数据模块**：不 import 任何 Node 内置模块或服务端实现，因此
 * 服务端（偏好净化 / 主持人动态提示段）与浏览器端（设置页编辑器 / 预算提示）
 * 可以共用同一套规则形状、净化与渲染逻辑，不会两边漂移。
 *
 * 边界（v2 §2.6.1）：
 * - 规则只描述「什么任务特征 → 希望用哪个宿主模型路由」，由用户手写；
 * - 插件不管理本地端口 / base URL / 密钥，只接受宿主模型目录里的路由；
 * - 规则只是给主持人的预写设定，是否采用由主持人按任务判断并可说明原因。
 *
 * @module dsh-plugin-roundtable/routing-preferences
 */

/** 一条路由偏好规则（与 v2 §2.6.1 的字段一一对应）。 */
export interface RoutingPreference {
  /** 稳定 id（客户端新建；缺失或重复时服务端重新分配）。 */
  id: string
  /** 属性标签（短标签，如「重复高消耗」）。 */
  tag: string
  /** 解释说明（何时启用，如「重复高消耗 + 无异议 + 不需要创新思考」）。 */
  description: string
  /** 宿主模型目录中的 provider id。 */
  provider: string
  /** 宿主模型目录中的 model id。 */
  model: string
  /** 可选的适配器推理强度 id（如 high / medium / low）。 */
  reasoningEffort?: string
  /** 是否启用；缺省 = true。 */
  enabled?: boolean
}

/** 规则条数硬上限（客户端与服务端共用；服务端截断，客户端提前拦截）。 */
export const ROUTING_PREFERENCE_MAX = 50

/** 主持人动态提示段的路由规则预算（字符数，超出则整行截断并给出提示）。 */
export const ROUTING_PROMPT_MAX_CHARS = 1600

const ID_MAX = 64
const TAG_MAX = 64
const DESCRIPTION_MAX = 400
const ROUTE_MAX = 120
const EFFORT_MAX = 64

/** 压平换行并截断：规则最终是「一行一条」进主持人提示。 */
function oneLine(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/g, ' ').trim().slice(0, max)
}

/** 纯数据模块里生成稳定候选 id（不依赖 node:crypto，浏览器端同样可用）。 */
function freshId(seen: ReadonlySet<string>): string {
  const stamp = Date.now().toString(36)
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const suffix = Math.floor(Math.random() * 0x100000000).toString(36)
    const candidate = `route-${stamp}-${suffix}`.slice(0, ID_MAX)
    if (!seen.has(candidate)) return candidate
  }
  return `route-${stamp}-${seen.size}`.slice(0, ID_MAX)
}

/**
 * 把任意输入收敛成合法的路由规则清单（幂等）。
 *
 * - 条目不完整（没有标签 / 解释 / provider / model）就丢弃；
 * - id 缺失或与前面的重复时重新分配（保数据，不静默丢条目）；
 * - reasoningEffort 空白视为未给；enabled 非布尔值按默认开处理；
 * - 字符串压平换行并限长，总条数截断到 {@link ROUTING_PREFERENCE_MAX}。
 */
export function sanitizeRoutingPreferences(value: unknown): RoutingPreference[] {
  if (!Array.isArray(value)) return []
  const out: RoutingPreference[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (out.length >= ROUTING_PREFERENCE_MAX) break
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const raw = item as Record<string, unknown>
    const tag = oneLine(raw.tag, TAG_MAX)
    const description = oneLine(raw.description, DESCRIPTION_MAX)
    const provider = oneLine(raw.provider, ROUTE_MAX)
    const model = oneLine(raw.model, ROUTE_MAX)
    if (tag === '' || description === '' || provider === '' || model === '') continue
    const candidate = oneLine(raw.id, ID_MAX)
    const id = candidate === '' || seen.has(candidate) ? freshId(seen) : candidate
    seen.add(id)
    const reasoningEffort = oneLine(raw.reasoningEffort, EFFORT_MAX)
    out.push({
      id,
      tag,
      description,
      provider,
      model,
      ...(reasoningEffort === '' ? {} : { reasoningEffort }),
      enabled: raw.enabled !== false,
    })
  }
  return out
}

/** 当前生效（启用）的规则；渲染与提示只读取这一份。 */
export function enabledRoutingPreferences(rules: unknown): RoutingPreference[] {
  if (!Array.isArray(rules)) return []
  return rules.filter((rule): rule is RoutingPreference =>
    rule !== null
    && typeof rule === 'object'
    && (rule as RoutingPreference).enabled !== false
    && typeof (rule as RoutingPreference).tag === 'string'
    && (rule as RoutingPreference).tag.trim() !== ''
    && typeof (rule as RoutingPreference).provider === 'string'
    && (rule as RoutingPreference).provider.trim() !== ''
    && typeof (rule as RoutingPreference).model === 'string'
    && (rule as RoutingPreference).model.trim() !== '')
}

/** 渲染结果（附带预算截断信息，供设置页显示提示）。 */
export interface RoutingPromptResult {
  text: string
  /** 实际写进提示的规则条数。 */
  included: number
  /** 启用规则总条数。 */
  total: number
  /** 是否因提示词预算发生了截断。 */
  truncated: boolean
}

const ROUTING_PROMPT_HEADER
  = '任务分配路由偏好（本场已开启；仅主持人参考）：创建专家时按任务匹配下列规则，把对应的 provider/model（及可选的 reasoning_effort）传给 roundtable_add_node；会议中可用 roundtable_route_expert 显式切换已有专家。路由只来自宿主模型目录，不管理端口、base URL 或密钥。规则是建议，不采用时说明原因。'

function routingLine(rule: RoutingPreference): string {
  const effort = typeof rule.reasoningEffort === 'string' ? rule.reasoningEffort.trim() : ''
  return `- [${rule.tag.trim()}] ${rule.description.trim()} → ${rule.provider.trim()}/${rule.model.trim()}${effort === '' ? '' : ` @ ${effort}`}`
}

/**
 * 合成主持人提示段的详细结果。
 *
 * 一条规则一行；总字符数（含标题与截断说明）不超过 `maxChars`。没有任何
 * 启用规则时返回空串（= 不产生任何 token 开销）。禁用规则不会出现在提示里。
 */
export function renderRoutingPreferencesDetailed(
  rules: unknown,
  options: { maxChars?: number } = {},
): RoutingPromptResult {
  const limit = typeof options.maxChars === 'number' && Number.isFinite(options.maxChars)
    ? Math.max(0, Math.floor(options.maxChars))
    : ROUTING_PROMPT_MAX_CHARS
  const list = enabledRoutingPreferences(rules)
  if (list.length === 0) return { text: '', included: 0, total: 0, truncated: false }
  if (limit <= ROUTING_PROMPT_HEADER.length) {
    return { text: ROUTING_PROMPT_HEADER.slice(0, limit), included: 0, total: list.length, truncated: true }
  }
  // 预留截断说明的预算，保证最终文本严格不超过上限。
  const reserve = 100
  let body = ''
  let included = 0
  for (const rule of list) {
    const line = routingLine(rule)
    const candidate = body === '' ? line : `${body}\n${line}`
    const projected = ROUTING_PROMPT_HEADER.length + 1 + candidate.length + reserve
    if (included > 0 && projected > limit) break
    if (included === 0 && projected > limit) {
      // 第一条就放不下时，截断第一条正文，至少保留一条可用信息。
      const room = Math.max(0, limit - ROUTING_PROMPT_HEADER.length - 1 - reserve)
      if (room > 8) {
        body = line.slice(0, room - 1)
        included = 1
      }
      break
    }
    body = candidate
    included += 1
  }
  const omitted = list.length - included
  const note = omitted > 0
    ? `${body === '' ? '' : '\n'}（另有 ${omitted} 条规则因提示词预算被截断；可在主要设置 → 任务分配偏好中精简或停用。）`
    : ''
  let text = `${ROUTING_PROMPT_HEADER}${body === '' ? '' : `\n${body}`}${note}`
  if (text.length > limit) text = text.slice(0, limit)
  return { text, included, total: list.length, truncated: omitted > 0 }
}

/** 只取提示文本（调用方不关心截断统计时用这个）。 */
export function renderRoutingPreferencesPrompt(rules: unknown, options: { maxChars?: number } = {}): string {
  return renderRoutingPreferencesDetailed(rules, options).text
}
