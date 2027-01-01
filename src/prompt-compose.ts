/**
 * 提示词方案合成（rc.21 M4，v2 §2.5）。
 *
 * 纯函数模块：不读盘、不依赖宿主。官方/用户提示词资产的读写与会议冻结放在
 * `prompt-assets.ts`，这里只负责把「已冻结的片段 + 选择」合成为稳定文本。
 *
 * 合成顺序（v2 §2.5.4）：
 *   不可取消协议基线 → 启用的公共片段 → 专家专属片段 → 可选会议总纲片段
 *   → 回答格式片段 → 红队风格片段 → 现有角色/任务段。
 * 实际注入时，基线由 `charter.ts` / `prompt.ts` 的既有硬规则承担，这里只把
 * 可自定义的片段与格式片段拼成追加段；预览里则把基线显式展示出来。
 *
 * @module dsh-plugin-roundtable/prompt-compose
 */

import type { MeetingMode, PromptSnapshot, PromptSnapshotFragment } from './types.ts'

export const ANSWER_FORMAT_IDS = ['standard', 'concise', 'evidence', 'custom'] as const
export type AnswerFormatId = typeof ANSWER_FORMAT_IDS[number]

export function isAnswerFormat(value: unknown): value is AnswerFormatId {
  return typeof value === 'string' && (ANSWER_FORMAT_IDS as readonly string[]).includes(value)
}

/** 回答格式 / 片段的输入选择（偏好、单场高级设置与预览共用）。 */
export interface PromptSelection {
  enabled?: boolean
  answerFormat?: string
  customAnswerFormat?: string
  fragmentIds?: string[]
  charterFragmentIds?: string[]
  redteamStyle?: 'objective' | 'emotional'
  perExpert?: Record<string, string[]>
}

/** 不可取消的协议基线：只读展示，不参与任何片段替换。 */
export const PROTOCOL_BASELINE_TEXT = [
  '【不可取消的协议基线】',
  '- 你是专家节点，只做本职；不越权代管其他节点的工作。',
  '- 专家必须使用报告信封：[REPORT R{轮} {key}] 结论（≤3 条）｜证据｜待决策。',
  '- 必须保留 [核心产出]：它是网关与决策账本抓取的段落，每条一行主张。',
  '- 严禁编造事实；不替用户拍板；红队只攻击方案、不辩护、不提出替代方案。',
].join('\n')

/** 回答格式片段；标准格式沿用既有 persona 规则，不额外膨胀提示词。 */
export function answerFormatText(format: unknown, custom = ''): string {
  switch (format) {
    case 'concise':
      return [
        '回答格式（精简）：结论先行，每条 ≤ 1 句；删去客套、复述和冗长铺垫；证据只留最必要的一项。',
        '仍须保留报告信封、[核心产出] 与账本格式，不得省略协议标记。',
      ].join('\n')
    case 'evidence':
      return [
        '回答格式（证据加强）：每条结论给出可核查证据。代码/bug 类附可复现步骤；设计类附论证链（因为…所以…）；区分事实、假设与反证，不确定就明确说明。',
        '仍须保留报告信封、[核心产出] 与账本格式，不得省略协议标记。',
      ].join('\n')
    case 'custom': {
      const text = custom.trim()
      return [
        text === '' ? '（自定义回答格式未填写正文，按标准格式执行。）' : text,
        '（以上自定义格式补充不得取消报告信封、[核心产出] 与账本格式等协议基线。）',
      ].join('\n')
    }
    default:
      return ''
  }
}

/** 红队风格片段（只在 redteam 模式注入；客观陈述沿用既有规则）。 */
export function redteamStyleGuidance(style: unknown): string {
  if (style !== 'emotional') return ''
  return '红队表达风格（情绪化）：可以更直接、尖锐地指出方案漏洞，表达不满或紧迫感；但只针对方案与证据，不人身攻击、不编造、不提出替代方案，也不为了反驳而反驳。可在自定义提示词中补充你希望的情绪表达。'
}

function allowsFragment(
  fragment: PromptSnapshotFragment,
  mode: MeetingMode | undefined,
  nodeKey?: string,
): boolean {
  if (fragment.category === 'redteam' && mode !== 'redteam') return false
  const appliesTo = (fragment.appliesTo ?? 'all').trim()
  if (appliesTo === '' || appliesTo === 'all' || appliesTo === 'shared') return true
  if (appliesTo === 'redteam') return mode === 'redteam'
  return nodeKey !== undefined && appliesTo === nodeKey
}

function fragmentSection(title: string, fragments: readonly PromptSnapshotFragment[]): string {
  if (fragments.length === 0) return ''
  return [
    `【${title}】`,
    ...fragments.map((fragment) => `《${fragment.name}》\n${fragment.text.trim()}`),
  ].join('\n\n')
}

