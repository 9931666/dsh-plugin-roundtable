/**
 * 两个界面入口的**注册闸门**（产物级，与 inject.test.mjs 同一套路）。
 *
 * 钉住的行为：
 *   1. apply 后默认四个界面入口都在（标签页 / 主面板 / 侧边栏行 / 设置页），
 *      且 `main` 一定排在 `sidebar.panellist` 之前 —— 宿主点行时会执行
 *      `layout.selectPanel(id)`，主面板条目缺失那一刻会抛错；
 *   2. 设置页保存后广播 `roundtable:prefs-changed`，插件据此**注销**两个入口
 *      （标签页 + 侧边栏行 + 主面板），再广播一次能**重新注册**回来 ——
 *      也就是"重注册前先 dispose"确实幂等，不会留下重复条目；
 *   3. 两个开关互相独立：只关标签页时侧边栏入口仍在。
 *
 * 这里读的是构建产物 `lib/client.js`：宿主真正加载的是它，源绿而产物说谎
 * 的坑在 inject.test.mjs 里已经踩过一次（见该文件头注释）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const pluginDir = resolve(here, '..')

/**
 * 产物是否存在（口径与 inject.test.mjs 一致）：`lib/` 被 .gitignore 排除，
 * 干净 clone 上必然没有产物 —— 那时显式 skip 并说明原因，而不是静默失败。
 */
const BUNDLE_READY = existsSync(join(pluginDir, 'lib', 'index.js'))
  && existsSync(join(pluginDir, 'lib', 'client.js'))
const SKIP_REASON = 'lib/ 未构建（干净 clone 的常态）：先跑 `npm run build` 再复验入口注册'

/**
 * 按 DSH 客户端模块系统的方式执行 lib/client.js。
 *
 * 关键点：bundle 整体被 `new Function('window', 'globalThis', source)` 包起来，
 * 所以模块代码里的 `window` 解析成**传入的那个对象**（而不是 globalThis.window）。
 * 这里传入一个带 addEventListener/dispatchEvent 的假 window —— 这正是宿主里
 * 真实存在的形状，也让"保存设置 → 广播事件 → 重新注册"这条链可测。
 */
function loadClientBundle() {
  const requireFromPlugin = createRequire(join(pluginDir, 'package.json'))
  const source = readFileSync(join(pluginDir, 'lib', 'client.js'), 'utf8')
  const table = new Map()
  for (const spec of ['react', 'react/jsx-runtime', 'react-dom']) {
    try { table.set(spec, requireFromPlugin(spec)) } catch { /* 非必需 */ }
  }

  const listeners = new Map()
  const window = {
    addEventListener(type, fn) { listeners.set(type, fn) },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type) },
    dispatch(type) {
      const fn = listeners.get(type)
      assert.ok(typeof fn === 'function', `插件没有监听 ${type}`)
      fn({ type })
    },
  }

  let registration = null
  window.__ModuleLoader__ = { load(reg) { registration = reg } }
  new Function('window', 'globalThis', source)(window, globalThis)
  assert.ok(registration !== null, 'lib/client.js 没有调用 __ModuleLoader__.load')

  const exports = registration.factory((spec) => {
    if (table.has(spec)) return table.get(spec)
    throw new Error(`bundle 请求了模块表里没有的 "${spec}"（externals 漂移）`)
  })
  return { exports, window, listeners }
}

/**
 * 与宿主同形的最小 ctx：`inject` 保存回调并返回幂等 disposer（注销时跑回调
 * 里那份注册的清理），所以"注销是否真的发生"可以直接用 registry 断言。
 */
