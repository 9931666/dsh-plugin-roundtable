/**
 * 圆桌全局面板（宿主 `main` keyed 槽，key = `roundtable`）。
 *
 * 与 `conversation.view` 的「圆桌会议」标签页互补：标签页只活在某个对话里，
 * 而这里是**跨对话、跨工作区**的只读入口 —— 左侧列出全部会议（可按工作区
 * 收窄），右侧复用同一个 `RoundTableView` 渲染拓扑。
 *
 * 三条刻意约束：
 *   1. **只读**：左侧列表没有删除 / 导出 / 跳转对话，点击只切换右侧视图。
 *   2. **不碰会话**：主面板的 key 不是 `conversation`，宿主不给它会话绑定，
 *      所以这里绝不调用任何会话级服务，只读 `fetchMeetings()` 与插件自己的 RPC。
 *   3. **不复制拓扑实现**：右侧就是 `RoundTableView`，用 `key` + 受控的
 *      `controlledMeetingId` 让切换生效，避免两套画布、两套选择器各自漂移。
 *
 * @module @y9931666/dsh-plugin-roundtable/client/RoundTablePanel
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type * as React from 'react'
import type { SessionId } from '@deepseek-ai/dsh-client-connection/client'
import type { RpcCaller, WireMeeting } from './wire.ts'
import { fetchMeetings } from './wire.ts'
import { RoundTableView, sourcePrefix } from './RoundTableView.tsx'
import { InlineIcon } from './icons.tsx'
import { MeetingDeleteButton } from './MeetingDeleteButton.tsx'
import styles from './RoundTablePanel.module.css'

export interface RoundTablePanelInjected {
  rpc: RpcCaller
  /** Locale-bound translator for the roundtable namespace. */
  t: (key: string) => string
}

export interface RoundTablePanelProps extends RoundTablePanelInjected {}

/**
 * 左侧列表的轮询间隔。
 *
 * 面板是**唯一的轮询者**：它把拿到的整份快照通过 `providedMeetings` 下传给
 * 右侧的 `RoundTableView`，后者不再自己拉全量（M3 —— 早先面板 2s + 内嵌视图
 * 1s 各拉一份跨工作区全量快照，等于双倍负载，而明细视图其实只需要同一份数据）。
 */
const POLL_MS = 2000

/** 范围选择的哨兵值：全部工作区。 */
const ALL_WORKSPACES = '__all__'

/** 一场会议"最近活动"的时间戳：取最新发言，没有发言则退回 0。 */
function lastActivityAt(meeting: WireMeeting): number {
  let latest = 0
  for (const utterance of meeting.recent ?? []) {
    if (typeof utterance.ts === 'number' && utterance.ts > latest) latest = utterance.ts
  }
  return latest
}

/** 会议状态文案：区分 进行中 / 已闭麦（预算耗尽）/ 已结束或归档。 */
function statusKey(meeting: WireMeeting): string {
  if (meeting.status === 'ended' || meeting.status === 'archived') return 'panelStatusEnded'
  if (meeting.status === 'muted') return 'panelStatusMuted'
  return 'panelStatusActive'
}

/** 是否仍处于"进行中"（绿色/强调点）；已结束、已归档、已闭麦都算弱状态。 */
function isWeakStatus(meeting: WireMeeting): boolean {
  return meeting.status === 'ended' || meeting.status === 'archived' || meeting.status === 'muted'
}