function selectPublicFragments(
  snapshot: PromptSnapshot,
  nodeKey?: string,
): { fragments: PromptSnapshotFragment[]; overridden: boolean } {
  const frozen = snapshot.fragments ?? []
  const override = nodeKey === undefined ? undefined : snapshot.perExpert?.[nodeKey]
  const ids = override ?? snapshot.fragmentIds ?? []
  const selected = new Set(ids)
  return {
    fragments: frozen.filter((fragment) =>
      (fragment.category === 'persona' || fragment.category === 'redteam')
      && selected.has(fragment.id)
      && allowsFragment(fragment, snapshot.mode, nodeKey)),
    overridden: override !== undefined,
  }
}

function selectCharterFragments(snapshot: PromptSnapshot): PromptSnapshotFragment[] {
  const selected = new Set(snapshot.charterFragmentIds ?? [])
  return (snapshot.fragments ?? []).filter((fragment) =>
    fragment.category === 'charter'
    && selected.has(fragment.id)
    && allowsFragment(fragment, snapshot.mode))
}

/**
 * 合成预览：明确展示不可取消的基线，并按 v2 的顺序列出本场生效内容。
 * 这是给设置页/选择器看的完整文本；实际注入只追加可自定义部分。
 */
export function composePromptPreview(snapshot: PromptSnapshot, expertKey?: string): string {
  const sections: string[] = [PROTOCOL_BASELINE_TEXT]
  if (snapshot.enabled !== true) {
    sections.push('【提示词自定义】未启用：使用官方默认协议与标准回答格式。')
    if (snapshot.mode === 'redteam') {
      const style = snapshot.redteamStyleText ?? ''
      if (style.trim() !== '') sections.push(`【红队风格】\n${style.trim()}`)
    }
  } else {
    const publicSelection = selectPublicFragments(snapshot, expertKey)
    const publicSection = publicSelection.overridden && publicSelection.fragments.length === 0
      ? '【专家专属片段】\n（该专家覆盖为空：不启用任何公共片段）'
      : fragmentSection(publicSelection.overridden ? '专家专属片段' : '公共片段', publicSelection.fragments)
    if (publicSection !== '') sections.push(publicSection)

    // 共享预览（未指定专家）时，把逐专家覆盖也显示出来，避免“选了但预览里看不到”。
    if (expertKey === undefined) {
      for (const key of Object.keys(snapshot.perExpert ?? {}).sort()) {
        const own = selectPublicFragments(snapshot, key)
        const section = own.fragments.length === 0
          ? `【专家专属片段：${key}】\n（该专家覆盖为空：不启用任何公共片段）`
          : fragmentSection(`专家专属片段：${key}`, own.fragments)
        if (section !== '') sections.push(section)
      }
    }

    const charterSection = fragmentSection('会议总纲片段', selectCharterFragments(snapshot))
    if (charterSection !== '') sections.push(charterSection)

    const format = snapshot.answerFormatText ?? ''
    if (format.trim() !== '') sections.push(`【回答格式】\n${format.trim()}`)
    if (snapshot.mode === 'redteam') {
      const style = snapshot.redteamStyleText ?? ''
      if (style.trim() !== '') sections.push(`【红队风格】\n${style.trim()}`)
    }
  }
  return sections.join('\n\n')
}

/**
 * 实际注入到单个专家 persona 的自定义段（片段 → 专家覆盖 → 回答格式）。
 * 未启用自定义时返回空串，保证旧会议/旧路径逐字不变。
 */
export function composeNodePromptAddon(snapshot: PromptSnapshot | undefined, nodeKey: string): string {
  if (snapshot === undefined || snapshot.enabled !== true) return ''
  const sections: string[] = []
  const publicSelection = selectPublicFragments(snapshot, nodeKey)
  const publicSection = fragmentSection(publicSelection.overridden ? '专家专属提示词片段' : '提示词片段', publicSelection.fragments)
  if (publicSection !== '') sections.push(publicSection)
  const format = snapshot.answerFormatText ?? ''
  if (format.trim() !== '') sections.push(`【回答格式】\n${format.trim()}`)
  return sections.length === 0 ? '' : `\n\n${sections.join('\n\n')}`
}

/** 会议总纲补充片段（放在既有安全红线之后、红队协议之前，保持原小节编号）。 */
export function composeCharterSupplement(snapshot: PromptSnapshot | undefined): string {
  if (snapshot?.enabled !== true) return ''
  return fragmentSection('会议总纲补充（可选片段）', selectCharterFragments(snapshot))
}

/** 红队风格在总纲中的追加行（情绪化才有额外行，客观陈述保持原样）。 */
export function composeRedteamStyleLine(snapshot: PromptSnapshot | undefined): string {
  if (snapshot === undefined || snapshot.mode !== 'redteam') return ''
  const text = (snapshot.redteamStyleText ?? '').trim()
  return text === '' ? '' : `- ${text}`
}

export interface BuildPromptSnapshotInput {
  selection: PromptSelection
  /** 当前资产目录里的全部片段（含未选中的，用于解析 defaultOn 与过滤脏 id）。 */
  fragments: readonly PromptSnapshotFragment[]
  mode: MeetingMode
  now?: number
}

