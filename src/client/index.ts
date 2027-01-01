/**
 * dsh-plugin-roundtable — browser half.
 *
 * Four registrations (the first two are the pre-1.0 entries, the last two are
 * the ones that can be switched off independently in the settings page):
 *   1. `conversation.view` slot, id `roundtable` — the "圆桌会议" topology tab
 *      (left captain anchor, ring of expert nodes, directed edges with arrows,
 *      breathing-light activity, right-click edge menu, drag-to-connect).
 *   2. `settings.section` slot, id `roundtable` — the preference page
 *      (default collaboration mode + budget defaults + UI entries).
 *   3. `sidebar.panellist` slot, id `roundtable` — the left navigation entry;
 *      the same id addresses the `main` keyed panel below (host contract:
 *      a list id and the matching main key are the same string).
 *   4. `main` keyed slot, key `roundtable` — the read-only global panel
 *      (workspace scope + all meetings on the left, topology on the right).
 *
 * Entries 1/3/4 are gated by `conversationTabEnabled` / `sidebarEntryEnabled`.
 * Those preferences are read once asynchronously after apply (both default to
 * ON, so the UI keeps its pre-rc.9 shape until the host answers), and the
 * settings page broadcasts `roundtable:prefs-changed` after a successful save
 * so this module can dispose and re-register without a page reload.
 *
 * @module @y9931666/dsh-plugin-roundtable/client
 */

import type { Context } from '@deepseek-ai/cordis'
import type { RpcResult } from '@deepseek-ai/dsh-client-connection/client'// Type-only: pulls the conversation SlotMap merge ('conversation.view').
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
// Type-only: pulls the settings SlotMap merge ('settings.section').
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: pulls the tool SlotMap merge ('tool.call.toolview').
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
// Type-only: pulls the locale Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { RoundTableView, type RoundTableViewInjected } from './RoundTableView.tsx'
import { RoundTableSettings, type RoundTableSettingsInjected } from './RoundTableSettings.tsx'
import { RoundTablePanel, type RoundTablePanelInjected } from './RoundTablePanel.tsx'
import { SetupOverlay, type SetupOverlayInjected } from './SetupOverlay.tsx'
import { SetupPanel, SetupSidebarIcon, type SetupPanelInjected } from './SetupPanel.tsx'
import { RoundTableSidebarIcon } from './icons.tsx'
import { RoundTableStatusView } from './tool-views.tsx'
import { withSlotBoundary } from './slot-boundary.tsx'
import { en, NS, zh } from './locales.ts'
import { callRpc, type RpcCaller, type RpcEnvelope } from './wire.ts'
import { configureSetupStore } from './setup-store.ts'

/**
 * Required services: the two slots registries plus locale. `connection` is NOT
 * listed — cordis `inject` is load-gating (a name here keeps the whole client
 * plugin PENDING until that service exists), so listing the OPTIONAL fallback
 * transport meant a composition without it silently registered neither the
 * 圆桌会议 tab nor the settings page. It is read live via `ctx.get('connection')`
 * instead, which is what the RPC fallback below actually needs.
 */
export const inject = ['slots', 'locale']

/** Client connection shape: generic RPC caller over the host `/api` channel. */
interface ConnectionHandle {
  rpc: {
    call: (channel: string, endpoint: string, payload: unknown, signal?: AbortSignal) => Promise<RpcResult<unknown>>
  }
}

/**
 * `ctx.slots` is the host's real SlotRegistry face, mirrored member-for-member
 * in `ui-slots-anchor.d.ts` (it cannot be imported: the anchor must stay a
 * global script so the `@deepseek-ai/dsh-client-ui-slots` ambient module keeps
 * existing for this file's and `locales.ts`'s augmentations).
 */
type Slots = Context['slots']

/** 两个入口偏好的读回形状（只关心开关，缺字段 = 默认开）。 */
interface EntryPrefs {
  sidebarEntryEnabled?: boolean
  conversationTabEnabled?: boolean
  setupEntryEnabled?: boolean
}

