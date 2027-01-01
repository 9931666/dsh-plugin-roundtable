/**
 * RoundTable topology tab: the "圆桌会议" conversation view.
 *
 * Minimal two-column layout:
 *   - main: meeting header (title/badges/budget) → topology canvas (captain
 *     anchor, ring of expert nodes with brand avatars, directed edges) →
 *     collapsible aggregation-gateway digest.
 *   - sidebar: expert status list, role breakdown, knowledge-base skeleton,
 *     recent-utterance activity log, and file outputs (none yet).
 *
 * The tab lists ALL meetings in the workspace (no session filter), so past
 * meetings stay visible across session switches, plugin updates and restarts;
 * a switcher dropdown is shown when more than one meeting exists.
 *
 * @module dsh-plugin-roundtable/client/RoundTableView
 */

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type * as React from 'react'
import type { SessionId } from '@deepseek-ai/dsh-client-connection/client'
import type { RpcCaller, WireEdge, WireKbListing, WireMeeting, WireNode, WireProviderOption, WireRolePreset, WireRoleSquad } from './wire.ts'
import { fetchMeetings } from './wire.ts'
import type { RoundTableKey } from './locales.ts'
import { hasReasoning, parseSpeech } from './speech.ts'
import { BRAND_LOGOS } from './brand-logos.generated.ts'
import { InlineIcon } from './icons.tsx'
import { MeetingDeleteButton } from './MeetingDeleteButton.tsx'
import { ToolLibraryDialog } from './ToolLibrarySettings.tsx'
import { KbIndexReminder } from './KbIndexReminder.tsx'
import { KB_INDEX_FILE_NAMES } from '../kb-index-template.ts'
import styles from './RoundTableView.module.css'

export interface RoundTableViewInjected {
  rpc: RpcCaller
  /** Locale-bound translator for the roundtable namespace. */
  t: (key: string) => string
}

export interface RoundTableViewProps extends RoundTableViewInjected {
  sessionId: SessionId
  /**
   * 受控会议快照与选中态（全局面板用）。
   *
   * 全局面板已经在左侧列出会议，用户从那里选；视图**不得**再渲染一套自己的
   * 会议选择器。外部传入 `providedMeetings` 后，`controlledMeetingId` 是唯一
   * 数据来源。缺省（会话标签页）仍保留顶部下拉，行为不变。
   */
  controlledMeetingId?: string
  /**
   * 外部已提供的会议快照（全局面板用）。
   *
   * 给定时本组件**不再自己轮询**：`/state` 每 1s 对每个工作区全量读盘，而
   * 全局面板已经在按自己的节奏拉同一份数据并把结果传下来。两处各自拉一次全量
   * 是纯浪费（M3）。缺省（会话标签页）行为完全不变：自己按 1s 轮询。
   */
  providedMeetings?: WireMeeting[]
  /** 某场会议已被删除：请上层立即刷新自己的会议列表（仅受控模式）。 */
  onMeetingDeleted?: (meetingId: string) => void
  /**
   * 标题行最前面的节点（全局面板在左栏收起时把圆桌 logo 展开按钮放这里）。
   * 不传 = 原样；会话标签页永远不传。
   */
  leading?: React.ReactNode
  /**
   * 标题行最右侧的节点（全局面板把「工作区/刷新/删除」三个按钮放这里，
   * 与会议标题同一水平带）。不传 = 原样。
   */
  trailing?: React.ReactNode
}

interface Point { x: number; y: number }

interface EdgeMenuState {
  x: number
  y: number
  meetingId: string
  edge: WireEdge
}

interface DragState {
  from: string
  meetingId: string
  x: number
  y: number
}

/** 节点半径（px）：与 `.node` 的 84px 直径一致。连线端点、环形最小半径都靠它，
 *  改节点尺寸时必须同步改这里，否则线会插进节点内部。 */
const NODE_RADIUS = 42

