/**
 * 设置保存链路审计（2027-01-01）：
 * - 显式「保存」按钮必须真正写库；
 * - 所有即时写入（路由/预设/阵容）统一走串行 prefs 队列，并用最新 ref；
 * - 底部「保存设置」不能用渲染闭包里的旧 prefs 覆盖即时写入的新值。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pluginDir = resolve(here, '..')
const readClient = (name) => readFileSync(join(pluginDir, 'src', 'client', name), 'utf8')

test('显式保存按钮都调用写库 RPC / 持久化函数', () => {
  const prompt = readClient('PromptSettings.tsx')
  for (const endpoint of ['roundtable/prompts.save', 'roundtable/prompts.restore', 'roundtable/prompts.delete']) {
    assert.ok(prompt.includes(endpoint), `提示词片段操作应调用 ${endpoint}`)
  }
  const tools = readClient('ToolLibrarySettings.tsx')
  for (const endpoint of ['roundtable/tools.save', 'roundtable/tools.verify', 'roundtable/tools.delete']) {
    assert.ok(tools.includes(endpoint), `工具库操作应调用 ${endpoint}`)
  }
  const setup = readClient('SetupCard.tsx')
  assert.ok(setup.includes('savePlanDefaults(rpc, draft)'), '设置卡「保存为默认」应走持久化函数')
  const view = readClient('RoundTableView.tsx')
  assert.ok(view.includes("'roundtable/kb.path.set'"), '知识库路径保存应调用写库 RPC')
})

test('阵容预设与路由/角色预设一样走串行队列，不再直接 rpc 整包覆盖', () => {
  const settings = readClient('RoundTableSettings.tsx')
  const start = settings.indexOf('const persistSquads')
  assert.ok(start >= 0, '缺少 persistSquads')
  const end = settings.indexOf('\n  }\n', start)
  const fn = settings.slice(start, end)
  assert.ok(fn.includes('patch({ squads: next })'), '应同步更新本地状态/ref')
  assert.ok(fn.includes('enqueuePrefsWrite('), '阵容写入应进入串行偏好队列')
  assert.ok(fn.includes('squads: next'), '提交时应带上新的 squads')
  assert.ok(!fn.includes("rpc<RoundTablePrefs>('roundtable/prefs.set'"), '不应再绕过队列直接写')
})

test('底部保存使用 ref 当前值，不覆盖即时写入的新值', () => {
  const settings = readClient('RoundTableSettings.tsx')
  const start = settings.indexOf('const save = (): void => {')
  assert.ok(start >= 0, '缺少 save')
  const end = settings.indexOf('\n  const clearFeedback', start)
  const fn = settings.slice(start, end)
  for (const field of ['defaultMode', 'maxRounds', 'maxTokens', 'showAllMeetings', 'feedbackEnabled', 'skillDelivery', 'hiddenPanels', 'legendHidden', 'sidebarEntryEnabled', 'conversationTabEnabled', 'setupEntryEnabled']) {
    assert.ok(fn.includes(`current.${field}`), `${field} 应取 current（ref 最新值）而不是闭包 prefs`)
    assert.ok(!fn.includes(`prefs.${field}`), `${field} 不应读取闭包里的旧 prefs`)
  }
  assert.ok(!fn.includes('defaultMode: prefs.defaultMode'), '底部保存不应用闭包里的旧 prefs')
})