/** `roundtable:prefs-changed`：设置页保存成功后广播的 window 事件名。 */
const PREFS_CHANGED_EVENT = 'roundtable:prefs-changed'

const NOOP_DISPOSER = (): void => {}

/**
 * 可选 UI 席位的失败隔离。
 *
 * 宿主对 `main`（keyed）与 `sidebar.panellist`（list）在同一 key/id、同优先级
 * 上的重复注册会直接抛错；旧版 `rightbar.session` 冲突更曾让整个宿主报
 * "Failed to load plugins"。任何单个席位冲突、宿主契约变化或其他插件先占位，
 * 都只放弃该席位并留一条告警，绝不让整个客户端插件 `apply` 失败。
 */
function guardUiSeat<T>(label: string, run: () => T): T | undefined {
  try {
    return run()
  } catch (error) {
    try {
      console.warn(`[roundtable] UI seat skipped (${label}):`, error)
    } catch {
      // 日志失败不能影响插件加载
    }
    return undefined
  }
}

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'roundtable: dictionaries')

  // `ctx.slots` is the host's real SlotRegistry face (see ui-slots-anchor.d.ts).
  const slots: Slots = ctx.slots

  type SlotKey = Parameters<Slots['entries']>[0]

  /**
   * 某个 keyed/list 席位是否已被占用。用 `entries()` 而非 `entriesOfSlot()`：
   * 前者包含被其他优先级遮蔽的条目，能避免"注册成功但永远不显示"的隐形冲突。
   */
  const seatTaken = (slotKey: SlotKey, field: 'key' | 'id', value: string): boolean => {
    try {
      if (typeof slots.entries !== 'function') return false
      return slots.entries(slotKey).some((row) => {
        const candidate = row as {
          options?: Record<string, unknown>
          entry?: Record<string, unknown>
        }
        const options = candidate.options ?? candidate.entry ?? (candidate as Record<string, unknown>)
        return options[field] === value
      })
    } catch {
      return false
    }
  }

  /** 首选 `base`；被其他插件占用时改用 `base-2`、`base-3`…（1~16 次探测）。 */
  const pickFreeSeat = (base: string, slotKey: SlotKey, field: 'key' | 'id'): string => {
    for (let i = 0; i < 16; i += 1) {
      const candidate = i === 0 ? base : `${base}-${i + 1}`
      if (!seatTaken(slotKey, field, candidate)) return candidate
    }
    return `${base}-${Date.now().toString(36)}`
  }

  /**
   * 侧栏行 id 与 `main` key 必须是同一个字符串。探测两边：任一被占用就整体
   * 换后缀，保证我们的行永远指向我们自己的面板，也不会顶掉别人的面板。
   */
  const pickFreePanelId = (base: string): string => {
    for (let i = 0; i < 16; i += 1) {
      const candidate = i === 0 ? base : `${base}-${i + 1}`
      if (!seatTaken('main', 'key', candidate) && !seatTaken('sidebar.panellist', 'id', candidate)) {
        return candidate
      }
    }
    return `${base}-${Date.now().toString(36)}`
  }

  // Optional transport: read lazily so this plugin loads whether or not the
  // host's generic connection channel is mounted in the current profile.
  // `ctx.get` is core cordis (non-strict: `undefined` when unavailable) but the
  // consumer build's Context type drops it, hence the structural read.
  const connection = (ctx as unknown as { get?: (name: string) => unknown })
    .get?.('connection') as ConnectionHandle | undefined
  // Preferred transport: the plugin's own web route (same registration as the
  // snapshot route). The host connection channel stays as a fallback for older
  // or non-web profiles, so an unreachable route degrades instead of breaking.
  const rpc: RpcCaller = async <T,>(endpoint: string, payload: unknown): Promise<RpcEnvelope<T>> => {
    const direct = await callRpc<T>(endpoint, payload)
    if (direct.ok || connection === undefined) return direct
    try {
      return await connection.rpc.call('/roundtable', endpoint, payload) as unknown as RpcEnvelope<T>
    } catch {
      return direct
    }
  }
  // 设置卡共享 store 的 RPC caller（浮层/侧栏面板真正渲染后才开始轮询与心跳）。
  configureSetupStore(rpc)

  // ---- Topology tab (conversation.view) --------------------------------
  const viewInjected = (): RoundTableViewInjected => ({
    rpc,
    t: ctx.locale.bind(NS) as (key: string) => string,
  })
  // Both entries are wrapped in a render-failure boundary: DSH retires a slot
  // entry that throws, which used to make a plugin bug look like "这个 Tab 根本
  // 不存在" with no message. See slot-boundary.tsx.
  //
  // 入口按偏好注册/注销（保存设置即生效）。`slots.inject` 的返回值是**幂等**
  // disposer：注销它既撤掉等待，也跑回调里那份注册的清理，因此保存后重注册
  // 不会留下重复条目。
  let tabDisposer: (() => void) | undefined
  const mountTab = (): void => {
    if (tabDisposer !== undefined) return
    tabDisposer = guardUiSeat('conversation.view', () => slots.inject('conversation.view', () => (
      guardUiSeat('conversation.view register', () => slots.register({
        name: 'conversation.view',
        id: pickFreeSeat('roundtable', 'conversation.view', 'id'),
        order: 30,
        label: () => ctx.locale.bind(NS)('tab'),
        locale: NS,
        inject: viewInjected,
      }, withSlotBoundary(RoundTableView))) ?? NOOP_DISPOSER
    )))
  }
  const unmountTab = (): void => {
    const dispose = tabDisposer
    tabDisposer = undefined
    guardUiSeat('conversation.view unmount', () => dispose?.())
  }

  // ---- Sidebar entry + global panel (sidebar.panellist / main) ---------
  // 宿主契约（ui-sidebar README + `SidebarPanelIconOwnerProps`）：list 的 id 与
  // root 作用域 `main` keyed 槽的 key 是**同一个字符串**，点行时宿主自己调
  // `layout.selectPanel(id)`；面板条目缺失时 selectPanel 抛错且不改选中态。
  // 所以注册顺序必须是「先 main，后 sidepanel 行」，注销时反序。
  const panelInjected = (): RoundTablePanelInjected => ({
    rpc,
    t: ctx.locale.bind(NS) as (key: string) => string,
  })
  let panelDisposer: (() => void) | undefined
  const mountSidebarEntry = (): void => {
    if (panelDisposer !== undefined) return
    panelDisposer = guardUiSeat('roundtable sidebar entry', () => slots.inject('main', () => {
      const panelId = pickFreePanelId('roundtable')
      const disposeMain = guardUiSeat('roundtable main register', () => slots.register({
        name: 'main',
        key: panelId,
        locale: NS,
        inject: panelInjected,
      }, withSlotBoundary(RoundTablePanel)))
      // 主面板没占上（冲突/宿主契约变化）：不放入口，避免点行时 selectPanel 抛错。
      if (disposeMain === undefined) return NOOP_DISPOSER

      let disposed = false
      // 行必须等 main 注册成功后才注入；回调可能被宿主拖到 main 已注销之后。
      const disposeRowInject = guardUiSeat('roundtable sidebar row inject', () => slots.inject('sidebar.panellist', () => {
        if (disposed) return NOOP_DISPOSER
        return guardUiSeat('roundtable sidebar row register', () => slots.register({
          name: 'sidebar.panellist',
          id: panelId,
          order: 40,
          label: () => ctx.locale.bind(NS)('sidebarEntry'),
          locale: NS,
        }, withSlotBoundary(RoundTableSidebarIcon))) ?? NOOP_DISPOSER
      }))

      return () => {
        disposed = true
        guardUiSeat('roundtable sidebar row unmount', () => disposeRowInject?.())
        guardUiSeat('roundtable main unmount', () => disposeMain())
      }
    }) ?? NOOP_DISPOSER)
  }
  const unmountSidebarEntry = (): void => {
    const dispose = panelDisposer
    panelDisposer = undefined
    guardUiSeat('roundtable sidebar entry unmount', () => dispose?.())
  }

  // ---- 会议设置入口（rc.21 M1）：侧边栏 main 面板 + 行 --------------------
  // 与主面板相同的宿主契约：main 必须先于 sidebar.panellist 注册，注销时反序。
  const setupInjected = (): SetupPanelInjected => ({
    rpc,
    t: ctx.locale.bind(NS) as (key: string) => string,
  })
  const setupIconInjected = (): { t: (key: string) => string } => ({
    t: ctx.locale.bind(NS) as (key: string) => string,
  })
  let setupPanelDisposer: (() => void) | undefined
  const mountSetupEntry = (): void => {
    if (setupPanelDisposer !== undefined) return
    setupPanelDisposer = guardUiSeat('roundtable-setup sidebar entry', () => slots.inject('main', () => {
      const panelId = pickFreePanelId('roundtable-setup')
      const disposeMain = guardUiSeat('roundtable-setup main register', () => slots.register({
        name: 'main',
        key: panelId,
        locale: NS,
        inject: setupInjected,
      }, withSlotBoundary(SetupPanel)))
      // 主面板没占上：不放入口，避免点行时 selectPanel 找不到面板。
      if (disposeMain === undefined) return NOOP_DISPOSER

      let disposed = false
      const disposeRowInject = guardUiSeat('roundtable-setup sidebar row inject', () => slots.inject('sidebar.panellist', () => {
        if (disposed) return NOOP_DISPOSER
        return guardUiSeat('roundtable-setup sidebar row register', () => slots.register({
          name: 'sidebar.panellist',
          id: panelId,
          order: 41,
          label: () => ctx.locale.bind(NS)('setupSidebarEntry'),
          locale: NS,
          inject: setupIconInjected,
        }, withSlotBoundary(SetupSidebarIcon))) ?? NOOP_DISPOSER
      }))

      return () => {
        disposed = true
        guardUiSeat('roundtable-setup sidebar row unmount', () => disposeRowInject?.())
        guardUiSeat('roundtable-setup main unmount', () => disposeMain())
      }
    }) ?? NOOP_DISPOSER)
  }
  const unmountSetupEntry = (): void => {
    const dispose = setupPanelDisposer
    setupPanelDisposer = undefined
    guardUiSeat('roundtable-setup sidebar entry unmount', () => dispose?.())
  }

  // ---- Settings page (settings.section) --------------------------------
  const settingsInjected = (): RoundTableSettingsInjected => ({
    rpc,
    t: ctx.locale.bind(NS) as (key: string) => string,
  })
  guardUiSeat('settings.section', () => slots.inject('settings.section', () => (
    guardUiSeat('settings.section register', () => slots.register({
      name: 'settings.section',
      id: pickFreeSeat('roundtable', 'settings.section', 'id'),
      order: 40,
      label: () => ctx.locale.bind(NS)('settingsNav'),
      locale: NS,
      inject: settingsInjected,
    }, withSlotBoundary(RoundTableSettings))) ?? NOOP_DISPOSER
  )))

  // ---- Tool view (tool.call.toolview, keyed by tool name) ---------------
  // 只认领本插件自己的工具名：宿主的 key 域是开放的，且"注册自己的工具是
  // additive"——未认领的 key 才回退到通用 tool 行，所以这不会影响任何其他工具。
  // 槽不存在时 inject 回调不执行，属安全降级。
  guardUiSeat('tool.call.toolview', () => slots.inject('tool.call.toolview', () => (
    guardUiSeat('tool.call.toolview register', () => slots.register({
      name: 'tool.call.toolview',
      key: 'roundtable_status',
    }, withSlotBoundary(RoundTableStatusView))) ?? NOOP_DISPOSER
  )))

  // ---- 全局会议设置浮层（shell.overlay，root list；宿主层本身点击穿透）---
  const overlayInjected = (): SetupOverlayInjected => ({
    rpc,
    t: ctx.locale.bind(NS) as (key: string) => string,
  })
  // 浮层不随 sidebarEntryEnabled 隐藏：它是“任何页面都能出现”的待确认卡入口；
  // 关闭/最小化只是用户偏好，不代表取消。无 pending 时组件返回 null。
  guardUiSeat('shell.overlay', () => slots.inject('shell.overlay', () => (
    guardUiSeat('shell.overlay register', () => slots.register({
      name: 'shell.overlay',
      id: pickFreeSeat('roundtable-setup-overlay', 'shell.overlay', 'id'),
      order: 60,
      locale: NS,
      inject: overlayInjected,
    }, withSlotBoundary(SetupOverlay))) ?? NOOP_DISPOSER
  )))

  // ---- 两个入口的开关 --------------------------------------------------
  //
  // 默认先注册（读到偏好之前界面与旧版一致），读到明确的 false 再注销：
  // RPC 不可用时插件只会"入口都在"，不会"入口都没了"。
  const syncEntries = (prefs: EntryPrefs | undefined): void => {
    if (prefs?.conversationTabEnabled !== false) mountTab()
    else unmountTab()
    if (prefs?.sidebarEntryEnabled !== false) mountSidebarEntry()
    else unmountSidebarEntry()
    if (prefs?.setupEntryEnabled !== false) mountSetupEntry()
    else unmountSetupEntry()
  }
  const loadEntryPrefs = (): void => {
    void rpc<EntryPrefs>('roundtable/prefs.get', {})
      .then((result) => {
        if (!result.ok) return
        syncEntries(result.value)
      })
      .catch(() => undefined)
  }
  mountTab()
  mountSidebarEntry()
  mountSetupEntry()
  loadEntryPrefs()

  // 设置页保存成功后广播一次；注册表不在 React 树里，只能这样把"保存"接到
  // "重新注册"。没有 window（SSR / 测试环境）时静默跳过。
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    const onPrefsChanged = (): void => loadEntryPrefs()
    window.addEventListener(PREFS_CHANGED_EVENT, onPrefsChanged)
    ctx.effect(
      () => () => window.removeEventListener(PREFS_CHANGED_EVENT, onPrefsChanged),
      'roundtable: entry prefs sync',
    )
  }
}