function fakeCtx(options = {}) {
  const registered = []
  /** 模拟其他插件已占用的席位（只用于 entries() 探测，不参与注册/注销）。 */
  const preRegistered = options.preRegistered ?? []
  return {
    registered,
    ctx: {
      effect(fn) {
        const cleanup = fn()
        return typeof cleanup === 'function' ? cleanup : () => {}
      },
      /** cordis 的 ctx.get：服务缺失返回 undefined。 */
      get() { return undefined },
      locale: {
        register() { return () => {} },
        bind(ns) { return (key) => `${ns}:${key}` },
      },
      slots: {
        entries(key) {
          return [...preRegistered, ...registered]
            .filter((row) => row.entry.name === key)
            .map((row) => ({ options: row.entry }))
        },
        inject(_key, callback) {
          let active = callback()
          return () => {
            if (typeof active !== 'function') return
            const dispose = active
            active = undefined
            dispose()
          }
        },
        register(entry, component) {
          if (typeof options.failRegister === 'function' && options.failRegister(entry)) {
            throw new Error(`simulated slot registration failure at ${entry.name}`)
          }
          const row = { entry, component }
          registered.push(row)
          let disposed = false
          return () => {
            if (disposed) return
            disposed = true
            const index = registered.indexOf(row)
            if (index >= 0) registered.splice(index, 1)
          }
        },
      },
    },
  }
}

/** 让 RPC 的 Promise 链跑完（fetch 桩是同步 resolve 的）。 */
async function settle() {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

/** 注册表里的 entry name 列表（注册顺序）。 */
function names(registered) {
  return registered.map((row) => row.entry.name)
}

/** fetch 桩：永远回答当前这份偏好。 */
function stubFetch(getPrefs) {
  const saved = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, value: getPrefs() }) })
  return () => { globalThis.fetch = saved }
}

function hasMain(registered, key) {
  return registered.some((row) => row.entry.name === 'main' && row.entry.key === key)
}

function hasRow(registered, id) {
  return registered.some((row) => row.entry.name === 'sidebar.panellist' && row.entry.id === id)
}

test('默认入口：旧四入口 + 全局浮层 + 会议设置入口，且 main 先于对应 sidebar 行', { skip: BUNDLE_READY ? false : SKIP_REASON }, async () => {
  const { exports } = loadClientBundle()
  const { registered, ctx } = fakeCtx()
  const restoreFetch = stubFetch(() => ({
    sidebarEntryEnabled: true,
    conversationTabEnabled: true,
    setupEntryEnabled: true,
  }))
  try {
    exports.apply(ctx)
    await settle()
  } finally {
    restoreFetch()
  }

  const list = names(registered)
  for (const key of ['conversation.view', 'main', 'sidebar.panellist', 'settings.section', 'shell.overlay']) {
    assert.ok(list.includes(key), `没有注册 ${key}（当前：${list.join(', ')}）`)
  }
  assert.ok(hasMain(registered, 'roundtable'), '缺少 key=roundtable 的 main 面板')
  assert.ok(hasRow(registered, 'roundtable'), '缺少 id=roundtable 的侧边栏行')
  assert.ok(hasMain(registered, 'roundtable-setup'), '缺少 key=roundtable-setup 的会议设置主面板')
  assert.ok(hasRow(registered, 'roundtable-setup'), '缺少 id=roundtable-setup 的侧边栏行')

  // 每个 list id 对应的 main 必须先注册：宿主点行时 selectPanel 找不到面板会抛错。
  for (const key of ['roundtable', 'roundtable-setup']) {
    const mainIndex = registered.findIndex((row) => row.entry.name === 'main' && row.entry.key === key)
    const rowIndex = registered.findIndex((row) => row.entry.name === 'sidebar.panellist' && row.entry.id === key)
    assert.ok(mainIndex >= 0 && rowIndex >= 0 && mainIndex < rowIndex, `${key}: main 必须先于 sidebar 行注册`)
  }

  const row = registered.find((item) => item.entry.name === 'sidebar.panellist' && item.entry.id === 'roundtable')
  assert.equal(row.entry.order, 40)
  assert.equal(row.entry.label(), 'roundtable:sidebarEntry')
  assert.deepEqual(row.entry.inject, undefined, '旧圆桌图标行不需要 inject face（宿主只传 size/active）')

  const setupRow = registered.find((item) => item.entry.name === 'sidebar.panellist' && item.entry.id === 'roundtable-setup')
  assert.equal(setupRow.entry.order, 41)
  assert.equal(setupRow.entry.label(), 'roundtable:setupSidebarEntry')
  assert.equal(typeof setupRow.entry.inject().t, 'function', '会议设置图标需要 t 来标注待确认圆点')

  const panel = registered.find((item) => item.entry.name === 'main' && item.entry.key === 'roundtable')
  const face = panel.entry.inject()
  assert.equal(typeof face.rpc, 'function')
  assert.equal(typeof face.t, 'function')
  const setupPanel = registered.find((item) => item.entry.name === 'main' && item.entry.key === 'roundtable-setup')
  const setupFace = setupPanel.entry.inject()
  assert.equal(typeof setupFace.rpc, 'function')
  assert.equal(typeof setupFace.t, 'function')

  const overlay = registered.find((item) => item.entry.name === 'shell.overlay')
  assert.equal(overlay.entry.id, 'roundtable-setup-overlay')
  assert.equal(typeof overlay.entry.inject().rpc, 'function')
})

