/**
 * 任务分配偏好保存 bug 回归（2027-01-01）：
 * 规则表单里的「保存规则」之前只改本地状态，刷新后规则消失；用户必须再点
 * 页面最底部的「保存设置」才会落库。现在新增/编辑/启停/删除规则都立即走
 * 串行偏好写入队列，并在规则区显示保存结果。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pluginDir = resolve(here, '..')
const readClient = (name) => readFileSync(join(pluginDir, 'src', 'client', name), 'utf8')

test('任务分配偏好：规则改动立即进入偏好写入队列，并显示保存结果', () => {
  const settings = readClient('RoundTableSettings.tsx')
  assert.ok(settings.includes('const persistRouting = (next: WireRoutingPreference[]): void => {'), '缺少 persistRouting')
  const start = settings.indexOf('const persistRouting')
  const end = settings.indexOf('}\n', start)
  const fn = settings.slice(start, end)
  assert.ok(fn.includes('patch({ routingPreferences: next })'), '应同步更新本地状态/ref')
  assert.ok(fn.includes('enqueuePrefsWrite('), '应走串行偏好写入队列')
  assert.ok(fn.includes('routingPreferences: next'), '提交时应带上新的 routingPreferences')
  assert.ok(fn.includes("setRoutingNotice(ok ? 'saved' : 'failed')"), '应显示保存结果')

  assert.ok(
    settings.includes('onChange={persistRouting}'),
    'RoutingPreferencesSettings 的 onChange 应改为 persistRouting，而不是只 patch 本地状态',
  )
  assert.ok(!settings.includes('<RoutingPreferencesSettings\n        t={t}\n        providers={providers}\n        value={prefs.routingPreferences ?? []}\n        onChange={(next) => patch({ routingPreferences: next })}'), '旧的本地-only onChange 不应再存在')
  assert.ok(settings.includes('saveNotice={routingNotice}'), '应把保存结果传给规则区')
})

test('规则区渲染保存成功/失败提示，且说明文案不再要求另点页面底部保存', () => {
  const component = readClient('RoutingPreferencesSettings.tsx')
  assert.ok(component.includes('saveNotice'), '组件应接收 saveNotice')
  assert.ok(component.includes("t('routingSaved')"), '应渲染保存成功提示')
  assert.ok(component.includes("t('routingSaveFailed')"), '应渲染保存失败提示')

  const locales = readClient('locales.ts')
  assert.ok(locales.includes("routingSaveHint: '新增、编辑、启停或删除规则后会立即保存；"), '中文提示应说明立即保存')
  assert.ok(locales.includes("routingSaved: '规则已保存'"), '中文成功提示')
  assert.ok(locales.includes("routingSaveFailed: '规则保存失败'"), '中文失败提示')
  assert.ok(locales.includes('Adding, editing, toggling or deleting a rule saves it immediately.'), '英文提示应说明立即保存')
})