// ---- 已移除：rightbar.session 常驻（v0.2.36 批次遗留，实测会把宿主顶崩）----
//
// 实测报错（DSH 启动横幅 "Failed to load plugins"）：
//
//   failed to apply loader entry 187e555d (@deepseek-ai/dsh-client-ui-sidebar-right):
//   single slot "rightbar.session" already has a registration at priority 0
//   (registered by Ba) — register at a different priority to shadow it (lowest renders)
//
// 为什么会必然发生：`rightbar.session` 是 **single** 槽，而宿主
// `@deepseek-ai/dsh-client-ui-sidebar-right/lib/client.js` 的注册是「先声明、
// 后注册」两条语句 —— `slots.inject('rightbar', …)` 内先
// `register({ name:'rightbar', children:{ 'rightbar.session': {kind:'single'} } })`
// 提交声明，下一条语句才注册它自己的条目。按宿主 registry.d.ts 的 inject 契约，
// 「声明已提交」这一刻就会同步跑所有等待该键的回调，于是本插件恰好落在这个
// 空档里：读 `entries()` 还是 0（守门失效）→ 抢先用 priority 0 占位 →
// 宿主随后注册同优先级条目被 SlotCore 直接拒绝，**整个宿主右侧栏插件 apply 失败**。
//
// 而且 `priority: -1` 是无效的：宿主 runner（dsh-cordis-client-runner）对非 chain
// 槽会覆盖 options.priority 自行分配。更致命的是被遮蔽的那条宿主条目同时声明了
// `sidebar.right.pane.tab` / `.title` / `.tab.menu.item` 三条子槽，一旦被顶掉，
// 右侧栏整套 tab 体系就失去声明者。宿主 registry.d.ts 对 single 槽的说明本身就是
// 「DO NOT register here」。
//
// 结论：single 槽第三方插件一律不碰。会议面板继续由 `conversation.view`
// 标签页 + 上面新增的 `sidebar.panellist`/`main` **list/keyed** 槽承载
// （后两者是宿主文档明确留给插件追加的席位），能力不减。