export function RoundTablePanel(props: RoundTablePanelProps): React.JSX.Element {
  const { rpc, t } = props
  const [meetings, setMeetings] = useState<WireMeeting[]>([])
  const [scope, setScope] = useState<string>(ALL_WORKSPACES)
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined)
  /** 左栏会议列表是否展开；只是当前页布局状态，刷新后默认展开，不动数据。 */
  const [leftOpen, setLeftOpen] = useState(true)
  const [deleteError, setDeleteError] = useState('')
  const [failed, setFailed] = useState(false)
  const listLabelId = useId()
  // 每次本地删除提交后 +1；在途 poll 先拿到的旧快照若带着已删会议，回来时作废。
  const deletionEpoch = useRef(0)
  // 快照路线慢时不要叠请求：轮询与手动刷新共用同一个 load。
  const inflight = useRef(false)
  // 失败状态的最新值：退避循环在 effect 闭包里读不到 state 的新值，
  // 用 ref 镜像一份，避免把「刚失败」判成「没失败」而原地重试。
  const failedRef = useRef(false)

  const load = useCallback(async (): Promise<void> => {
    if (inflight.current) return
    inflight.current = true
    try {
      // 不带 session 参数 = 宿主返回全部工作区的会议（与「互通」开关无关：
      // 这个面板本身就是跨对话视图）。
      const epochAtStart = deletionEpoch.current
      const next = await fetchMeetings()
      // 请求在途期间发生了本地删除：这份响应可能早于删除，不能把已删会议写回。
      if (deletionEpoch.current !== epochAtStart) return
      setMeetings(next)
      setFailed(false)
      failedRef.current = false
    } catch {
      setFailed(true)
      failedRef.current = true
    } finally {
      inflight.current = false
    }
  }, [])

  // 轮询 + 手动刷新共用同一个 load；离开面板即停表。
  //
  // 这里刻意**不是** `setInterval`（P2-2）：固定间隔在接口坏掉时会按原频率
  // 一直重试，把控制台与宿主日志刷满 —— 那正是 L7 在会话视图里修过的问题，
  // 只是换了个入口。现在与拓扑视图共用同一套退避语义：
  // 连续失败 3 次 → 5s，5 次 → 15s；页面隐藏时降到 15s；切回前台立即补拉。
  useEffect(() => {
    let alive = true
    let timer: number | undefined
    let failStreak = 0
    const schedule = (): void => {
      const base = document.visibilityState === 'hidden' ? 15000 : 1000
      const delay = failStreak >= 5 ? 15000 : failStreak >= 3 ? 5000 : base
      timer = window.setTimeout(() => { void cycle() }, delay)
    }
    const cycle = async (): Promise<void> => {
      await load()
      if (!alive) return
      failStreak = failedRef.current ? failStreak + 1 : 0
      schedule()
    }
    const onVisibility = (): void => {
      if (!alive || document.visibilityState !== 'visible') return
      if (timer !== undefined) window.clearTimeout(timer)
      void cycle()
    }
    document.addEventListener('visibilitychange', onVisibility)
    void cycle()
    return () => {
      alive = false
      document.removeEventListener('visibilitychange', onVisibility)
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [load])

  /** 工作区选项：来自会议数据的去重，空字符串（旧会议没有该字段）不参与。 */
  const workspaces = useMemo(() => {
    const seen = new Set<string>()
    for (const meeting of meetings) {
      const name = typeof meeting.workspace === 'string' ? meeting.workspace.trim() : ''
      if (name !== '') seen.add(name)
    }
    return [...seen].sort((a, b) => a.localeCompare(b))
  }, [meetings])

  // 选中的工作区消失（会议全被删了）时回退到"全部"，避免下拉出现空值。
  useEffect(() => {
    if (scope !== ALL_WORKSPACES && !workspaces.includes(scope)) setScope(ALL_WORKSPACES)
  }, [scope, workspaces])

  /** 范围过滤 + 排序：最近有发言的排前面，其余按名称（同一时间戳时按中文/英文名）。 */
  const visible = useMemo(() => {
    const filtered = scope === ALL_WORKSPACES
      ? meetings
      : meetings.filter((meeting) => (meeting.workspace ?? '').trim() === scope)
    return [...filtered].sort((a, b) => {
      const byActivity = lastActivityAt(b) - lastActivityAt(a)
      if (byActivity !== 0) return byActivity
      return a.name.localeCompare(b.name)
    })
  }, [meetings, scope])

  const selected = visible.find((meeting) => meeting.id === selectedId) ?? visible[0]

  // 选中态只有一个来源：这里。筛选把当前会议筛掉、或删除了一整场之后，
  // 立刻把 id 收回到列表里真实存在的那一场，避免左侧高亮与右侧错位。
  useEffect(() => {
    if (selected === undefined) return
    if (selected.id !== selectedId) setSelectedId(selected.id)
  }, [selected, selectedId])

  const handleMeetingDeleted = useCallback((meetingId: string): void => {
    deletionEpoch.current += 1
    setMeetings((previous) => previous.filter((meeting) => meeting.id !== meetingId))
  }, [])

  const handleDeleted = useCallback((meetingId: string): void => {
    handleMeetingDeleted(meetingId)
    setDeleteError('')
  }, [handleMeetingDeleted])

  return (
    <div className={styles.root} data-left-open={leftOpen ? 'true' : 'false'}>
      {/* 左栏：展开时是「收起按钮 + 标题块 + 会议清单」一整块；收起时整块不渲染，
          不留窄竖条和分隔线 —— 展开入口是主区左上角的圆桌 logo。 */}
      {leftOpen ? (
        <div className={styles.leftColumn}>
          <div className={styles.leftHeader}>
            <button
              type="button"
              className={styles.panelToggle}
              aria-expanded="true"
              aria-controls="roundtable-meeting-list"
              aria-label={t('collapseSidebar')}
              title={t('collapseSidebar')}
              onClick={() => setLeftOpen(false)}
            >
              <InlineIcon name="panelLeft" size={17} />
            </button>
            <div className={styles.heading}>
              <span className={styles.mark} aria-hidden="true"><InlineIcon name="roundtable" size={18} /></span>
              <div className={styles.headingText}>
                <span className={styles.title}>{t('sidebarEntry')}</span>
              </div>
            </div>
          </div>
          <nav className={styles.list} id="roundtable-meeting-list" aria-labelledby={listLabelId}>
          <div className={styles.listHead}>
            <span id={listLabelId} className={styles.listTitle}>{t('panelListTitle')}</span>
            <span className={styles.listCount} aria-label={t('panelCountAria').replace('{n}', String(visible.length))}>
              {visible.length}
            </span>
          </div>
          {visible.length === 0 ? (
            <div className={styles.listEmpty}>{t('panelEmpty')}</div>
          ) : (
            visible.map((meeting) => {
              const active = selected !== undefined && meeting.id === selected.id
              const weak = isWeakStatus(meeting)
              const expertCount = meeting.nodes.filter((node) => node.status !== 'removed').length
              const workspace = (meeting.workspace ?? '').trim()
              return (
                <button
                  key={meeting.id}
                  type="button"
                  className={active ? `${styles.item} ${styles.itemActive}` : styles.item}
                  aria-current={active ? 'true' : undefined}
                  onClick={() => setSelectedId(meeting.id)}
                >
                  <span className={styles.itemTop}>
                    <span
                      className={weak ? styles.statusDotEnded : styles.statusDotActive}
                      aria-hidden="true"
                    />
                    <span className={styles.itemName}>{meeting.name}</span>
                  </span>
                  <span
                    className={weak
                      ? `${styles.status} ${meeting.status === 'muted' ? styles.statusMuted : styles.statusEnded}`
                      : styles.status}
                  >
                    {t(statusKey(meeting))}
                  </span>
                  <span className={styles.itemMeta}>
                    {sourcePrefix(meeting.captainSessionId)}
                    {workspace === '' ? '' : ` · ${workspace}`}
                  </span>
                  <span className={styles.itemMeta}>
                    {t('panelMeta')
                      .replace('{rounds}', String(meeting.round))
                      .replace('{experts}', String(expertCount))}
                  </span>
                </button>
              )
            })
          )}
          </nav>
        </div>
      ) : null}
      <div className={styles.detail}>
          {failed || deleteError !== '' ? (
            <div className={styles.detailError} role="status">
              {deleteError !== '' ? deleteError : t('fetchFailed')}
            </div>
          ) : null}
          {selected === undefined ? null : (
            // key 让每次切换都重新挂载拓扑视图；受控的 controlledMeetingId
            // 保证首帧就选中这一场（而不是列表里的第一场）。
            <div className={styles.detailView}>
              <RoundTableView
                key={selected.id}
                sessionId={selected.captainSessionId as unknown as SessionId}
                rpc={rpc}
                t={t}
                controlledMeetingId={selected.id}
                onMeetingDeleted={handleMeetingDeleted}
                leading={leftOpen ? undefined : (
                  <button
                    type="button"
                    className={styles.reopenMark}
                    aria-expanded="false"
                    aria-controls="roundtable-meeting-list"
                    aria-label={t('expandSidebar')}
                    title={t('expandSidebar')}
                    onClick={() => setLeftOpen(true)}
                  >
                    <InlineIcon name="roundtable" size={18} />
                  </button>
                )}
                trailing={(
                  <div className={styles.controls}>
                    <span className={styles.scopeWrap}>
                      <InlineIcon name="folder" size={14} />
                      <select
                        className={styles.scope}
                        value={scope}
                        aria-label={t('panelAllWorkspaces')}
                        onChange={(event) => setScope(event.target.value)}
                      >
                        <option value={ALL_WORKSPACES}>{t('panelAllWorkspaces')}</option>
                        {workspaces.map((workspace) => (
                          <option key={workspace} value={workspace}>{workspace}</option>
                        ))}
                      </select>
                    </span>
                    <button type="button" className={styles.refresh} onClick={() => { void load() }}>
                      <InlineIcon name="refresh" size={14} />
                      {t('panelRefresh')}
                    </button>
                    <MeetingDeleteButton
                      rpc={rpc}
                      t={t}
                      meetingId={selected.id}
                      meetingName={selected.name}
                      workspace={selected.workspace}
                      className={`${styles.refresh} ${styles.destructive}`}
                      onDeleted={() => handleDeleted(selected.id)}
                      onError={setDeleteError}
                    />
                  </div>
                )}
                // 面板已经在轮询同一份全量快照：下传给它，视图**不再自己拉**
                // （M3：早先是 2s + 1s 两份跨工作区全量，重复且浪费）。
                providedMeetings={meetings}
              />
            </div>
          )}
      </div>
    </div>
  )
}
