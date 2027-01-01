/**
 * 左侧「会议设置」面板底部复用圆桌基础设置（用户 2027-01-01 追加要求）。
 *
 * 约束：
 *   1. 「圆桌会议」设置页与左侧「会议设置」面板共用同一个 RoundTableSettings
 *      组件，不复制第二份设置实现；面板里的设置分组必须位于设置卡之后。
 *   2. 设置页必须提供「在左侧显示「会议设置」」开关；它沿用既有
 *      `setupEntryEnabled` 偏好，不改数据格式，关掉后侧边栏入口与主面板一起消失。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pluginDir = resolve(here, '..')
const clientDir = join(pluginDir, 'src', 'client')
const readClient = (name) => readFileSync(join(clientDir, name), 'utf8')

test('会议设置面板底部复用 RoundTableSettings，且位于设置卡之后', () => {
  const panel = readClient('SetupPanel.tsx')
  assert.ok(
    panel.includes("import { RoundTableSettings } from './RoundTableSettings.tsx'"),
    'SetupPanel 应直接复用 RoundTableSettings',
  )
  const card = panel.indexOf('<SetupCard')
  const settings = panel.indexOf('<RoundTableSettings')
  assert.ok(card >= 0, 'SetupPanel 应继续渲染 SetupCard')
  assert.ok(settings > card, '圆桌基础设置应渲染在待确认/最近确认设置卡之后')
  assert.ok(panel.includes('settingsSection'), '应使用独立分组样式包裹基础设置')
  assert.ok(panel.includes('<RoundTableSettings rpc={rpc} t={t} wide />'), '面板内的基础设置应铺满宽度')

  const settingsSource = readClient('RoundTableSettings.tsx')
  assert.ok(settingsSource.includes('wide?: boolean'), 'RoundTableSettings 应提供宽版开关')
  assert.ok(settingsSource.includes('styles.rootWide'), '宽版应使用独立样式类')

  const index = readClient('index.ts')
  assert.ok(
    index.includes('withSlotBoundary(RoundTableSettings)'),
    '设置页仍应注册同一个 RoundTableSettings 组件',
  )
})

test('包括默认参数、入口、面板、工具库、提示词、路由、角色预设、阵容与反馈在内的全部分组共享单一实现', () => {
  const settings = readClient('RoundTableSettings.tsx')
  for (const marker of [
    'settingsDefaultMode',
    'settingsMaxRounds',
    'settingsMaxTokens',
    'settingsShowAll',
    'settingsEntryTitle',
    'settingsSetupEntry',
    'settingsPanelsTitle',
    '<ToolLibrarySettings',
    '<PromptSettings',
    '<RoutingPreferencesSettings',
    'settingsLegend',
    'settingsSkillTitle',
    'settingsPresetsTitle',
    'settingsSquadTitle',
    'feedbackEnabled',
    'settingsSave',
  ]) {
    assert.ok(settings.includes(marker), `RoundTableSettings 缺少设置分组标记：${marker}`)
  }
})

test('设置页提供「在左侧显示会议设置」开关，沿用 setupEntryEnabled 偏好', () => {
  const settings = readClient('RoundTableSettings.tsx')
  assert.ok(settings.includes("t('settingsSetupEntry')"), '设置页应渲染入口开关标题')
  assert.ok(settings.includes('prefs.setupEntryEnabled !== false'), '开关应读取 setupEntryEnabled')
  assert.ok(
    settings.includes('patch({ setupEntryEnabled: event.target.checked })'),
    '开关应写回 setupEntryEnabled',
  )

  const prefs = readFileSync(join(pluginDir, 'src', 'preferences.ts'), 'utf8')
  assert.ok(prefs.includes('setupEntryEnabled: true'), 'setupEntryEnabled 默认应为 true')

  const index = readClient('index.ts')
  assert.ok(index.includes('prefs?.setupEntryEnabled !== false'), '入口注册应按 setupEntryEnabled 门控')
  assert.ok(index.includes('mountSetupEntry()') && index.includes('unmountSetupEntry()'), '应支持保存后即时挂载/卸载')

  const locales = readClient('locales.ts')
  assert.ok(locales.includes("settingsSetupEntry: '在左侧显示「会议设置」'"), '中文标签应说明左侧显示语义')
  assert.ok(
    locales.includes("settingsSetupEntry: 'Show \"Meeting setup\" in the sidebar'"),
    '英文标签应说明左侧显示语义',
  )
  assert.ok(locales.includes("setupPanelSettingsTitle: '圆桌会议设置'"), '面板应带基础设置分组标题')
  assert.ok(locales.includes("setupPanelSettingsTitle: 'Roundtable settings'"), '面板应带英文分组标题')
})