test('广播 prefs-changed：入口注销后能再注册回来（幂等），全局浮层始终保留', { skip: BUNDLE_READY ? false : SKIP_REASON }, async () => {
  const { exports, window } = loadClientBundle()
  const { registered, ctx } = fakeCtx()
  let prefs = { sidebarEntryEnabled: true, conversationTabEnabled: true, setupEntryEnabled: true }
  const restoreFetch = stubFetch(() => prefs)
  try {
    exports.apply(ctx)
    await settle()
    assert.ok(names(registered).includes('conversation.view'))

    // 全关：标签页 + 两个侧边栏入口一起消失；设置页、工具视图与全局浮层仍在。
    prefs = { sidebarEntryEnabled: false, conversationTabEnabled: false, setupEntryEnabled: false }
    window.dispatch('roundtable:prefs-changed')
    await settle()
    assert.deepEqual(names(registered).sort(), ['settings.section', 'shell.overlay', 'tool.call.toolview'])

    // 全开：能重新注册回来，且没有重复条目。
    prefs = { sidebarEntryEnabled: true, conversationTabEnabled: true, setupEntryEnabled: true }
    window.dispatch('roundtable:prefs-changed')
    await settle()
    assert.deepEqual(
      names(registered).sort(),
      [
        'conversation.view', 'main', 'main', 'settings.section', 'shell.overlay',
        'sidebar.panellist', 'sidebar.panellist', 'tool.call.toolview',
      ],
    )
  } finally {
    restoreFetch()
  }
})

test('入口开关互相独立：关标签页不影响侧栏；关旧侧栏不影响会议设置入口', { skip: BUNDLE_READY ? false : SKIP_REASON }, async () => {
  const { exports, window } = loadClientBundle()
  const { registered, ctx } = fakeCtx()
  let prefs = { sidebarEntryEnabled: true, conversationTabEnabled: true, setupEntryEnabled: true }
  const restoreFetch = stubFetch(() => prefs)
  try {
    exports.apply(ctx)
    await settle()

    prefs = { sidebarEntryEnabled: true, conversationTabEnabled: false, setupEntryEnabled: true }
    window.dispatch('roundtable:prefs-changed')
    await settle()
    const list = names(registered)
    assert.ok(!list.includes('conversation.view'), '关掉 conversationTabEnabled 后标签页仍在注册')
    assert.ok(hasRow(registered, 'roundtable'))
    assert.ok(hasRow(registered, 'roundtable-setup'))
    assert.ok(hasMain(registered, 'roundtable'))
    assert.ok(hasMain(registered, 'roundtable-setup'))

    prefs = { sidebarEntryEnabled: false, conversationTabEnabled: true, setupEntryEnabled: true }
    window.dispatch('roundtable:prefs-changed')
    await settle()
    assert.ok(names(registered).includes('conversation.view'), '关掉 sidebarEntryEnabled 不该影响标签页')
    assert.ok(!hasMain(registered, 'roundtable'), '旧圆桌主面板应跟着 sidebarEntryEnabled 注销')
    assert.ok(!hasRow(registered, 'roundtable'), '旧圆桌侧栏行应跟着 sidebarEntryEnabled 注销')
    assert.ok(hasMain(registered, 'roundtable-setup'), 'setupEntryEnabled=true 时会议设置入口不跟着旧侧栏开关消失')
    assert.ok(hasRow(registered, 'roundtable-setup'))

    prefs = { sidebarEntryEnabled: true, conversationTabEnabled: true, setupEntryEnabled: false }
    window.dispatch('roundtable:prefs-changed')
    await settle()
    assert.ok(!hasMain(registered, 'roundtable-setup'), 'setupEntryEnabled=false 应注销会议设置主面板')
    assert.ok(!hasRow(registered, 'roundtable-setup'), 'setupEntryEnabled=false 应注销会议设置侧栏行')
    assert.ok(hasMain(registered, 'roundtable'))
    assert.ok(hasRow(registered, 'roundtable'))
    assert.ok(names(registered).includes('shell.overlay'), '全局浮层不随侧栏入口开关注销')
  } finally {
    restoreFetch()
  }
})