function sanitizeIds(value: unknown, max = 200): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: string[] = []
  for (const item of value) {
    if (out.length >= max) break
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (id === '' || out.includes(id)) continue
    out.push(id.slice(0, 128))
  }
  return out
}

function sanitizePerExpert(value: unknown): Record<string, string[]> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: Record<string, string[]> = {}
  let count = 0
  for (const [rawKey, rawIds] of Object.entries(value as Record<string, unknown>)) {
    if (count >= 32) break
    const key = rawKey.trim()
    if (key === '') continue
    const ids = sanitizeIds(rawIds, 200)
    if (ids === undefined) continue
    out[key.slice(0, 64)] = ids
    count += 1
  }
  return Object.keys(out).length === 0 ? undefined : out
}

/**
 * 把一次选择与当前片段正文冻结成 `PromptSnapshot`。
 * 已冻结的文本之后不再回查资产目录，因此创建会议后修改提示词库不会影响已开会议。
 */
export function buildPromptSnapshot(input: BuildPromptSnapshotInput): PromptSnapshot {
  const enabled = input.selection.enabled === true
  const catalog = input.fragments
  const byId = new Map(catalog.map((fragment) => [fragment.id, fragment]))
  const defaultPersonaIds = catalog
    .filter((fragment) => fragment.defaultOn === true && (fragment.category === 'persona' || fragment.category === 'redteam'))
    .map((fragment) => fragment.id)
  const defaultCharterIds = catalog
    .filter((fragment) => fragment.defaultOn === true && fragment.category === 'charter')
    .map((fragment) => fragment.id)

  const answerFormatRaw = input.selection.answerFormat
  const answerFormat = enabled && isAnswerFormat(answerFormatRaw) ? answerFormatRaw : 'standard'
  const customAnswerFormat = answerFormat === 'custom'
    ? (typeof input.selection.customAnswerFormat === 'string' ? input.selection.customAnswerFormat.trim().slice(0, 4000) : '')
    : undefined
  const redteamStyle = input.selection.redteamStyle === 'emotional' ? 'emotional' : 'objective'
  const redteamText = redteamStyleGuidance(redteamStyle)

  if (!enabled) {
    return {
      enabled: false,
      mode: input.mode,
      answerFormat: 'standard',
      redteamStyle,
      ...(redteamText === '' ? {} : { redteamStyleText: redteamText }),
      fragments: [],
      text: composePromptPreview({
        enabled: false,
        mode: input.mode,
        answerFormat: 'standard',
        redteamStyle,
        ...(redteamText === '' ? {} : { redteamStyleText: redteamText }),
        fragments: [],
        text: '',
        frozenAt: 0,
      }),
      frozenAt: input.now ?? Date.now(),
    }
  }

  const fragmentIdsRaw = sanitizeIds(input.selection.fragmentIds)
  const charterIdsRaw = sanitizeIds(input.selection.charterFragmentIds)
  const fragmentIds = (fragmentIdsRaw ?? defaultPersonaIds).filter((id) => {
    const fragment = byId.get(id)
    return fragment !== undefined && (fragment.category === 'persona' || fragment.category === 'redteam')
  })
  const charterFragmentIds = (charterIdsRaw ?? defaultCharterIds).filter((id) => byId.get(id)?.category === 'charter')
  const perExpert = sanitizePerExpert(input.selection.perExpert)
  const selectedIds = new Set<string>([...fragmentIds, ...charterFragmentIds])
  for (const ids of Object.values(perExpert ?? {})) {
    for (const id of ids) selectedIds.add(id)
  }
  const frozenFragments: PromptSnapshotFragment[] = catalog
    .filter((fragment) => selectedIds.has(fragment.id))
    .map((fragment) => ({
      id: fragment.id,
      name: fragment.name,
      ...(fragment.description === undefined ? {} : { description: fragment.description }),
      category: fragment.category,
      appliesTo: fragment.appliesTo ?? 'all',
      defaultOn: fragment.defaultOn === true,
      order: fragment.order ?? 0,
      text: fragment.text,
    }))

  const formatText = answerFormatText(answerFormat, customAnswerFormat ?? '')
  const snapshot: PromptSnapshot = {
    enabled: true,
    mode: input.mode,
    answerFormat,
    ...(customAnswerFormat === undefined ? {} : { customAnswerFormat }),
    ...(formatText === '' ? {} : { answerFormatText: formatText }),
    fragmentIds,
    charterFragmentIds,
    redteamStyle,
    ...(redteamText === '' ? {} : { redteamStyleText: redteamText }),
    ...(perExpert === undefined ? {} : { perExpert }),
    fragments: frozenFragments,
    text: '',
    frozenAt: input.now ?? Date.now(),
  }
  snapshot.text = composePromptPreview(snapshot)
  return snapshot
}