/** Provider → brand avatar (logo image if bundled, else abbreviation + brand color). */
const PROVIDER_BRAND: Array<{ key: string; match: RegExp; abbr: string; color: string; dark?: boolean }> = [
  { key: 'zai', match: /^zai\b|zai\//i, abbr: 'ZAI', color: '#3859FF' },
  { key: 'deepseek', match: /deepseek/i, abbr: 'DS', color: '#4D6BFE' },
  { key: 'glm', match: /glm|zhipu|z\.ai|智谱/i, abbr: 'GLM', color: '#3859FF' },
  { key: 'openai', match: /openai|gpt/i, abbr: 'GPT', color: '#10A37F' },
  { key: 'claude', match: /anthropic|claude/i, abbr: 'CLD', color: '#D97757' },
  { key: 'qwen', match: /qwen|通义/i, abbr: 'QW', color: '#6E56CF' },
  { key: 'kimi', match: /moonshot|kimi/i, abbr: 'KM', color: '#16181D', dark: true },
  { key: 'gemini', match: /gemini/i, abbr: 'GM', color: '#4285F4' },
  { key: 'minimax', match: /minimax/i, abbr: 'MX', color: '#0A0A0A' },
]

/** Brand avatar for a provider: bundled logo (data URL) when available, else abbr + color. */
function providerBrand(provider: string): { abbr: string; color: string; logo?: string; dark?: boolean } {
  for (const brand of PROVIDER_BRAND) {
    if (!brand.match.test(provider)) continue
    return { abbr: brand.abbr, color: brand.color, logo: BRAND_LOGOS[brand.key], dark: brand.dark }
  }
  const abbr = provider.replace(/[^a-zA-Z0-9]/g, '').slice(0, 2).toUpperCase() || '?'
  return { abbr, color: '#8a8a8a' }
}

/** CSS custom properties driving one message pulse from `from` to `to`. */
function flowStyle(from: Point, to: Point): CSSProperties {
  return {
    '--rt-fx': `${from.x}px`,
    '--rt-fy': `${from.y}px`,
    '--rt-tx': `${to.x}px`,
    '--rt-ty': `${to.y}px`,
  } as CSSProperties
}

/** Ring layout for one meeting inside a canvas of the given size. */
function layoutPositions(size: { w: number; h: number }, meeting: WireMeeting): Map<string, Point> {
  const positions = new Map<string, Point>()
  // Fall back to a sane canvas when the host container has not measured yet
  // (flex under a still-unsized slot reports 0 box). Without this, the ring
  // is empty on first paint and stays blank until a resize tick arrives —
  // the classic "topology is a big empty box" bug. A fixed default means the
  // nodes always have coordinates and the real size corrects them on the
  // next measure, mirroring the subagent-tree view which never goes blank.
  const w = size.w > 0 ? size.w : 900
  const h = size.h > 0 ? size.h : 480
  positions.set('captain', { x: Math.max(64, w * 0.10), y: h * 0.5 })
  positions.set('aggregator', { x: Math.max(150, w * 0.33), y: h * 0.5 })
  const nodes = meeting.nodes
  // 节点环占据画布右侧约 78% 的宽度，并**按可用高度铺开**：内边距只留一个
  // 节点半径 + 一圈呼吸空间，避免高画布时上下各空掉一半（"拓扑图下面一大
  // 片空白"）。宽度仍是硬约束，所以半径取两者的较小值。
  const centerX = w * 0.78
  const centerY = h * 0.5
  const radius = Math.max(
    NODE_RADIUS + 12,
    Math.min(w * 0.20, h * 0.5 - NODE_RADIUS - 18),
  )
  nodes.forEach((node, index) => {
    const angle = -Math.PI / 2 + (index / Math.max(1, nodes.length)) * Math.PI * 2
    positions.set(node.key, {
      x: centerX + Math.cos(angle) * radius,
      y: centerY + Math.sin(angle) * radius,
    })
  })
  return positions
}

/** SVG arrowhead polygon points at (x, y) pointing along `angle`. */
function arrowPoints(x: number, y: number, angle: number, size = 7): string {
  const tip = { x, y }
  const back = {
    x: x - Math.cos(angle) * size,
    y: y - Math.sin(angle) * size,
  }
  const spread = size * 0.62
  const left = {
    x: back.x - Math.sin(angle) * spread,
    y: back.y + Math.cos(angle) * spread,
  }
  const right = {
    x: back.x + Math.sin(angle) * spread,
    y: back.y - Math.cos(angle) * spread,
  }
  return `${tip.x},${tip.y} ${left.x},${left.y} ${right.x},${right.y}`
}

/** 缺陷 6：一条边在「同一源 / 同一汇的扇形束」里的位置。过去 renderEdge 与
 *  edgeCurveGeometry 各自对 meeting.edges 做 4 次全表扫描，逐边叠加成 O(E²)；
 *  现在由 edgeFanTable 一次性建表（O(E)），两处都只查表。 */
interface EdgeFan { fromDegree: number; fromIndex: number; toDegree: number; toIndex: number }

const ZERO_FAN: EdgeFan = { fromDegree: 0, fromIndex: 0, toDegree: 0, toIndex: 0 }

/** Quadratic-bezier geometry for one edge, shared by the renderer (which
 *  draws the path) and the delete dot (which must sit on the curve's true
 *  midpoint, i.e. the point at t=0.5 — not the control point). */
function edgeCurveGeometry(
  edge: WireEdge,
  positions: Map<string, Point>,
  fan: EdgeFan,
): { x1: number; y1: number; x2: number; y2: number; cx: number; cy: number; path: string; mx: number; my: number } | null {
  const from = positions.get(edge.from)
  const to = positions.get(edge.to)
  if (from === undefined || to === undefined) return null
  const synthetic = edge.id.startsWith('synthetic:')
  const dx = to.x - from.x
  const dy = to.y - from.y
  const len = Math.max(1, Math.hypot(dx, dy))
  const ux = dx / len
  const uy = dy / len
  const { fromDegree, fromIndex, toDegree, toIndex } = fan
  const hubFrom = edge.from === 'captain' || edge.from === 'aggregator'
  const hubTo = edge.to === 'captain' || edge.to === 'aggregator'
  const baseAngle = Math.atan2(uy, ux)
  const startAngle = baseAngle
    + (hubFrom ? (fromIndex - (fromDegree - 1) / 2) * 0.09 : fromDegree > 1 ? (fromIndex - (fromDegree - 1) / 2) * 0.16 : 0)
  const endAngle = baseAngle
    + (hubTo ? (toIndex - (toDegree - 1) / 2) * 0.09 : toDegree > 1 ? (toIndex - (toDegree - 1) / 2) * 0.16 : 0)
  const x1 = from.x + Math.cos(startAngle) * NODE_RADIUS
  const y1 = from.y + Math.sin(startAngle) * NODE_RADIUS
  const x2 = to.x + Math.cos(endAngle) * NODE_RADIUS
  const y2 = to.y + Math.sin(endAngle) * NODE_RADIUS
  const midX = (x1 + x2) / 2
  const midY = (y1 + y2) / 2
  const nx = -(y2 - y1)
  const ny = x2 - x1
  const nlen = Math.max(1, Math.hypot(nx, ny))
  const bow = synthetic ? 0.2 : 0.24
  const cx = midX + (nx / nlen) * nlen * bow
  const cy = midY + (ny / nlen) * nlen * bow
  const path = `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`
  // Point on the curve at t=0.5 — the visual midpoint the delete dot should sit on.
  const mx = 0.25 * x1 + 0.5 * cx + 0.25 * x2
  const my = 0.25 * y1 + 0.5 * cy + 0.25 * y2
  return { x1, y1, x2, y2, cx, cy, path, mx, my }
}

/**
 * A2：节点状态如实反映「持久子代理」的生命周期，而不是自造一个执行状态机。
 *
 * 宿主侧 `reconcileNodeLiveness()` 只产出 running / idle / ready（外加
 * unspawned 与 removed）——**没有 done / failed**，因为子代理跑完一轮回到
 * idle 之后仍可被再次唤醒。这里逐值如实翻译；未知值一律落到"就绪"，
 * 绝不显示"已完成 / 已失败"这种会让用户以为节点已经死掉的说法。
 */
function nodeStatusLabel(node: WireNode, translate: (key: string) => string): string {
  if (node.status === 'removed' || node.activity === 'removed') return translate('activityRemoved')
  if (node.activity === 'running') return translate('activityRunning')
  if (node.activity === 'idle') return translate('activityIdle')
  if (node.activity === 'unspawned') return translate('activityUnspawned')
  if (node.activity === 'missing') return translate('activityMissing')
  return translate('activityReady')
}

/** 专家列表排序权重：工作中(0) < 就绪/待唤醒(1) < 已退出(3，置底)。 */
function nodeListRank(node: { status: string; activity?: string }): number {
  if (node.status === 'removed' || node.activity === 'removed') return 3
  if (node.activity === 'running') return 0
  return 1
}

/** 来源对话短号前缀（显示在会议切换下拉里，区分不同对话开的会议）。
 *  `export` 是为了让全局只读面板（RoundTablePanel）复用同一套文案，避免两处
 *  各写一份短号规则后逐渐漂移。 */
export function sourcePrefix(captainSessionId: string): string {
  if (captainSessionId === '') return '对话'
  return `对话-${captainSessionId.slice(0, 4)}`
}

/** 账本里一条主张的归类标签（与 host `CLAIM_KIND_LABEL` 语义一致）。 */
function claimKindLabel(kind: string, translate: (key: RoundTableKey) => string): string {
  if (kind === 'risk') return translate('claimKindRisk')
  if (kind === 'question') return translate('claimKindQuestion')
  return translate('claimKindProposal')
}

/**
 * 「思考路径」展开区：把一条发言拆成 状态 / 推理 / 下一步。
 *
 * ## 为什么值得单独做一个区块
 *
 * 在这场会议里，用户真正想看的是**专家为什么这么说**，而此前界面上只有压缩后的
 * 结论（`extractCore` 过）。推理过程在进入浏览器之前就被丢掉了 —— 于是
 * "专家说 X"看得见，"专家凭什么说 X"看不见。
 *
 * ## 展示顺序是故意的
 *
 * **推理在前、状态在后**：`[当前状态]` 是"它当时在干什么"，是上下文；
 * 推理是"结论怎么来的"，才是用户要读的东西。把状态放前面会让人先读一段
 * 无关紧要的进度说明。
 */
function SpeechPathView(props: {
  full: string
  labels: { reasoning: string; status: string; next: string; unavailable: string }
}): React.JSX.Element {
  const parts = parseSpeech(props.full)
  if (props.full === '') {
    return <div className={styles.speechPathEmpty}>{props.labels.unavailable}</div>
  }
  return (
    <div className={styles.speechPath}>
      {hasReasoning(parts) ? (
        <div className={styles.speechPathBlock}>
          <div className={styles.speechPathLabel}>{props.labels.reasoning}</div>
          <div className={styles.speechPathText}>{parts.reasoning}</div>
        </div>
      ) : null}
      {parts.status !== '' ? (
        <div className={styles.speechPathBlock}>
          <div className={styles.speechPathLabel}>{props.labels.status}</div>
          <div className={styles.speechPathTextMuted}>{parts.status}</div>
        </div>
      ) : null}
      {parts.next !== '' ? (
        <div className={styles.speechPathBlock}>
          <div className={styles.speechPathLabel}>{props.labels.next}</div>
          <div className={styles.speechPathTextMuted}>{parts.next}</div>
        </div>
      ) : null}
    </div>
  )
}

/** 与 host 端 sanitizeKey 一致：把显示名转成会议内稳定的节点 key。 */
function sanitizeKey(value: string): string {
  const cleaned = value.trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned === '' ? '' : cleaned
}

/** 人类可读的文件大小（B/KB/MB）。 */
function formatKbSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

/** 品牌头像：有 logo 图片则圆形显示，否则品牌色块 + 缩写。 */
function brandAvatar(brand: { abbr: string; color: string; logo?: string; dark?: boolean }, size: 'node' | 'list'): React.JSX.Element {
  const cls = size === 'node' ? styles.avatar : styles.agentAvatar
  // 透明 logo 垫白底保证彩色 logo 清晰；深色 logo（Kimi/MiniMax 深色系）垫深底避免白字隐形。
  const background = brand.logo === undefined
    ? brand.color
    : (brand.dark ? '#16181D' : '#ffffff')
  return (
    <div className={cls} style={{ background }}>
      {brand.logo !== undefined
        ? <img className={styles.avatarImg} src={brand.logo} alt={brand.abbr} title={brand.abbr} />
        : size === 'node'
          ? <span className={styles.avatarAbbr}>{brand.abbr}</span>
          : <span className={styles.agentAbbr}>{brand.abbr}</span>}
    </div>
  )
}

export function RoundTableView(props: RoundTableViewProps): React.JSX.Element {
  const { sessionId, rpc, t: translate } = props
  // The `sessionId` prop is kept for slot-interface compatibility, but the
  // tab queries ALL meetings in the workspace (no session filter): past
  // meetings stay visible across session switches, updates and restarts.
  const [meetings, setMeetings] = useState<WireMeeting[]>([])
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined)
  const [expandedTask, setExpandedTask] = useState<string | null>(null)
  const [manageOpen, setManageOpen] = useState(false)
  const [providers, setProviders] = useState<WireProviderOption[]>([])
  const [modelsLoaded, setModelsLoaded] = useState(false)
  const [form, setForm] = useState<{ name: string; role: string; provider: string; model: string }>({ name: '', role: '', provider: '', model: '' })
  // B3：设置页维护的角色预设（只读镜像，用于"选中即填充"）。
  const [presetList, setPresetList] = useState<WireRolePreset[]>([])
  // B3+：阵容预设（一次加入多位专家）。同样是全局偏好，开会中途改设置即生效。
  const [squadList, setSquadList] = useState<WireRoleSquad[]>([])
  // A1：画布图例的显示开关（全局偏好，默认显示）。图例上的叉号与设置页的开关
  // 是同一份状态的两端 —— 关掉之后必须还能找回来，否则"删除"就变成了单向操作。
  const [legendHidden, setLegendHidden] = useState(false)
  const [kbOpen, setKbOpen] = useState(false)
  const [kbPathInput, setKbPathInput] = useState('')
  const [kbListing, setKbListing] = useState<WireKbListing | null>(null)
  const [kbContentChanged, setKbContentChanged] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [toolLibraryOpen, setToolLibraryOpen] = useState(false)
  /** 当前展开了「思考路径」的那条发言 id（同时只展开一条，避免右栏被撑爆）。 */
  const [expandedSpeech, setExpandedSpeech] = useState<string | undefined>(undefined)
  // C2 驳回必填理由：当前正在填写驳回理由的观点 id（null = 无进行中的驳回输入）。
  const [rejectingId, setRejectingId] = useState<string | null>(null)
  const [rejectDraft, setRejectDraft] = useState('')
  // 失败状态：**保留原因**，不只是布尔。
  //
  // 早先这里只有 `fetchFailed: boolean`，两处 `catch {}` 把 HTTP 状态与错误
  // 消息全部丢掉。用户看到「拉取失败，正在重试…」时没有任何可操作信息，也报不
  // 出问题（M2）。现在把原因存下来并显示，同时连续失败时降频，避免每 1s 打一次
  // 已经坏掉的接口。
  const [fetchFailed, setFetchFailed] = useState(false)
  const [fetchError, setFetchError] = useState('')
  /** 连续失败次数（成功一次即清零），用于指数退避。 */
  const failStreak = useRef(0)
  const [menu, setMenu] = useState<EdgeMenuState | null>(null)
  const [drag, setDrag] = useState<DragState | null>(null)
  // 缺陷 5：拖拽的最新坐标放 ref —— mousemove 读它并同步更新，setDrag 只按 rAF 帧率走，
  // 于是「落点判定」用的永远是真实指针位置，而渲染不会按鼠标事件频率重建整棵树。
  const dragRef = useRef<DragState | null>(null)
  // 缺陷 4：端口的键盘连线起点（null = 未选中）。鼠标拖拽路径与它完全无关。
  const [kbConnectFrom, setKbConnectFrom] = useState<string | null>(null)
  const [toast, setToast] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [hoverEdgeId, setHoverEdgeId] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(true)
  // R3：右栏面板可见性（设置页持久化的"点圆圈决定显示"）。
  const [hiddenPanels, setHiddenPanels] = useState<string[]>([])
  // E1/E4：反馈开关（设置页持久化；默认开）。未知时先假设开，取到偏好后校正。
  const [feedbackEnabled, setFeedbackEnabled] = useState(true)
  // 已询问过反馈的会议 id（localStorage 记忆，避免每次轮询都弹）。
  const [askedFeedback, setAskedFeedback] = useState<Set<string>>(() => {
    try {
      const raw = window.localStorage.getItem('roundtable:feedback-asked')
      const list = raw === null ? [] : JSON.parse(raw) as unknown
      return new Set(Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : [])
    } catch {
      return new Set()
    }
  })
  // 正在询问反馈的会议 id（null = 无）。
  const [askFeedbackFor, setAskFeedbackFor] = useState<string | null>(null)
  const [feedbackNote, setFeedbackNote] = useState('')
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const containerRef = useRef<HTMLDivElement | null>(null)
  const hoverTimer = useRef<number | null>(null)

  // Reveal an edge's delete dot and KEEP it revealed briefly after the pointer
  // leaves the edge path, so the user can glide from the line onto the dot
  // (which sits at the curve's midpoint) without it vanishing. Entering the
  // dot cancels the pending clear.
  const setHoverEdge = useCallback((id: string): void => {
    if (hoverTimer.current !== null) {
      window.clearTimeout(hoverTimer.current)
      hoverTimer.current = null
    }
    setHoverEdgeId(id)
  }, [])
  const clearHoverEdge = useCallback((id: string): void => {
    if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current)
    hoverTimer.current = window.setTimeout(() => {
      setHoverEdgeId((current) => (current === id ? null : current))
      hoverTimer.current = null
    }, 180)
  }, [])

  /** 成功一次就把失败状态与退避计数清零。 */
  const noteFetchOk = useCallback((): void => {
    failStreak.current = 0
    setFetchFailed(false)
    setFetchError('')
  }, [])

  /** 记一次失败：保留可读原因，并累计退避次数。 */
  const noteFetchFailed = useCallback((error: unknown): void => {
    failStreak.current += 1
    setFetchFailed(true)
    setFetchError(error instanceof Error ? error.message : String(error))
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const next = await fetchMeetings(showAll ? undefined : String(sessionId))
      setMeetings(next)
      noteFetchOk()
    } catch (error: unknown) {
      noteFetchFailed(error)
    }
  }, [sessionId, showAll, noteFetchOk, noteFetchFailed])

  // Load the 互通 preference once; it decides whether this tab lists every
  // meeting in the workspace (on) or only meetings this conversation started.
  // `hiddenPanels` (R3) additionally picks which right-column panels show.
  useEffect(() => {
    void rpc<{ showAllMeetings?: boolean; feedbackEnabled?: boolean; hiddenPanels?: string[]; rolePresets?: WireRolePreset[]; squads?: WireRoleSquad[]; legendHidden?: boolean }>('roundtable/prefs.get', {})
      .then((result) => {
        if (result.ok) {
          if (typeof result.value?.showAllMeetings === 'boolean') setShowAll(result.value.showAllMeetings)
          if (typeof result.value?.feedbackEnabled === 'boolean') setFeedbackEnabled(result.value.feedbackEnabled)
          if (Array.isArray(result.value?.hiddenPanels)) setHiddenPanels(result.value.hiddenPanels)
          if (Array.isArray(result.value?.rolePresets)) setPresetList(result.value.rolePresets)
          if (Array.isArray(result.value?.squads)) setSquadList(result.value.squads)
          if (typeof result.value?.legendHidden === 'boolean') setLegendHidden(result.value.legendHidden)
        }
      })
      .catch(() => undefined)
  }, [rpc])

  /** R3：右栏面板的类名 —— 被用户在设置里关掉的面板加 hidden 类。 */
  const panelClass = (id: string): string =>
    [styles.panel, hiddenPanels.includes(id) ? styles.panelHidden : ''].filter(Boolean).join(' ')

  // 外部提供的快照优先：全局面板把同一份数据下传时，本组件不再自己轮询（M3）。
  const externalMeetings = props.providedMeetings
  const usingExternal = Array.isArray(externalMeetings)

  // Poll the snapshot，失败时指数退避。
  //
  // 为什么不是固定 1s：接口已经坏掉（插件未启用 / 路由 404 / 网络断）时，
  // 每秒重试一次只会刷满控制台与宿主日志，用户体验没有任何改善。连续失败 3 次
  // 后退到 5s，再往后退到 15s；一旦成功立刻回到 1s。
  useEffect(() => {
    // 外部提供快照时不轮询：数据由上层驱动（见 `providedMeetings` 的说明）。
    if (usingExternal) return
    let alive = true
    let inflight = false
    let timer: number | undefined
    const schedule = (): void => {
      const failures = failStreak.current
      // 页面在后台时不必维持 1s：标签页看不见，快照再新也没人看。
      // 降到 15s（不是停表）是为了回到前台时数据**已经接近最新**，
      // 而不是先看到一分钟前一帧。恢复可见时立即补拉一次。
      const base = document.visibilityState === 'hidden' ? 15000 : 1000
      const delay = failures >= 5 ? 15000 : failures >= 3 ? 5000 : base
      timer = window.setTimeout(() => { void tick() }, delay)
    }
    const tick = async (): Promise<void> => {
      if (inflight) return
      inflight = true
      try {
        const next = await fetchMeetings(showAll ? undefined : String(sessionId))
        if (alive) {
          setMeetings(next)
          noteFetchOk()
        }
      } catch (error: unknown) {
        if (alive) noteFetchFailed(error)
      } finally {
        inflight = false
        if (alive) schedule()
      }
    }
    // 可见性变化：切回前台立刻拉一次（用户刚看到界面，等一个轮询周期不合适）。
    const onVisibility = (): void => {
      if (!alive || document.visibilityState !== 'visible') return
      if (timer !== undefined) window.clearTimeout(timer)
      void tick()
    }
    document.addEventListener('visibilitychange', onVisibility)
    void tick()
    return () => {
      alive = false
      document.removeEventListener('visibilitychange', onVisibility)
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [sessionId, showAll, noteFetchOk, noteFetchFailed, usingExternal])

  // Measure the canvas with a hard fallback. Some host containers report a
  // 0 box on first paint (flex under a yet-unsized slot), which would leave
  // the topology empty; we fall back to a sane default so nodes always have
  // coordinates, then correct to the real size once the layout settles.
  useEffect(() => {
    const container = containerRef.current
    if (container === null) return
    const measure = (): void => {
      const w = container.clientWidth
      const h = container.clientHeight
      const next = { w: w > 0 ? w : 900, h: h > 0 ? h : 480 }
      setSize((previous) => (previous.w === next.w && previous.h === next.h ? previous : next))
    }
    measure()
    const raf = window.requestAnimationFrame(measure)
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => {
      window.cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [])

  // Close the context menu on any click elsewhere.
  useEffect(() => {
    if (menu === null) return
    const close = (): void => setMenu(null)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [menu])

  // Auto-dismiss the connect-result toast after a short beat.
  useEffect(() => {
    if (toast === null) return
    const timer = window.setTimeout(() => setToast(null), 3000)
    return () => window.clearTimeout(timer)
  }, [toast])

  // 展示的会议列表：全局受控面板下传优先，标签页用自己的轮询结果。
  const shownMeetings = usingExternal ? externalMeetings as WireMeeting[] : meetings
  // 受控模式（全局面板）的唯一选中来源是上层；标签页继续用本地 selectedId。
  const controlledId = usingExternal ? props.controlledMeetingId : undefined
  const meeting = shownMeetings.find((candidate) => candidate.id === (usingExternal ? controlledId : selectedId)) ?? shownMeetings[0]

  /**
   * 会话切换时清掉选中态。
   *
   * 宿主会在**同一个 slot 实例**里换 `sessionId`（React 复用组件，不会重新
   * 挂载）。若这时 `selectedId` 仍指向上一个会话选过的会议、而新会话的列表里
   * 没有它，上面的 `?? meetings[0]` 就会**静默回落到别的对话的会议**——用户
   * 看着自己的对话，操作（尤其是删除按钮）却作用在别人的会议上（M1）。
   * 清空之后语义回到"当前列表的第一场"，并且下拉框显示的是真实选中的那场。
   */
  const lastSessionId = useRef(sessionId)
  useEffect(() => {
    if (lastSessionId.current === sessionId) return
    lastSessionId.current = sessionId
    setSelectedId(undefined)
  }, [sessionId])

  // E1：会议结束（status ended）且反馈开启、本会议尚未问过 → 弹轻量反馈。
  //
  // `feedbackAutoShown` 是必需的：`meeting` 每 1s 被新快照替换成新对象，effect
  // 因此每秒重跑；而"关掉弹窗"只把 `askFeedbackFor` 置 null、并不会写
  // `askedFeedback`（那是"已经评过分"）。少了这道 ref，用户一点关闭，下一秒
  // effect 又把同一个会议弹回来 —— 右下角反馈条永远关不掉。与评审弹窗用的是
  // 反馈条的"每个会议只自动弹一次"口径保留；评审记录窗口已改为只在用户
  // 点击徽标/按钮时打开，不再自动弹出（v2 §2.1）。
  const feedbackAutoShown = useRef<string | null>(null)
  useEffect(() => {
    if (meeting === undefined || !feedbackEnabled) return
    if (meeting.status !== 'ended') return
    if (askFeedbackFor !== null) return
    if (askedFeedback.has(meeting.id)) return
    if (feedbackAutoShown.current === meeting.id) return
    // 带评审的会议在评审窗口关闭后仍属 ended；统一在 ended 时问一次即可。
    feedbackAutoShown.current = meeting.id
    setAskFeedbackFor(meeting.id)
    setFeedbackNote('')
  }, [meeting, feedbackEnabled, askedFeedback, askFeedbackFor])

  const markFeedbackAsked = (meetingId: string): void => {
    const next = new Set(askedFeedback)
    next.add(meetingId)
    setAskedFeedback(next)
    try {
      window.localStorage.setItem('roundtable:feedback-asked', JSON.stringify([...next]))
    } catch {
      // Storage unavailable: keep in-memory only.
    }
  }

  // 提交反馈（E1/E3）：匿名结构化字段 + 可选一句说明。
  const submitFeedback = (rating: 'good' | 'meh' | 'bad'): void => {
    if (meeting === undefined || askFeedbackFor === null) return
    const target = shownMeetings.find((candidate) => candidate.id === askFeedbackFor)
    const note = feedbackNote.trim()
    void rpc<{ id: string }>('roundtable/feedback.append', {
      meetingId: askFeedbackFor,
      mode: target?.mode ?? meeting.mode,
      providers: target?.nodes.map((node) => node.provider).filter((value) => value !== '') ?? [],
      models: target?.nodes.map((node) => node.model).filter((value) => value !== '') ?? [],
      usedRounds: target?.budget.usedRounds ?? 0,
      usedTokens: target?.budget.usedTokens ?? 0,
      rating,
      note: note === '' ? undefined : note,
    })
      .then((result) => {
        if (result.ok) {
          markFeedbackAsked(askFeedbackFor)
          setAskFeedbackFor(null)
          setToast({ kind: 'ok', text: translate('feedbackAskSubmitted') })
        } else {
          setToast({ kind: 'err', text: result.error?.message ?? translate('feedbackAskFailed') })
        }
      })
      .catch(() => setToast({ kind: 'err', text: translate('feedbackAskFailed') }))
  }

  // 用户对观点表态（V0.2.2 三态：支持/驳回/取消；本地即时更新，RPC 持久化+通知主持人）。
  // 驳回必填理由（C2）：status='rejected' 时 rejectReason 必须非空，否则 RPC 拒绝。
  const setViewpointStatus = (viewpointId: string, status: 'pending' | 'endorsed' | 'rejected', rejectReason?: string): void => {
    if (meeting === undefined) return
    void rpc<{ changed: boolean; status: string }>('roundtable/review.setStatus', {
      meetingId: meeting.id,
      viewpointId,
      status,
      reject_reason: status === 'rejected' ? rejectReason : undefined,
    })
      .then((result) => {
        if (result.ok) {
          setMeetings((previous) => previous.map((candidate) => {
            if (candidate.id !== meeting.id || candidate.review === null) return candidate
            return {
              ...candidate,
              review: {
                ...candidate.review,
                viewpoints: candidate.review.viewpoints.map((viewpoint) =>
                  viewpoint.id === viewpointId
                    ? {
                        ...viewpoint,
                        status,
                        endorsed: status === 'endorsed',
                        rejected: status === 'rejected',
                        rejectReason: status === 'rejected' ? rejectReason : viewpoint.rejectReason,
                      }
                    : viewpoint,
                ),
              },
            }
          }))
          setToast({
            kind: 'ok',
            text: status === 'endorsed'
              ? translate('reviewSupportedToast')
              : status === 'rejected'
                ? translate('reviewRejectedToast')
                : translate('reviewPendingToast'),
          })
        } else {
          setToast({ kind: 'err', text: result.error?.message ?? translate('reviewEndorseFailed') })
        }
      })
      .catch(() => setToast({ kind: 'err', text: translate('reviewEndorseFailed') }))
  }

  const positions = useMemo(
    () => meeting === undefined ? new Map<string, Point>() : layoutPositions(size, meeting),
    [meeting, size],
  )

  // 缺陷 6：每条边的「出/入度 + 在扇形束里的序号」只扫一遍 meeting.edges 建成表
  // （O(E)），renderEdge 与 edgeRemoveDots 共用；过去两处各自逐边扫描全表 → O(E²)。
  // 序号语义与原实现逐字一致：度数 = 与该边同源（同汇）的边数；序号 = 在
  // meeting.edges 顺序中同源（同汇）分组内的下标。
  const edgeFanTable = useMemo(() => {
    const fans = new Map<string, EdgeFan>()
    if (meeting === undefined) return fans
    const outDegree = new Map<string, number>()
    const inDegree = new Map<string, number>()
    for (const edge of meeting.edges) {
      outDegree.set(edge.from, (outDegree.get(edge.from) ?? 0) + 1)
      inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1)
    }
    const outCursor = new Map<string, number>()
    const inCursor = new Map<string, number>()
    for (const edge of meeting.edges) {
      const fromIndex = outCursor.get(edge.from) ?? 0
      outCursor.set(edge.from, fromIndex + 1)
      const toIndex = inCursor.get(edge.to) ?? 0
      inCursor.set(edge.to, toIndex + 1)
      fans.set(edge.id, {
        fromDegree: outDegree.get(edge.from) ?? 0,
        fromIndex,
        toDegree: inDegree.get(edge.to) ?? 0,
        toIndex,
      })
    }
    return fans
  }, [meeting])

  // Top-layer delete dots for REAL edges: positioned at each edge's bezier
  // midpoint but rendered ABOVE the nodes (the SVG layer sits under the nodes,
  // so a dot at a midpoint that lands inside a node would be hidden). Shown
  // while that edge is hovered, and never for synthetic implied edges.
  const edgeRemoveDots = useMemo(() => {
    if (meeting === undefined) return []
    const dots: { id: string; cx: number; cy: number }[] = []
    for (const edge of meeting.edges) {
      if (edge.id.startsWith('synthetic:')) continue
      const geo = edgeCurveGeometry(edge, positions, edgeFanTable.get(edge.id) ?? ZERO_FAN)
      if (geo === null) continue
      dots.push({ id: edge.id, cx: geo.mx, cy: geo.my })
    }
    return dots
  }, [meeting, positions, edgeFanTable])

  // 缺陷 4/5 共用：连线 RPC 只此一处 —— 鼠标拖拽的 mouseup 与端口的键盘激活走同一条
  // 路径，避免键盘与鼠标两套实现各自漂移。
  /**
   * 会议所属工作区的显示名，随每个会议级 RPC 一起发给服务端（M8）。
   *
   * 快照里每场会议都带 `workspace`，而会议 id 由会议名派生——两个工作区完全可能
   * 有同名会议。服务端若只按"工作区候选顺序"猜归属，改的可能是**另一个工作区**
   * 的同名会议，表现为"连线改了但拓扑没变"。带上它服务端就只认这一个工作区。
   */
  const workspaceTag = (id: string): { workspace?: string } => {
    const target = shownMeetings.find((candidate) => candidate.id === id)
    return target === undefined || target.workspace === '' ? {} : { workspace: target.workspace }
  }

  const connectNodes = useCallback((from: string, to: string, meetingId: string): void => {
    if (from === to) return
    void rpc<unknown>('roundtable/edge.add', { meetingId, from, to, direction: 'forward', ...workspaceTag(meetingId) })
      .then((result) => {
        if (result.ok) {
          setToast({ kind: 'ok', text: `已连接 ${from} → ${to}` })
          void refresh()
        } else {
          setToast({ kind: 'err', text: result.error?.message ?? '连线失败' })
        }
      })
      .catch(() => setToast({ kind: 'err', text: '连线失败：无法连接会议服务' }))
  }, [rpc, refresh])

  // Drag-to-connect: follow the pointer and drop on a target node. All drag
  // coordinates are canvas-relative (node positions are canvas-relative too),
  // so the free end tracks the cursor exactly instead of drifting to a
  // self-chosen endpoint.
  //
  // Drop targeting is COORDINATE-based: we pick the nearest node position to
  // the release point (within a radius). This is robust against the cursor
  // landing on an edge path or port dot — DOM closest()/elementFromPoint can
  // miss the node under a line, which is exactly why user↔pm wiring failed
  // silently before. Coordinate hit-testing cannot be blocked by a line.
  //
  // 缺陷 5：mousemove 不再每个事件都 setDrag（那会按鼠标事件频率重建整棵子树，含边
  // 几何与时间戳），改为 rAF 合帧 —— 每帧最多一次 setState；最新坐标写在 dragRef 里，
  // 所以合帧不会让落点滞后。依赖数组也从 `drag` 换成「是否在拖拽」这个布尔量：原来
  // 每移动一像素就拆掉并重挂一对 window 监听器。
  const dragging = drag !== null
  useEffect(() => {
    if (!dragging) return
    let frame = 0
    let pending: { x: number; y: number } | null = null
    const flush = (): void => {
      frame = 0
      if (pending === null) return
      const next = pending
      pending = null
      setDrag((previous) => previous === null ? null : { ...previous, x: next.x, y: next.y })
    }
    const move = (event: MouseEvent): void => {
      const rect = containerRef.current?.getBoundingClientRect()
      const x = rect === undefined ? event.clientX : event.clientX - rect.left
      const y = rect === undefined ? event.clientY : event.clientY - rect.top
      // 命中判定用的坐标在这里同步记录（不经过 rAF），保证 mouseup 拿到真实落点。
      const current = dragRef.current
      if (current !== null) dragRef.current = { ...current, x, y }
      pending = { x, y }
      if (frame === 0) frame = window.requestAnimationFrame(flush)
    }
    const up = (): void => {
      const current = dragRef.current
      dragRef.current = null
      setDrag(null)
      if (current === null) return
      const from = current.from
      const meetingId = current.meetingId
      const x = current.x
      const y = current.y
      // Find the nearest node to the release point within a generous radius.
      let bestKey: string | null = null
      let bestDist = Number.POSITIVE_INFINITY
      const hitRadius = 70
      for (const [key, point] of positions) {
        const dist = Math.hypot(point.x - x, point.y - y)
        if (dist < bestDist) {
          bestDist = dist
          bestKey = key
        }
      }
      const to = bestKey
      if (to === null || to === from || bestDist > hitRadius) return
      connectNodes(from, to, meetingId)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    return () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      // 丢掉排队中的那一帧之前先应用它，避免「指针正好停下时线停在上一帧坐标」。
      if (frame !== 0) {
        window.cancelAnimationFrame(frame)
        flush()
      }
    }
  }, [dragging, connectNodes, positions])

  // Recent messages (≤3s old) drive a one-shot flow pulse along their edge.
  const activeMessages = useMemo(() => {
    if (meeting === undefined) return []
    const cutoff = Date.now() - 3000
    return (meeting.messages ?? []).filter((message) => message.ts >= cutoff).slice(0, 4)
  }, [meeting])

  const handleEdgeAction = useCallback((action: 'forward' | 'bidirectional' | 'remove'): void => {
    if (menu === null) return
    if (action === 'remove') {
      void rpc<unknown>('roundtable/edge.remove', { meetingId: menu.meetingId, edgeId: menu.edge.id, ...workspaceTag(menu.meetingId) })
        .then(() => refresh())
        .catch(() => undefined)
    } else {
      void rpc<unknown>('roundtable/edge.set', { meetingId: menu.meetingId, edgeId: menu.edge.id, direction: action, ...workspaceTag(menu.meetingId) })
        .then(() => refresh())
        .catch(() => undefined)
    }
    setMenu(null)
  }, [menu, refresh, rpc])

  // ---- Knowledge-base (阅览版) -----------------------------------------
  // The KB is a plain folder on disk: the UI only shows the path and lists
  // the first level (names/formats/sizes). File contents are never opened in
  // the UI — the captain reads and relays them to experts on demand.
  const loadKbList = useCallback((path: string): void => {
    if (meeting === undefined || path === '') return
    void rpc<WireKbListing>('roundtable/kb.list', { meetingId: meeting.id, ...workspaceTag(meeting.id) })
      .then((result) => {
        if (result.ok) {
          setKbListing(result.value)
        } else {
          setKbListing({ path: '', configured: false, error: result.error?.message ?? 'kb list failed', files: [] })
        }
      })
      .catch(() => setKbListing({ path: '', configured: false, error: 'kb list failed', files: [] }))
  }, [meeting, rpc])

  // M6：右栏知识库面板与知识库弹窗共用一级目录列表；只有会议/kbPath/提醒开关
  // 变化时才重新拉取，不随每秒快照轮询重复请求。
  const kbIndexPresent = kbListing === null || kbListing.error !== ''
    ? undefined
    : kbListing.files.some((entry) => entry.kind === 'file' && KB_INDEX_FILE_NAMES.includes(entry.name))
  useEffect(() => {
    if (meeting === undefined || meeting.kbPath === '' || meeting.kbReminder === false) {
      setKbListing(null)
      return
    }
    if (!kbOpen) {
      setKbListing(null)
      loadKbList(meeting.kbPath)
    }
  }, [meeting?.id, meeting?.kbPath, meeting?.kbReminder, kbOpen])

  const openKb = (): void => {
    setKbOpen(true)
    setKbPathInput(meeting?.kbPath ?? '')
    setKbContentChanged(false)
    setKbListing(null)
    if (meeting !== undefined && meeting.kbPath !== '') loadKbList(meeting.kbPath)
  }

  const closeKb = (): void => {
    setKbOpen(false)
    setKbListing(null)
  }

  // Save the KB path (validated on the host), record the change for the
  // captain (user-action kb-path), then refresh the listing. Checking
  // "已修改知识库部分内容" additionally records that file contents changed so
  // the captain re-browses to refresh its understanding.
  const saveKbPath = (): void => {
    if (meeting === undefined) return
    const path = kbPathInput.trim()
    if (path === '') {
      setToast({ kind: 'err', text: translate('kbPathRequired') })
      return
    }
    void rpc<{ path: string }>('roundtable/kb.path.set', { meetingId: meeting.id, path, ...workspaceTag(meeting.id) })
      .then((result) => {
        if (!result.ok) {
          setToast({ kind: 'err', text: result.error?.message ?? translate('kbSaveFailed') })
          return
        }
        const saved = result.value.path
        const actions: { kind: 'kb-path'; text: string }[] = [{ kind: 'kb-path', text: `修改了知识库路径为 ${saved}` }]
        if (kbContentChanged) actions.push({ kind: 'kb-path', text: '已修改知识库部分内容，请重新阅览以更新认知' })
        const queue = actions.map((action) => rpc<unknown>('roundtable/user-actions.append', {
          meetingId: meeting.id,
          kind: action.kind,
          text: action.text,
        }))
        void Promise.allSettled(queue).then(() => {
          setToast({ kind: 'ok', text: translate('kbSaved') })
          setKbPathInput(saved)
          setKbContentChanged(false)
          loadKbList(saved)
          void refresh()
        })
      })
      .catch(() => setToast({ kind: 'err', text: translate('kbSaveFailed') }))
  }

  // Pending expert edits derived from the meeting's user-actions file: keys
  // queued for removal (still in the roster, awaiting the captain) and keys
  // queued for addition (not yet in the roster). The UI marks both so the
  // user sees "下一轮生效" instead of the action silently doing nothing.
  const pendingAddKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const action of meeting?.pendingActions ?? []) {
      if (action.kind === 'add-node' && action.nodeKey !== '') keys.add(action.nodeKey)
    }
    return keys
  }, [meeting])
  const pendingRemoveKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const action of meeting?.pendingActions ?? []) {
      if (action.kind === 'remove-node' && action.nodeKey !== '') keys.add(action.nodeKey)
    }
    return keys
  }, [meeting])
  const pendingActionCount = (meeting?.pendingActions ?? []).length

  const openManage = (): void => {
    setManageOpen(true)
    setModelsLoaded(false)
    void rpc<{ providers: WireProviderOption[] }>('roundtable/models.list', {})
      .then((result) => {
        if (result.ok && Array.isArray(result.value.providers)) setProviders(result.value.providers)
        setModelsLoaded(true)
      })
      .catch(() => setModelsLoaded(true))
  }

  const closeManage = (): void => {
    setManageOpen(false)
    setForm({ name: '', role: '', provider: '', model: '' })
  }

  // Queue an expert removal: only the user-actions file is written; the
  // captain performs roundtable_remove_node next round.
  const queueRemove = (node: WireNode): void => {
    const confirmed = window.confirm(translate('manageRemoveConfirm').replace('{name}', node.key))
    if (!confirmed) return
    const text = `删除了专家 ${node.key}`
    void rpc<unknown>('roundtable/user-actions.append', {
      meetingId: meeting?.id,
      kind: 'remove-node',
      nodeKey: node.key,
      text,
    })
      .then((result) => {
        if (result.ok) {
          setToast({ kind: 'ok', text: translate('manageRemovedSoon').replace('{name}', node.key) })
          void refresh()
        } else {
          setToast({ kind: 'err', text: result.error?.message ?? translate('manageQueueFailed') })
        }
      })
      .catch(() => setToast({ kind: 'err', text: translate('manageQueueFailed') }))
  }

  // Queue an expert addition: written to the user-actions file; the captain
  // spawns the node (roundtable_add_node) next round. Empty model = inherit
  // the captain's current route.
  const submitAdd = (): void => {
    if (meeting === undefined) return
    const key = sanitizeKey(form.name)
    if (key === '') {
      setToast({ kind: 'err', text: translate('manageNameRequired') })
      return
    }
    const exists = meeting.nodes.some((node) => node.key === key && node.status !== 'removed')
    const queued = pendingAddKeys.has(key)
    if (exists || queued) {
      setToast({ kind: 'err', text: translate('manageNameTaken').replace('{name}', key) })
      return
    }
    const role = form.role.trim()
    const provider = form.provider
    const model = form.model
    const text = `新增了专家 ${key}${role !== '' ? `（角色：${role}）` : ''}${provider !== '' ? `，模型 ${provider}/${model}` : '，使用主持人默认模型'}`
    void rpc<unknown>('roundtable/user-actions.append', {
      meetingId: meeting.id,
      kind: 'add-node',
      nodeKey: key,
      role,
      provider,
      model,
      text,
    })
      .then((result) => {
        if (result.ok) {
          setToast({ kind: 'ok', text: translate('manageAddedSoon').replace('{name}', key) })
          setForm({ name: '', role: '', provider: '', model: '' })
          void refresh()
        } else {
          setToast({ kind: 'err', text: result.error?.message ?? translate('manageQueueFailed') })
        }
      })
      .catch(() => setToast({ kind: 'err', text: translate('manageQueueFailed') }))
  }

  const handleProviderChange = (provider: string): void => {
    setForm((previous) => ({ ...previous, provider, model: '' }))
  }

  /** B3：选中预设 → 填充 role/provider/model；专家 key 仍由用户自己填。 */
  const applyPreset = (id: string): void => {
    const preset = presetList.find((candidate) => candidate.id === id)
    if (preset === undefined) return
    setForm((previous) => ({
      ...previous,
      role: preset.role,
      provider: preset.provider ?? '',
      model: preset.model ?? '',
    }))
  }

  /**
   * B3+：套用一个阵容 —— 把成员逐位排进 `add-node` 队列。
   *
   * 与手填走**完全相同**的链路（user-action → 主持人下一轮
   * `roundtable_add_node`），因此不需要新 RPC，也不改变会议运行时语义。
   * 已存在或已在队列里的 key 会被跳过**并如实告知**，不静默覆盖。
   */
  const applySquad = (id: string): void => {
    const squad = squadList.find((candidate) => candidate.id === id)
    if (squad === undefined || meeting === undefined) return
    const meetingId = meeting.id
    const taken = new Set(meeting.nodes.filter((node) => node.status !== 'removed').map((node) => node.key))
    const queued: typeof squad.members = []
    const skipped: string[] = []
    for (const member of squad.members) {
      if (taken.has(member.key) || pendingAddKeys.has(member.key)) {
        skipped.push(member.key)
        continue
      }
      taken.add(member.key)
      queued.push(member)
    }
    if (queued.length === 0) {
      setToast({ kind: 'err', text: translate('manageNameTaken').replace('{name}', skipped.join('、')) })
      return
    }
    void Promise.all(queued.map((member) => {
      const provider = member.provider ?? ''
      const model = member.model ?? ''
      const text = `新增了专家 ${member.key}${member.role !== '' ? `（角色：${member.role}）` : ''}${provider !== '' ? `，模型 ${provider}/${model}` : '，使用主持人默认模型'}（来自阵容「${squad.name}」）`
      return rpc<unknown>('roundtable/user-actions.append', {
        meetingId,
        kind: 'add-node',
        nodeKey: member.key,
        role: member.role,
        provider,
        model,
        text,
      })
    }))
      .then((results) => {
        if (results.some((result) => !result.ok)) {
          setToast({ kind: 'err', text: translate('manageQueueFailed') })
        } else {
          const base = translate('manageSquadAdded').replace('{count}', String(queued.length))
          setToast({
            kind: 'ok',
            text: skipped.length === 0
              ? base
              : `${base}${translate('manageSquadSkipped').replace('{names}', skipped.join('、'))}`,
          })
        }
        void refresh()
      })
      .catch(() => setToast({ kind: 'err', text: translate('manageQueueFailed') }))
  }

  if (meeting === undefined) {
    return (
      <div className={styles.emptyState}>
        <div className={styles.emptyTitle}>{translate('empty')}</div>
        <div className={styles.emptyHint}>{translate('emptyHint')}</div>
        {fetchFailed === true ? (
          <div className={styles.fetchFailed}>
            {translate('fetchFailed')}
            {fetchError === '' ? null : <span className={styles.fetchErrorDetail}>{fetchError}</span>}
            <span className={styles.fetchErrorHint}>{translate('fetchFailedHint')}</span>
          </div>
        ) : null}
      </div>
    )
  }

  const modeLabel = meeting.mode === 'egalitarian'
    ? translate('modeEgalitarian')
    : meeting.mode === 'redteam'
      ? translate('modeRedteam')
      : translate('modeOrchestrated')
  // A1：图例把「这张图在当前模式下该怎么读」写在画布上。
  // 起因（红队评审 gpt-1 / claude-2）：同一张通道图在三种模式下含义完全不同，
  // 不写清楚，用户会把它当成一张"控制流程的路径图"来读。
  // 这里只描述现有语义，不引入任何执行/蓝图概念。
  const modeLegend = meeting.mode === 'egalitarian'
    ? translate('legendEgalitarian')
    : meeting.mode === 'redteam'
      ? translate('legendRedteam')
      : translate('legendOrchestrated')
  const hasSyntheticEdges = meeting.edges.some((edge) => edge.id.startsWith('synthetic:'))
  /** A1：关掉图例（写进全局偏好，刷新后依然是关的）。 */
  const hideLegend = (): void => {
    setLegendHidden(true)
    void rpc<unknown>('roundtable/prefs.set', { legendHidden: true }).catch(() => undefined)
  }
  const roundsPct = meeting.budget.maxRounds <= 0 ? 0
    : Math.min(100, (meeting.budget.usedRounds / meeting.budget.maxRounds) * 100)
  const tokensPct = meeting.budget.maxTokens <= 0 ? 0
    : Math.min(100, (meeting.budget.usedTokens / meeting.budget.maxTokens) * 100)

  const renderEdge = (edge: WireEdge): React.JSX.Element | null => {
    const from = positions.get(edge.from)
    const to = positions.get(edge.to)
    if (from === undefined || to === undefined) return null
    const synthetic = edge.id.startsWith('synthetic:')

    // Bundle edges by shared origin so a hub's outgoing wires fan out like
    // ribs from the same rim point instead of stabbing every direction; this
    // is the "start from one anchor, split toward many ends" look. We offset
    // each edge's start tangent by its index within the origin's bundle.
    // 缺陷 6：序号/度数来自一次性建好的 edgeFanTable，不再逐边扫描全表。
    const { fromDegree, fromIndex, toDegree, toIndex } = edgeFanTable.get(edge.id) ?? ZERO_FAN

    // Directional unit vector source -> target.
    const dx = to.x - from.x
    const dy = to.y - from.y
    const len = Math.max(1, Math.hypot(dx, dy))
    const ux = dx / len
    const uy = dy / len
    // Start tangent: base direction plus a per-index fan offset (radians).
    // For the big hubs (captain/aggregator) we COLLAPSE the outlet into a
    // narrow band pointed toward the target instead of fanning all around the
    // node — that is the "one bus, splitting outward" look the cap wants, so
    // five lines leave the captain as a clean radiated bundle rather than
    // stabbing in five directions. Expert↔expert edges keep the small fan.
    const hubFrom = edge.from === 'captain' || edge.from === 'aggregator'
    const hubTo = edge.to === 'captain' || edge.to === 'aggregator'
    const startAngle = Math.atan2(uy, ux)
      + (hubFrom ? (fromIndex - (fromDegree - 1) / 2) * 0.09 : fromDegree > 1 ? (fromIndex - (fromDegree - 1) / 2) * 0.16 : 0)
    const endAngle = Math.atan2(uy, ux)
      + (hubTo ? (toIndex - (toDegree - 1) / 2) * 0.09 : toDegree > 1 ? (toIndex - (toDegree - 1) / 2) * 0.16 : 0)

    // Pull the two anchors back to the node rim (NODE_RADIUS).
    const x1 = from.x + Math.cos(startAngle) * NODE_RADIUS
    const y1 = from.y + Math.sin(startAngle) * NODE_RADIUS
    const x2 = to.x + Math.cos(endAngle) * NODE_RADIUS
    const y2 = to.y + Math.sin(endAngle) * NODE_RADIUS

    const head = arrowPoints(x2, y2, endAngle)
    const tail = edge.direction === 'bidirectional' ? arrowPoints(x1, y1, startAngle + Math.PI) : null

    // Quadratic bezier with a larger bow so the mid-point clears other nodes,
    // reducing the "line hidden behind a node" clutter.
    const midX = (x1 + x2) / 2
    const midY = (y1 + y2) / 2
    const nx = -(y2 - y1)
    const ny = x2 - x1
    const nlen = Math.max(1, Math.hypot(nx, ny))
    const bow = synthetic ? 0.2 : 0.24
    const cx = midX + (nx / nlen) * nlen * bow
    const cy = midY + (ny / nlen) * nlen * bow
    const path = `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`

    // Role-based coloring: captain-outbound wires use a warm accent so the
    // captain reads as the single source "all lines come from here" (a bus),
    // aggregator wires a cool accent, and expert↔expert wires stay neutral.
    const involvesCaptain = edge.from === 'captain' || edge.to === 'captain'
    const involvesAggregator = edge.from === 'aggregator' || edge.to === 'aggregator'
    const roleClass = synthetic
      ? (involvesCaptain ? styles.edgeSyntheticCaptain : involvesAggregator ? styles.edgeSyntheticAggregator : styles.edgeSynthetic)
      : (involvesCaptain ? styles.edgeCaptain : involvesAggregator ? styles.edgeAggregator : edge.direction === 'bidirectional' ? styles.edgeBidirectional : styles.edgeForward)
    const arrowClass = synthetic
      ? (involvesCaptain ? styles.edgeArrowSyntheticCaptain : involvesAggregator ? styles.edgeArrowSyntheticAggregator : styles.edgeArrowSynthetic)
      : (involvesCaptain ? styles.edgeArrowCaptain : involvesAggregator ? styles.edgeArrowAggregator : styles.edgeArrow)
    return (
      <g
        key={edge.id}
        className={styles.edgeGroup}
        onMouseEnter={() => setHoverEdge(edge.id)}
        onMouseLeave={() => clearHoverEdge(edge.id)}
        onContextMenu={(event) => {
          if (synthetic) return
          event.preventDefault()
          setMenu({ x: event.clientX, y: event.clientY, meetingId: meeting.id, edge })
        }}
      >
        <path d={path} fill="none" className={roleClass} />
        <polygon points={head} className={arrowClass} />
        {tail !== null ? <polygon points={tail} className={arrowClass} /> : null}
      </g>
    )
  }

  const renderNode = (key: string, label: string, kind: 'captain' | 'aggregator' | 'node'): React.JSX.Element | null => {
    const point = positions.get(key)
    if (point === undefined) return null
    const node = kind === 'node' ? meeting.nodes.find((candidate) => candidate.key === key) : undefined
    const removed = kind === 'node' && (node?.status === 'removed' || node?.activity === 'removed')
    const breathing = kind === 'node' && !removed && node?.activity === 'running'
    const brand = kind === 'node' && node !== undefined ? providerBrand(node.provider) : null
    // Convert a screen-space pointer to canvas-relative coordinates. The
    // topology canvas is absolutely-positioned inside the conversation slot, so
    // `clientX/clientY` must be offset by the canvas bounding rect — otherwise
    // the free end of a dragged connector flies off on its own instead of
    // tracking the cursor. This is the bug that made "拉线终点不跟鼠标".
    const startDrag = (clientX: number, clientY: number): void => {
      const rect = containerRef.current?.getBoundingClientRect()
      const x = rect === undefined ? clientX : clientX - rect.left
      const y = rect === undefined ? clientY : clientY - rect.top
      const next: DragState = { from: key, meetingId: meeting.id, x, y }
      // 缺陷 5：ref 与 state 同时建立；之后 mousemove 只更新 ref，state 按帧同步。
      dragRef.current = next
      setDrag(next)
    }
    // 缺陷 4：端口的完整键盘路径。第一个 Enter 选中起点，在另一个节点的端口上再按
    // Enter 落点（落点判定与鼠标一致、是节点级的，所以 n/e/s/w 四个端口在键盘下等价）；
    // 同一个节点再按 Enter 或按 Esc 取消。这是一条真能走通的路径，不是半成品。
    const activatePortByKeyboard = (): void => {
      if (kbConnectFrom === null) {
        setKbConnectFrom(key)
        setToast({ kind: 'ok', text: `已选中连线起点 ${key}，请在目标节点的端口上按 Enter（Esc 取消）` })
        return
      }
      if (kbConnectFrom === key) {
        setKbConnectFrom(null)
        return
      }
      const from = kbConnectFrom
      setKbConnectFrom(null)
      connectNodes(from, key, meeting.id)
    }
    return (
      <div
        key={key}
        data-rt-key={key}
        data-rt-meeting={meeting.id}
        className={[
          styles.node,
          kind === 'captain' ? styles.captainNode : '',
          kind === 'aggregator' ? styles.aggregatorNode : '',
          removed ? styles.nodeRemoved : '',
          breathing ? styles.breathing : '',
        ].filter(Boolean).join(' ')}
        style={{ left: point.x, top: point.y }}
        /* title 用**完整 key**：节点上显示的是去掉 `expert-` 前缀的短名，
           悬停时必须还能看到原始 key（它才是可引用的标识）。 */
        title={node === undefined ? label : `${node.key}${node.role !== '' ? ` · ${node.role}` : ''}`}
      >
        {brand !== null ? brandAvatar(brand, 'node') : null}
        <div className={styles.nodeLabel}>{label}</div>
        {kind === 'node' && node !== undefined ? (
          <div
            className={[
              styles.nodeMeta,
              node.activity === 'running' ? styles.nodeMetaWorking : '',
            ].filter(Boolean).join(' ')}
            title={translate('activityLifecycleHint')}
          >
            {removed ? '' : nodeStatusLabel(node, translate)}
          </div>
        ) : null}
        {/* Connection ports: a small hit-dot on each side of the node, like a
            Dify workflow port. Drag from one to wire a directed edge. The dots
            sit on the node rim so the wire visibly "grows out of" the expert.
            缺陷 4：端口带着 role="button" + tabIndex=0（CSS 还专门做了
            :focus-visible），因此它必须能被键盘真的走通 —— Enter/空格选中起点，
            在另一个节点的端口上 Enter 落点，Esc 取消。 */}
        {(['n', 'e', 's', 'w'] as const).map((dir) => (
          <div
            key={dir}
            className={`${styles.port} ${styles[`port${dir.toUpperCase()}`]}`}
            role="button"
            tabIndex={0}
            aria-label="connect"
            aria-pressed={kbConnectFrom === key}
            data-port-dir={dir}
            onMouseDown={(event) => {
              event.preventDefault()
              event.stopPropagation()
              startDrag(event.clientX, event.clientY)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                if (kbConnectFrom !== null) {
                  event.preventDefault()
                  setKbConnectFrom(null)
                }
                return
              }
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              event.stopPropagation()
              activatePortByKeyboard()
            }}
          />
        ))}
      </div>
    )
  }

  // 缺陷 3：KB / 管理 / 评审三个弹窗的遮罩都是 position:fixed + z-index 1200，而 toast
  // 唯一渲染点在 .canvas 内部 —— .canvas 是 position:relative 且 z-index:auto，不新建
  // 层叠上下文，所以 toast 的 z-index 6 与遮罩的 1200 是在同一个层叠上下文里比大小：
  // 6 < 1200，弹窗一开 toast 就被整屏遮罩压在下面。用户在弹窗里点「支持」或空理由点
  // 「确认驳回」看不到任何回执，三条为弹窗写的文案在界面上不可达。遮罩的 z-index 在
  // RoundTableView.module.css（别人的文件，动不得），所以这里把同一份 toast 在有弹窗时
  // 挂到 .root 直属层级，用内联 fixed + z-index 1300 顶到遮罩之上（与遮罩同一套定位
  // 坐标系）；无弹窗时仍留在画布顶部居中，观感零变化。
  // 评审记录的局部别名：让 TS 在整个弹窗块内收窄成非空，替代 15 处 `review!`。
  const reviewRecord = meeting?.review ?? null
  const overlayOpen = kbOpen || manageOpen || (reviewOpen && reviewRecord !== null)
  const renderToast = (): React.JSX.Element | null => toast === null ? null : (
    <div
      className={styles.toast}
      style={overlayOpen ? { position: 'fixed', zIndex: 1300 } : undefined}
    >
      <span className={toast.kind === 'ok' ? styles.toastOk : styles.toastErr}>{toast.text}</span>
    </div>
  )

  return (
    <div className={styles.root} data-embedded={usingExternal ? 'true' : 'false'}>
      <div className={styles.main}>
        <div className={styles.header}>
          <div className={styles.titleRow}>
            {props.leading}
            <span className={styles.meetingName}>{meeting.name}</span>
            {/* 全局面板已在左侧列出会议并掌控选中态；这里再给一个下拉会变成
                两套选择器，和左侧高亮互相打架。会话标签页（不受控）仍保留。 */}
            {!usingExternal && shownMeetings.length > 1 ? (
              <select
                className={styles.meetingSelect}
                value={meeting.id}
                onChange={(event) => setSelectedId(event.target.value)}
                aria-label={translate('meetingSelect')}
              >
                {shownMeetings.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {sourcePrefix(candidate.captainSessionId)} · {candidate.name}
                  </option>
                ))}
              </select>
            ) : null}
            <span className={`${styles.badge} ${styles.modeBadge}`}>{modeLabel}</span>
            <span className={meeting.status === 'muted' ? `${styles.badge} ${styles.statusBadgeMuted}` : styles.badge}>
              {meeting.status === 'ended' || meeting.status === 'archived'
                ? translate('panelStatusEnded')
                : meeting.status === 'muted'
                  ? translate('panelStatusMuted')
                  : translate('panelStatusActive')}
            </span>
            <span className={styles.round}>{translate('round')} {meeting.round}</span>
            {meeting.review !== null ? (
              <button
                type="button"
                className={styles.reviewBadge}
                title={translate('reviewOpen')}
                onClick={() => setReviewOpen(true)}
              >
                {translate('reviewBadge')}
                {meeting.review.status === 'ready'
                  ? ` · ${meeting.review.viewpoints.length}`
                  : meeting.review.status === 'done'
                    ? ` · ${translate('reviewStatusDone')}`
                    : ` · ${translate('reviewStatusReviewing')}`}
              </button>
            ) : null}
            {props.trailing ? <div className={styles.titleTrailing}>{props.trailing}</div> : null}
          </div>
          <div className={styles.budgetRow}>
            <span className={styles.budgetLabel}>{translate('roundsBudget')}</span>
            <div className={styles.budgetBar}>
              <div className={styles.budgetFill} style={{ width: `${roundsPct}%` }} />
            </div>
            <span className={styles.budgetValue}>{meeting.budget.usedRounds}/{meeting.budget.maxRounds}</span>
            <span className={styles.budgetLabel}>{translate('tokensBudget')}</span>
            <div className={styles.budgetBar}>
              <div className={styles.budgetFillTokens} style={{ width: `${tokensPct}%` }} />
            </div>
            <span className={styles.budgetValue}>{meeting.budget.usedTokens}/{meeting.budget.maxTokens}</span>
            {typeof meeting.budget.usedTokensReal === 'number' && meeting.budget.usedTokensReal > 0 ? (
              <span
                className={styles.budgetLabel}
                title="第 3 批：provider 上报的真实用量（只统计此刻可测的 live 专家会话），与左边的发言量粗估不是一回事"
              >
                真实 {meeting.budget.usedTokensReal}
              </span>
            ) : null}
          </div>
          {meeting.pendingDecisions.length > 0 ? (
            <div className={styles.decisionBanner}>
              <span className={styles.decisionTag}>{translate('pendingDecision')}</span>
              {meeting.pendingDecisions.map((decision) => (
                <span key={decision.id} className={styles.decisionQuestion}>
                  {decision.question}
                  {decision.options.length > 0 ? `（${translate('pendingDecisionOptions')}：${decision.options.join(' / ')}）` : ''}
                </span>
              ))}
            </div>
          ) : null}
          {/*
            决策账本概览：只在**有未裁决主张**时显示。
            全部结清时它不出现 —— 一个常驻的"0 条未裁决"只会变成噪音，
            而这块的唯一用途就是提醒"还有事没定"。
          */}
          {meeting.ledger !== undefined && meeting.ledger.open > 0 ? (
            <div
              className={styles.ledgerBanner}
              title={meeting.ledger.openClaims.map((claim) => `${claim.id}：${claim.text}`).join('\n')}
            >
              <span className={styles.ledgerTag}>{translate('ledgerTag')}</span>
              <span className={styles.ledgerText}>
                {translate('ledgerOpen').replace('{n}', String(meeting.ledger.open))}
                {` · ${translate('ledgerDecided').replace('{a}', String(meeting.ledger.accepted + meeting.ledger.rejected + meeting.ledger.parked)).replace('{t}', String(meeting.ledger.total))}`}
              </span>
              <span className={styles.ledgerFirst}>
                {meeting.ledger.openClaims[0]?.text ?? ''}
                {meeting.ledger.open > 1 ? ` …+${meeting.ledger.open - 1}` : ''}
              </span>
            </div>
          ) : null}
        </div>
        <div ref={containerRef} className={[styles.canvas, drag !== null ? styles.canvasDragging : ''].filter(Boolean).join(' ')}>
          <svg className={styles.edgeLayer} width={size.w > 0 ? size.w : 900} height={size.h > 0 ? size.h : 480}>
            {meeting.edges.map(renderEdge)}
            {drag !== null && positions.get(drag.from) !== undefined ? (
              (() => {
                const start = positions.get(drag.from)
                if (start === undefined) return null
                const end = { x: drag.x, y: drag.y }
                const midX = (start.x + end.x) / 2
                const midY = (start.y + end.y) / 2
                const nx = -(end.y - start.y)
                const ny = end.x - start.x
                const len = Math.max(1, Math.hypot(nx, ny))
                const bow = 0.14
                const cx = midX + (nx / len) * len * bow
                const cy = midY + (ny / len) * len * bow
                const d = `M ${start.x} ${start.y} Q ${cx} ${cy} ${end.x} ${end.y}`
                return <path d={d} fill="none" className={styles.dragLine} />
              })()
            ) : null}
          </svg>
          {renderNode('captain', 'DeepSeek · 主持', 'captain')}
          {renderNode('aggregator', '汇聚网关', 'aggregator')}
          {/* 节点只有 68px 宽：`expert-lifecycle` 在 62px 单行里必然截成
              `expert-life…`。显示时去掉所有专家共有的 `expert-` 前缀（title
              仍保留完整 key，悬停可见），节点名因此能真正读出来。 */}
          {meeting.nodes.filter((node) => node.status !== 'removed').map((node) => renderNode(
            node.key,
            node.key.startsWith('expert-') ? node.key.slice('expert-'.length) : node.key,
            'node',
          ))}
          {edgeRemoveDots.map((dot) => (
            <button
              key={dot.id}
              type="button"
              className={[styles.edgeRemove, hoverEdgeId === dot.id ? styles.edgeRemoveActive : ''].filter(Boolean).join(' ')}
              style={{ left: dot.cx, top: dot.cy }}
              aria-label="delete edge"
              onMouseEnter={() => setHoverEdge(dot.id)}
              onMouseLeave={() => clearHoverEdge(dot.id)}
              onClick={() => {
                void rpc<unknown>('roundtable/edge.remove', { meetingId: meeting.id, edgeId: dot.id, ...workspaceTag(meeting.id) })
                  .then(() => refresh())
                  .catch(() => undefined)
              }}
            >
              ×
            </button>
          ))}
          {activeMessages.map((message) => {
            const from = positions.get(message.from)
            const to = positions.get(message.to)
            if (from === undefined || to === undefined) return null
            return <div key={message.id} className={styles.msgPulse} style={flowStyle(from, to)} />
          })}
          {legendHidden ? null : (
            <div className={styles.canvasLegend} data-rt-legend={meeting.mode}>
              <button
                type="button"
                className={styles.canvasLegendClose}
                title={translate('legendHide')}
                aria-label={translate('legendHide')}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation()
                  hideLegend()
                }}
              >
                ×
              </button>
              <div className={styles.canvasLegendTitle}>
                {translate('legendTitle')} · {modeLabel}
              </div>
              <div className={styles.canvasLegendRow}>{modeLegend}</div>
              {hasSyntheticEdges ? (
                <div className={styles.canvasLegendRow}>{translate('legendSynthetic')}</div>
              ) : null}
              <div className={styles.canvasLegendHint}>{translate('legendPorts')}</div>
            </div>
          )}
          {overlayOpen ? null : renderToast()}
        </div>
        {/*
          汇聚网关摘要：**贴在画布底边左侧的悬浮条**，不再占据画布下方的独立一行。

          早先它是 `<details>` 排在画布之后、走文档流 —— 于是永远贴在最底部，而画布
          高度是自适应的：窗口一矮，这条就被挤出可视区，用户得先往下滚才能点到那个
          小三角（实测很难点）。现在改成挂在 `.main` 列上的绝对定位元素，`bottom`
          对齐画布底边，展开时向上生长 —— 不论窗口多高，它都贴着画面。

          注意不能放进 `.canvas` 里面：画布有 `overflow: hidden`，展开的正文会被裁掉。
        */}
        <details className={styles.digest}>
          <summary>{translate('gatewayDigest')}</summary>
          <pre className={styles.digestBody}>{meeting.digest || translate('noDigest')}</pre>
        </details>
      </div>

      <aside className={styles.sidebar}>
        <div className={styles.sidebarActions}>
          {pendingActionCount > 0 ? (
            <span className={styles.pendingBadge}>{translate('pendingBadge').replace('{n}', String(pendingActionCount))}</span>
          ) : null}
          {/* 嵌入全局面板时删除入口统一在顶栏（和筛选/刷新同一排），右栏不重复。 */}
          {!usingExternal ? (
            <MeetingDeleteButton
              rpc={rpc}
              t={translate}
              meetingId={meeting.id}
              meetingName={meeting.name}
              workspace={meeting.workspace}
              className={styles.meetingDelete}
              onDeleted={() => {
                setSelectedId(undefined)
                void refresh()
              }}
              onError={(message) => setToast({ kind: 'err', text: message })}
            />
          ) : null}
        </div>
        <section className={panelClass('agents')} data-rt-panel="agents">
          <div className={styles.panelTitleRow}>
            <span className={styles.panelTitle}>{translate('agents')}</span>
            <button
              type="button"
              className={styles.panelAdd}
              aria-label={translate('editAgents')}
              title={translate('editAgents')}
              onClick={openManage}
            >
              ＋
            </button>
          </div>
          <div className={styles.panelBody}>
            {[...meeting.nodes]
              .sort((a, b) => nodeListRank(a) - nodeListRank(b))
              .map((node) => {
              const brand = providerBrand(node.provider)
              const removed = node.status === 'removed' || node.activity === 'removed'
              const queuedRemove = pendingRemoveKeys.has(node.key)
              return (
                <div className={[styles.agentRow, removed ? styles.agentRowRemoved : ''].filter(Boolean).join(' ')} key={node.key}>
                  {brandAvatar(brand, 'list')}
                  <div className={styles.agentInfo}>
                    <div className={styles.agentName}>{node.key}</div>
                  </div>
                  {queuedRemove ? (
                    <span className={styles.agentQueuedRemove}>{translate('managePendingRemove')}</span>
                  ) : (
                    <span
                      className={node.activity === 'running' ? styles.agentStatusWorking : removed ? styles.agentStatusRemoved : styles.agentStatus}
                      title={translate('activityLifecycleHint')}
                    >
                      {nodeStatusLabel(node, translate)}
                    </span>
                  )}
                </div>
              )
            })}
          </div>
        </section>

        <section className={panelClass('tasks')} data-rt-panel="tasks">
          <div className={styles.panelTitleRow}>
            <span className={styles.panelTitle}>{translate('tasks')}</span>
          </div>
          <div className={styles.panelBody}>
            {meeting.nodes.map((node) => {
              const expanded = expandedTask === node.key
              return (
                <div className={styles.taskRow} key={node.key}>
                  <button
                    type="button"
                    className={styles.taskToggle}
                    onClick={() => setExpandedTask(expanded ? null : node.key)}
                  >
                    <span className={styles.taskChevron}>{expanded ? '▾' : '▸'}</span>
                    <span className={styles.taskKey}>{node.key}</span>
                  </button>
                  <div className={expanded ? styles.taskRoleExpanded : styles.taskRole}>
                    {node.role || '—'}
                  </div>
                </div>
              )
            })}
          </div>
        </section>

        <section className={panelClass('kb')} data-rt-panel="kb">
          <div className={styles.panelTitleRow}>
            <span className={styles.panelTitle}>{translate('kb')}</span>
            <button
              type="button"
              className={styles.panelAdd}
              aria-label={translate('editKb')}
              title={translate('editKb')}
              onClick={openKb}
            >
              ＋
            </button>
          </div>
          <div className={styles.panelBody}>
            {meeting.kbPath !== '' ? (
              <>
                <div className={styles.kbPathRow} title={meeting.kbPath}>{meeting.kbPath}</div>
                {meeting.kbReminder !== false && kbListing !== null && kbListing.error === '' && kbIndexPresent !== undefined ? (
                  <KbIndexReminder
                    rpc={rpc}
                    t={translate}
                    kbPath={meeting.kbPath}
                    kbHasIndex={kbIndexPresent}
                    meetingId={meeting.id}
                    workspace={meeting.workspace}
                    onGenerated={() => loadKbList(meeting.kbPath)}
                  />
                ) : null}
              </>
            ) : (
              <div className={styles.panelEmpty}>{translate('kbNotSet')}</div>
            )}
          </div>
        </section>

        <section className={panelClass('skills')} data-rt-panel="skills">
          <div className={styles.panelTitleRow}>
            <span className={styles.panelTitle}>{translate('skillsTitle')}</span>
            <span className={styles.skillDeliveryLabel}>
              {meeting.skillDelivery === 'direct'
                ? translate('skillsDeliveryDirect')
                : translate('skillsDeliveryRelay')}
            </span>
          </div>
          <div className={styles.panelBody}>
            {(meeting.skills ?? []).length === 0 ? (
              <div className={styles.panelEmpty}>{translate('skillsEmpty')}</div>
            ) : (meeting.skills ?? []).map((skillName) => (
              <div className={styles.kbPathRow} key={skillName} title={skillName}>{skillName}</div>
            ))}
          </div>
        </section>

        <section className={panelClass('activity')} data-rt-panel="activity">
          <div className={styles.panelTitleRow}>
            <span className={styles.panelTitle}>{translate('activity')}</span>
          </div>
          <div className={styles.panelBody}>
            {(meeting.recent ?? []).length === 0 ? (
              <div className={styles.panelEmpty}>{translate('noActivity')}</div>
            ) : (meeting.recent ?? []).map((utterance) => {
              // 代理思考链（proxy-thinking）此前**在结构上就进不了界面**：
              // kind 没穿过快照边界，于是它被当成普通发言，和结论混在一行行里。
              // 现在把它单独标出来 —— 思考是"模型怎么想到的"，结论是"它说了什么"，
              // 两者混排会让用户误以为思考内容就是产出。
              const thinking = utterance.kind === 'proxy-thinking'
              const retrieval = utterance.kind === 'retrieval'
              // 「思考路径」：发言由 状态/推理/结论 组成，而 `recent` 里只带压缩后的
              // **结论**（后端 extractCore 过）。所以这里能给出的是"这段结论来自哪一轮、
              // 谁对谁说的"，完整推理需要展开原文 —— 见下方的展开入口。
              const expanded = expandedSpeech === utterance.id
              return (
                <div
                  className={[styles.logRow, thinking ? styles.logRowThinking : '', retrieval ? styles.logRowRetrieval : '']
                    .filter(Boolean).join(' ')}
                  key={utterance.id}
                >
                  <div className={styles.logHead}>
                    {thinking ? <span className={styles.logKindTag}>{translate('logKindThinking')}</span> : null}
                    {retrieval ? <span className={styles.logKindTagAlt}>{translate('logKindRetrieval')}</span> : null}
                    <span className={styles.logFrom}>{utterance.from} → {utterance.to}</span>
                    <span className={styles.logTime}>
                      R{utterance.round} · {new Date(utterance.ts).toLocaleTimeString('zh-CN', { hour12: false })}
                    </span>
                  </div>
                  <div className={thinking ? styles.logTextThinking : styles.logText}>{utterance.text}</div>
                  {thinking || retrieval ? null : (
                    <button
                      type="button"
                      className={styles.logExpand}
                      aria-expanded={expanded}
                      onClick={() => setExpandedSpeech(expanded ? undefined : utterance.id)}
                      title={translate('logShowPath')}
                    >
                      {expanded ? translate('logHidePath') : translate('logShowPath')}
                    </button>
                  )}
                  {expanded ? (
                    <SpeechPathView
                      full={utterance.full ?? ''}
                      labels={{
                        reasoning: translate('logPathReasoning'),
                        status: translate('logPathStatus'),
                        next: translate('logPathNext'),
                        unavailable: translate('logPathUnavailable'),
                      }}
                    />
                  ) : null}
                </div>
              )
            })}
          </div>
        </section>

        <section className={panelClass('ledger')} data-rt-panel="ledger">
          <div className={styles.panelTitleRow}>
            <span className={styles.panelTitle}>{translate('ledgerPanelTitle')}</span>
            {meeting.ledger !== undefined && meeting.ledger.total > 0 ? (
              <span className={styles.panelCount}>
                {translate('ledgerDecided')
                  .replace('{a}', String(meeting.ledger.accepted + meeting.ledger.rejected + meeting.ledger.parked))
                  .replace('{t}', String(meeting.ledger.total))}
              </span>
            ) : null}
          </div>
          <div className={styles.panelBody}>
            {meeting.ledger === undefined || meeting.ledger.total === 0 ? (
              <div className={styles.panelEmpty}>{translate('ledgerPanelEmpty')}</div>
            ) : (
              <>
                {meeting.ledger.openClaims.map((claim) => (
                  <div className={styles.claimRow} key={claim.id}>
                    <div className={styles.claimHead}>
                      <span className={styles.claimKind}>{claimKindLabel(claim.kind, translate)}</span>
                      <span className={styles.claimMeta}>{claim.by} · R{claim.round}</span>
                    </div>
                    <div className={styles.claimText}>{claim.text}</div>
                  </div>
                ))}
                {meeting.ledger.open > meeting.ledger.openClaims.length ? (
                  <div className={styles.ledgerMore}>
                    {translate('ledgerMore').replace('{n}', String(meeting.ledger.open - meeting.ledger.openClaims.length))}
                  </div>
                ) : null}
                {meeting.ledger.open === 0 ? (
                  <div className={styles.ledgerAllDone}>{translate('ledgerAllDone')}</div>
                ) : null}
              </>
            )}
          </div>
        </section>

        <section className={panelClass('review')} data-rt-panel="review">
          <div className={styles.panelTitleRow}>
            <span className={styles.panelTitle}>{translate('reviewPanelTitle')}</span>
            {meeting.review !== null ? (
              <button
                type="button"
                className={styles.panelAdd}
                aria-label={translate('reviewOpen')}
                title={translate('reviewOpen')}
                onClick={() => setReviewOpen(true)}
              >
                ›
              </button>
            ) : null}
          </div>
          <div className={styles.panelBody}>
            {meeting.review === null ? (
              <div className={styles.panelEmpty}>{translate('reviewPanelEmpty')}</div>
            ) : (
              <button type="button" className={styles.reviewCard} onClick={() => setReviewOpen(true)}>
                <div className={styles.reviewCardTitle}>{meeting.review.question}</div>
                <div className={styles.reviewCardMeta}>
                  {meeting.review.status === 'ready'
                    ? translate('reviewStatusReady')
                    : meeting.review.status === 'done'
                      ? translate('reviewStatusDone')
                      : translate('reviewStatusReviewing')}
                  {' · '}{meeting.review.viewpoints.length} {translate('reviewViewpoints')}
                  {' · '}{meeting.review.viewpoints.filter((viewpoint) => viewpoint.endorsed).length} {translate('reviewEndorsedCount')}
                </div>
              </button>
            )}
          </div>
        </section>

        <section className={panelClass('files')} data-rt-panel="files">
          <div className={styles.panelTitleRow}>
            <span className={styles.panelTitle}>{translate('files')}</span>
          </div>
          <div className={styles.panelBody}>
            <div className={styles.panelEmpty}>{translate('filesEmpty')}</div>
          </div>
        </section>

        <section className={styles.panel} data-rt-panel="tools">
          <div className={styles.panelTitleRow}>
            <span className={styles.panelTitle}>{translate('toolsTitle')}</span>
            <button
              type="button"
              className={styles.panelAdd}
              aria-label={translate('toolsOpen')}
              title={translate('toolsOpen')}
              onClick={() => setToolLibraryOpen(true)}
            >
              ›
            </button>
          </div>
          <div className={styles.panelBody}>
            <div className={styles.panelEmpty}>{translate('toolsQuickHint')}</div>
          </div>
        </section>
      </aside>

      {toolLibraryOpen ? (
        <ToolLibraryDialog rpc={rpc} t={translate} onClose={() => setToolLibraryOpen(false)} />
      ) : null}

      {kbOpen ? (
        <div className={styles.manageOverlay} onClick={closeKb}>
          <div
            className={styles.manageModal}
            onClick={(event) => event.stopPropagation()}
            role="dialog"
            aria-label={translate('kbTitle')}
          >
            <div className={styles.manageTitle}>
              {translate('kbTitle')} · {meeting.name}
            </div>

            <div className={styles.kbPathForm}>
              <div className={styles.manageFormRow}>
                <label className={styles.manageLabel}>{translate('kbPathLabel')}</label>
                <input
                  className={styles.manageInput}
                  value={kbPathInput}
                  placeholder={translate('kbPathPlaceholder')}
                  onChange={(event) => setKbPathInput(event.target.value)}
                />
              </div>
              <label className={styles.kbChangedRow}>
                <input
                  type="checkbox"
                  className={styles.switchInput}
                  checked={kbContentChanged}
                  onChange={(event) => setKbContentChanged(event.target.checked)}
                />
                <span>{translate('kbContentChanged')}</span>
              </label>
              <button type="button" className={styles.manageAddBtn} onClick={saveKbPath}>
                {translate('kbSave')}
              </button>
            </div>

            {meeting.kbPath !== '' && meeting.kbReminder !== false && kbListing !== null && kbListing.error === '' && kbIndexPresent !== undefined ? (
              <KbIndexReminder
                rpc={rpc}
                t={translate}
                kbPath={meeting.kbPath}
                kbHasIndex={kbIndexPresent}
                meetingId={meeting.id}
                workspace={meeting.workspace}
                onGenerated={() => loadKbList(meeting.kbPath)}
              />
            ) : null}

            <div className={styles.manageSectionTitle}>{translate('kbFiles')}</div>
            <div className={styles.kbList}>
              {kbListing === null ? (
                <div className={styles.panelEmpty}>{translate('kbLoadHint')}</div>
              ) : kbListing.error !== '' ? (
                <div className={styles.kbError}>{kbListing.error}</div>
              ) : kbListing.files.length === 0 ? (
                <div className={styles.panelEmpty}>{translate('kbEmpty')}</div>
              ) : (
                kbListing.files.map((entry) => (
                  <div className={styles.kbRow} key={entry.name}>
                    <span className={entry.kind === 'dir' ? styles.kbKindDir : styles.kbKindFile}>
                      {entry.kind === 'dir' ? '📁' : '📄'}
                    </span>
                    <span className={styles.kbName} title={entry.name}>{entry.name}</span>
                    {entry.kind === 'file' ? (
                      <span className={styles.kbMeta}>
                        {entry.ext !== '' ? `.${entry.ext}` : ''}
                        {entry.size > 0 ? ` · ${formatKbSize(entry.size)}` : ''}
                      </span>
                    ) : null}
                  </div>
                ))
              )}
            </div>

            <div className={styles.manageFooter}>
              <span className={styles.manageHint}>{translate('kbBrowseHint')}</span>
              <button type="button" className={styles.manageCloseBtn} onClick={closeKb}>
                {translate('manageClose')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {manageOpen ? (
        <div className={styles.manageOverlay} onClick={closeManage}>
          <div
            className={styles.manageModal}
            onClick={(event) => event.stopPropagation()}
            role="dialog"
            aria-label={translate('manageTitle')}
          >
            <div className={styles.manageTitle}>
              {translate('manageTitle')} · {meeting.name}
            </div>
            {pendingActionCount > 0 ? (
              <div className={styles.managePendingNote}>{translate('managePendingNote')}</div>
            ) : null}

            <div className={styles.manageSectionTitle}>{translate('manageExisting')}</div>
            <div className={styles.manageList}>
              {meeting.nodes.map((node) => {
                const brand = providerBrand(node.provider)
                const removed = node.status === 'removed' || node.activity === 'removed'
                const queuedRemove = pendingRemoveKeys.has(node.key)
                return (
                  <div className={[styles.manageRow, removed ? styles.agentRowRemoved : ''].filter(Boolean).join(' ')} key={node.key}>
                    {brandAvatar(brand, 'list')}
                    <div className={styles.agentInfo}>
                      <div className={styles.agentName}>{node.key}</div>
                      <div className={styles.agentRole}>
                        {node.role !== '' ? `${node.role} · ` : ''}{node.provider !== '' ? `${node.provider}/${node.model}` : '（未指定模型）'}
                      </div>
                    </div>
                    {removed ? (
                      <span className={styles.manageStatusTag}>{translate('activityRemoved')}</span>
                    ) : queuedRemove ? (
                      <span className={styles.managePendingTag}>{translate('managePendingRemove')}</span>
                    ) : (
                      <button
                        type="button"
                        className={styles.manageRemoveBtn}
                        onClick={() => queueRemove(node)}
                      >
                        {translate('manageRemove')}
                      </button>
                    )}
                  </div>
                )
              })}
              {meeting.nodes.length === 0 && pendingAddKeys.size === 0 ? (
                <div className={styles.panelEmpty}>{translate('manageNoExperts')}</div>
              ) : null}
              {[...pendingAddKeys].map((key) => (
                <div className={styles.manageRow} key={`pending-${key}`}>
                  <div className={styles.managePendingAvatar}>＋</div>
                  <div className={styles.agentInfo}>
                    <div className={styles.agentName}>{key}</div>
                    <div className={styles.agentRole}>{translate('managePendingAddRole')}</div>
                  </div>
                  <span className={styles.managePendingTag}>{translate('managePendingAdd')}</span>
                </div>
              ))}
            </div>

            <div className={styles.manageSectionTitle}>{translate('manageAddTitle')}</div>
            <div className={styles.manageForm}>
              <div className={styles.manageFormRow}>
                <label className={styles.manageLabel}>{translate('managePresetLabel')}</label>
                {presetList.length === 0 ? (
                  <div className={styles.manageHint}>{translate('managePresetEmpty')}</div>
                ) : (
                  <select
                    className={styles.manageSelect}
                    value=""
                    onChange={(event) => applyPreset(event.target.value)}
                  >
                    <option value="">{translate('managePresetPlaceholder')}</option>
                    {presetList.map((preset) => {
                      const routed = preset.provider !== undefined && preset.provider !== ''
                        && preset.model !== undefined && preset.model !== ''
                      return (
                        <option key={preset.id} value={preset.id}>
                          {preset.name}{routed ? ` · ${preset.provider}/${preset.model}` : ''}
                        </option>
                      )
                    })}
                  </select>
                )}
              </div>
              <div className={styles.manageFormRow}>
                <label className={styles.manageLabel}>{translate('manageSquadLabel')}</label>
                {squadList.length === 0 ? (
                  <div className={styles.manageHint}>{translate('manageSquadEmpty')}</div>
                ) : (
                  <select
                    className={styles.manageSelect}
                    value=""
                    onChange={(event) => applySquad(event.target.value)}
                  >
                    <option value="">{translate('manageSquadPlaceholder')}</option>
                    {squadList.map((squad) => (
                      <option key={squad.id} value={squad.id}>
                        {squad.name} · {squad.members.map((member) => member.key).join('、')}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <div className={styles.manageFormRow}>
                <label className={styles.manageLabel}>{translate('manageName')}</label>
                <input
                  className={styles.manageInput}
                  value={form.name}
                  placeholder={translate('manageNamePlaceholder')}
                  onChange={(event) => setForm((previous) => ({ ...previous, name: event.target.value }))}
                />
              </div>
              <div className={styles.manageFormRow}>
                <label className={styles.manageLabel}>{translate('manageRole')}</label>
                <input
                  className={styles.manageInput}
                  value={form.role}
                  placeholder={translate('manageRolePlaceholder')}
                  onChange={(event) => setForm((previous) => ({ ...previous, role: event.target.value }))}
                />
              </div>
              <div className={styles.manageFormRow}>
                <label className={styles.manageLabel}>{translate('manageModel')}</label>
                <select
                  className={styles.manageSelect}
                  value={form.provider}
                  onChange={(event) => handleProviderChange(event.target.value)}
                >
                  <option value="">{translate('manageModelInherit')}</option>
                  {providers.map((provider) => (
                    <option key={provider.id} value={provider.id}>{provider.name || provider.id}</option>
                  ))}
                </select>
                <select
                  className={styles.manageSelect}
                  value={form.model}
                  disabled={form.provider === '' || !modelsLoaded}
                  onChange={(event) => setForm((previous) => ({ ...previous, model: event.target.value }))}
                >
                  <option value="">{translate('manageModelInherit')}</option>
                  {(providers.find((provider) => provider.id === form.provider)?.models ?? []).map((model) => (
                    <option key={model.id} value={model.id}>{model.name || model.id}</option>
                  ))}
                </select>
              </div>
              <button type="button" className={styles.manageAddBtn} onClick={submitAdd}>
                {translate('manageAddBtn')}
              </button>
            </div>

            <div className={styles.manageFooter}>
              <span className={styles.manageHint}>{translate('manageEffectiveHint')}</span>
              <button type="button" className={styles.manageCloseBtn} onClick={closeManage}>
                {translate('manageClose')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {/*
        评审弹窗：先取出 `review` 再判空。
        `meeting` 在这里已确定非空，但 `meeting.review` 可能为 null —— 早先用
        `meeting.review !== null` 做守卫、再让 TS 无法收窄，于是整块写了 15 处
        `meeting.review!`（非空断言）。任何一次快照里 review 字段异常，就是一个
        运行时 TypeError，而 SlotBoundary 只能吐白板（M9）。取出局部常量后类型
        自然收窄，断言全部消失。
      */}
      {reviewOpen && reviewRecord !== null ? (
        <div className={styles.manageOverlay} onClick={() => setReviewOpen(false)}>
          <div
            className={styles.reviewModal}
            onClick={(event) => event.stopPropagation()}
            role="dialog"
            aria-label={translate('reviewTitle')}
          >
            <div className={styles.manageTitle}>
              {translate('reviewTitle')} · {meeting.name}
            </div>
            {reviewRecord.reviewPass > 0 ? (
              <div className={styles.manageHint}>
                {translate('reviewPassBadge')
                  .replace('{pass}', String(reviewRecord.reviewPass))
                  .replace('{max}', String(reviewRecord.maxReviewPass))}
              </div>
            ) : null}
            <div className={styles.reviewBody}>
              <div className={styles.reviewLeft}>
                <div className={styles.reviewSectionTitle}>{translate('reviewQuestion')}</div>
                <div className={styles.reviewQuestion}>{reviewRecord.question}</div>
                <div className={styles.reviewSectionTitle}>{translate('reviewPlan')}</div>
                <div className={styles.reviewPlan}>{reviewRecord.plan}</div>
              </div>
              <div className={styles.reviewRight}>
                <div className={styles.reviewSectionTitle}>
                  {translate('reviewViewpoints')}（{reviewRecord.viewpoints.length}）
                </div>
                {reviewRecord.status === 'ready' ? (
                  <div className={`${styles.reviewImpactBar} ${reviewRecord.viewpoints.filter((viewpoint) => viewpoint.endorsed).length >= 3 ? styles.reviewImpactWarn : ''}`}>
                    <span>{translate('reviewImpactTitle')}</span>
                    <span>
                      {translate('reviewEndorsed')} {reviewRecord.viewpoints.filter((viewpoint) => viewpoint.endorsed).length}
                    </span>
                    <span>
                      {translate('reviewRejected')} {reviewRecord.viewpoints.filter((viewpoint) => viewpoint.rejected).length}
                    </span>
                    <span>
                      {translate('reviewPending')} {reviewRecord.viewpoints.filter((viewpoint) => viewpoint.status === 'pending').length}
                    </span>
                    {reviewRecord.viewpoints.filter((viewpoint) => viewpoint.endorsed).length >= 3
                      ? <span>{translate('reviewImpactThresholdHint')}</span>
                      : <span>{translate('reviewImpactOk')}</span>}
                  </div>
                ) : null}
                <div className={styles.reviewList}>
                  {reviewRecord.viewpoints.length === 0 ? (
                    <div className={styles.panelEmpty}>{translate('reviewEmpty')}</div>
                  ) : (
                    reviewRecord.viewpoints.map((viewpoint) => {
                      const brand = providerBrand(viewpoint.nodeKey === 'captain' ? '' : viewpoint.nodeKey)
                      return (
                        <div key={viewpoint.id} className={styles.reviewItem}>
                          <div className={styles.reviewItemHead}>
                            {brandAvatar(brand, 'list')}
                            <span className={styles.reviewNode}>{viewpoint.nodeKey}</span>
                            {viewpoint.seq > 0 ? <span className={styles.reviewSeq}>观点 {viewpoint.seq}</span> : null}
                            <span className={styles.reviewDimension}>{viewpoint.dimension}</span>
                            {viewpoint.status === 'endorsed' ? (
                              <span className={styles.reviewEndorsed}>{translate('reviewEndorsed')}</span>
                            ) : viewpoint.status === 'rejected' ? (
                              <span className={styles.reviewRejected}>{translate('reviewRejected')}</span>
                            ) : (
                              <span className={styles.reviewPending}>{translate('reviewPending')}</span>
                            )}
                          </div>
                          {viewpoint.quote !== undefined && viewpoint.quote !== '' ? (
                            <div className={styles.reviewQuote}>“{viewpoint.quote}”</div>
                          ) : null}
                          <div className={styles.reviewContent}>{viewpoint.content}</div>
                          {viewpoint.evidence !== undefined && viewpoint.evidence.text !== '' ? (
                            <div className={styles.reviewEvidence}>
                              <span className={styles.reviewEvidenceLabel}>
                                {viewpoint.evidence.kind === 'repro'
                                  ? `[${translate('reviewEvidenceRepro')}] `
                                  : `[${translate('reviewEvidenceArgument')}] `}
                              </span>
                              {viewpoint.evidence.text}
                            </div>
                          ) : null}
                          {viewpoint.status === 'rejected' && viewpoint.rejectReason !== undefined && viewpoint.rejectReason !== '' ? (
                            <div className={styles.reviewRejectReason}>
                              {translate('reviewReject')}：{viewpoint.rejectReason}
                            </div>
                          ) : null}
                          <div className={styles.reviewActions}>
                            {reviewRecord.status === 'done' ? null : (
                              <>
                                <button
                                  type="button"
                                  className={viewpoint.status === 'endorsed' ? styles.reviewSupportDone : styles.reviewSupport}
                                  onClick={() => setViewpointStatus(viewpoint.id, viewpoint.status === 'endorsed' ? 'pending' : 'endorsed')}
                                >
                                  {viewpoint.status === 'endorsed' ? translate('reviewSupported') : translate('reviewSupport')}
                                </button>
                                {rejectingId === viewpoint.id ? (
                                  <div className={styles.reviewRejectBox}>
                                    <label className={styles.reviewRejectLabel}>{translate('reviewRejectReasonPrompt')}</label>
                                    <textarea
                                      className={styles.reviewRejectInput}
                                      value={rejectDraft}
                                      autoFocus
                                      onChange={(event) => setRejectDraft(event.target.value)}
                                      placeholder={translate('reviewRejectReasonPlaceholder')}
                                    />
                                    <div className={styles.reviewRejectActions}>
                                      <button
                                        type="button"
                                        className={styles.reviewReject}
                                        onClick={() => {
                                          const reason = rejectDraft.trim()
                                          if (reason === '') {
                                            setToast({ kind: 'err', text: translate('reviewRejectReasonRequired') })
                                            return
                                          }
                                          setViewpointStatus(viewpoint.id, 'rejected', reason)
                                          setRejectingId(null)
                                          setRejectDraft('')
                                        }}
                                      >
                                        {translate('reviewRejectConfirm')}
                                      </button>
                                      <button
                                        type="button"
                                        className={styles.reviewSupportDone}
                                        onClick={() => {
                                          setRejectingId(null)
                                          setRejectDraft('')
                                        }}
                                      >
                                        {translate('reviewRejectCancel')}
                                      </button>
                                    </div>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    className={viewpoint.status === 'rejected' ? styles.reviewRejectDone : styles.reviewReject}
                                    onClick={() => {
                                      if (viewpoint.status === 'rejected') {
                                        setViewpointStatus(viewpoint.id, 'pending')
                                      } else {
                                        setRejectingId(viewpoint.id)
                                        setRejectDraft('')
                                      }
                                    }}
                                  >
                                    {viewpoint.status === 'rejected' ? translate('reviewRejectedDone') : translate('reviewReject')}
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                      )
                    })
                  )}
                </div>
              </div>
            </div>
            <div className={styles.manageFooter}>
              <span className={styles.manageHint}>{translate('reviewHint')} {translate('reviewExportHint')}</span>
              <button type="button" className={styles.manageCloseBtn} onClick={() => setReviewOpen(false)}>
                {translate('reviewClose')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {menu !== null ? (
        <div
          className={styles.contextMenu}
          style={{ left: menu.x, top: menu.y }}
          onClick={(event) => event.stopPropagation()}
        >
          <div className={styles.contextMenuTitle}>
            {menu.edge.from} → {menu.edge.to}
          </div>
          <button type="button" className={styles.contextMenuItem} onClick={() => handleEdgeAction('forward')}>
            {translate('edgeSetForward')}
          </button>
          <button type="button" className={styles.contextMenuItem} onClick={() => handleEdgeAction('bidirectional')}>
            {translate('edgeSetBidirectional')}
          </button>
          <button type="button" className={styles.contextMenuItemDanger} onClick={() => handleEdgeAction('remove')}>
            {translate('edgeRemove')}
          </button>
        </div>
      ) : null}
      {askFeedbackFor !== null ? (
        <div className={styles.feedbackBar}>
          <div className={styles.feedbackBarTitle}>{translate('feedbackAskTitle')}</div>
          <div className={styles.feedbackBarActions}>
            <button type="button" className={styles.feedbackRating} onClick={() => submitFeedback('good')}>
              {translate('feedbackAskGood')}
            </button>
            <button type="button" className={styles.feedbackRating} onClick={() => submitFeedback('meh')}>
              {translate('feedbackAskMeh')}
            </button>
            <button type="button" className={styles.feedbackRating} onClick={() => submitFeedback('bad')}>
              {translate('feedbackAskBad')}
            </button>
          </div>
          <input
            className={styles.feedbackBarNote}
            value={feedbackNote}
            placeholder={translate('feedbackAskNotePlaceholder')}
            onChange={(event) => setFeedbackNote(event.target.value)}
          />
          <div className={styles.feedbackBarFooter}>
            <button
              type="button"
              className={styles.feedbackSkip}
              onClick={() => {
                if (askFeedbackFor !== null) markFeedbackAsked(askFeedbackFor)
                setAskFeedbackFor(null)
              }}
            >
              {translate('feedbackAskSkip')}
            </button>
          </div>
        </div>
      ) : null}
      {overlayOpen ? renderToast() : null}
      {/*
        会议已加载、但轮询开始失败时也要告诉用户：否则界面继续显示**上一次**
        成功的快照，看起来一切正常，而实际上已经与磁盘不同步了。带上原因，
        并给出下一步（这条以前在 `return` 之后，永远不会渲染）。
      */}
      {fetchFailed === true ? (
        <div className={styles.fetchFailed}>
          {translate('fetchFailed')}
          {fetchError === '' ? null : <span className={styles.fetchErrorDetail}>{fetchError}</span>}
          <span className={styles.fetchErrorHint}>{translate('fetchFailedHint')}</span>
        </div>
      ) : null}
    </div>
  )
}