test('席位被其他插件占用：main/sidebar 成对自动换后缀，设置页 id 也让位，不抛错', { skip: BUNDLE_READY ? false : SKIP_REASON }, async () => {
  const { exports } = loadClientBundle()
  const { registered, ctx } = fakeCtx({
    preRegistered: [
      { entry: { name: 'main', key: 'roundtable' }, component: null },
      { entry: { name: 'sidebar.panellist', id: 'roundtable' }, component: null },
      { entry: { name: 'main', key: 'roundtable-setup' }, component: null },
      { entry: { name: 'sidebar.panellist', id: 'roundtable-setup' }, component: null },
      { entry: { name: 'settings.section', id: 'roundtable' }, component: null },
    ],
  })
  const restoreFetch = stubFetch(() => ({
    sidebarEntryEnabled: true,
    conversationTabEnabled: true,
    setupEntryEnabled: true,
  }))
  try {
    exports.apply(ctx)
    await settle()
  } finally {
    restoreFetch()
  }

  assert.ok(hasMain(registered, 'roundtable-2'), '旧圆桌 main 应换成 roundtable-2')
  assert.ok(hasRow(registered, 'roundtable-2'), '旧圆桌侧栏行应与 main 用同一个后缀 id')
  assert.ok(hasMain(registered, 'roundtable-setup-2'), '会议设置 main 应换成 roundtable-setup-2')
  assert.ok(hasRow(registered, 'roundtable-setup-2'), '会议设置侧栏行应与 main 用同一个后缀 id')
  const settings = registered.filter((row) => row.entry.name === 'settings.section')
  assert.ok(settings.some((row) => row.entry.id === 'roundtable-2'), '设置页 id 被占用时也应让位')

  for (const id of ['roundtable-2', 'roundtable-setup-2']) {
    const mainIndex = registered.findIndex((row) => row.entry.name === 'main' && row.entry.key === id)
    const rowIndex = registered.findIndex((row) => row.entry.name === 'sidebar.panellist' && row.entry.id === id)
    assert.ok(mainIndex >= 0 && rowIndex >= 0 && mainIndex < rowIndex, `${id}: main 必须先于 sidebar 行注册`)
  }
})

test('单个席位注册抛错被隔离：apply 不抛错，其他入口继续注册且不留下空面板入口', { skip: BUNDLE_READY ? false : SKIP_REASON }, async () => {
  const { exports, window } = loadClientBundle()
  const { registered, ctx } = fakeCtx({
    failRegister: (entry) =>
      entry.name === 'settings.section'
      || (entry.name === 'main' && entry.key === 'roundtable-setup'),
  })
  const restoreFetch = stubFetch(() => ({
    sidebarEntryEnabled: true,
    conversationTabEnabled: true,
    setupEntryEnabled: true,
  }))
  try {
    assert.doesNotThrow(() => exports.apply(ctx), '单个席位失败不得让整个客户端插件 apply 失败')
    await settle()
  } finally {
    restoreFetch()
  }

  assert.ok(!hasMain(registered, 'roundtable-setup'), '会议设置 main 注册失败（模拟）')
  assert.ok(!hasRow(registered, 'roundtable-setup'), 'main 失败时不能留下指向空面板的侧栏行')
  assert.ok(hasMain(registered, 'roundtable'), '旧圆桌 main 不应受牵连')
  assert.ok(hasRow(registered, 'roundtable'), '旧圆桌侧栏行不应受牵连')
  const list = names(registered)
  assert.ok(list.includes('conversation.view'), '会话标签页不应受牵连')
  assert.ok(list.includes('shell.overlay'), '全局浮层不应受牵连')
  assert.ok(!list.includes('settings.section'), '设置页注册失败（模拟）')

  // 偏好广播的监听仍在：触发一次不应抛错。
  assert.doesNotThrow(() => window.dispatch('roundtable:prefs-changed'))
  await settle()
})
