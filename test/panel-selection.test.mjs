/**
 * 全局面板 / 会话标签页的会议选择器契约回归。
 *
 * 用户反馈的场景（两张截图）：从侧边栏进入全局面板后，同一个会议有两个
 * 可切换路径 —— 左侧会议列表和拓扑标题行的下拉框。它们各自维护选中态，
 * 于是「从上方下拉选另一场」时，左侧高亮仍是旧会议。
 *
 * 修复约定：
 *   - 全局面板（外部下传 providedMeetings）不再渲染会议选择下拉，选中态只由
 *     面板的左侧列表决定，visible 变化自动结算；
 *   - 会话标签页（不受控）依旧保留顶部下拉，不减少既有能力；
 *   - RoundTableView 的旧「一次性 initialMeetingId」接口已被受控接口替代。
 *
 * 不依赖 DOM 渲染器：直接检查源码契约，避免为了单测引入浏览器依赖。
 * 运行：node --test test/panel-selection.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const view = readFileSync(join(root, 'src/client/RoundTableView.tsx'), 'utf8')
const panel = readFileSync(join(root, 'src/client/RoundTablePanel.tsx'), 'utf8')
const viewCss = readFileSync(join(root, 'src/client/RoundTableView.module.css'), 'utf8')
const panelCss = readFileSync(join(root, 'src/client/RoundTablePanel.module.css'), 'utf8')

/** 取一个 JSX 元素（从起始索引起，按标签深度配对）到对应关闭标签。 */
function elementAt(source, start) {
  const tag = source.slice(start).match(/^<([A-Za-z][\w.]*)/)
  if (!tag) return ''
  const name = tag[1]
  let depth = 0
  const token = new RegExp(`<${name}\\b|</${name}>`, 'g')
  token.lastIndex = start
  for (let m; (m = token.exec(source)) !== null;) {
    if (m[0].startsWith('</')) depth -= 1
    else depth += 1
    if (depth === 0) return source.slice(start, token.lastIndex)
  }
  return source.slice(start)
}

/** 找第一个包含 marker 的 `<select` 元素文本。 */
function selectContaining(source, marker) {
  let index = 0
  while ((index = source.indexOf('<select', index)) !== -1) {
    const el = elementAt(source, index)
    if (el.includes(marker)) return el
    index += 7
  }
  return ''
}

test('选中的会议是唯一的：controlledMeetingId > 本地 selectedId，不会在受控模式再持有一份可写值', () => {
  assert.match(view, /const controlledId = usingExternal \? props\.controlledMeetingId : undefined/)
  assert.match(view, /const meeting = shownMeetings\.find\(\(candidate\) => candidate\.id === \(usingExternal \? controlledId : selectedId\)\) \?\? shownMeetings\[0\]/)
})

test('会议下拉只在非受控（会话标签页）渲染；全局面板内不再出现第二个会议选择器', () => {
  assert.match(view, /\{!usingExternal && shownMeetings\.length > 1 \? \(/, '会议下拉必须被 !usingExternal 守卫')
  const gateIndex = view.indexOf('{!usingExternal && shownMeetings.length > 1 ? (')
  assert.ok(gateIndex > 0)
  const dropdown = view.slice(gateIndex, gateIndex + 900)
  assert.ok(dropdown.includes('<select'), '会话标签页仍保留会议下拉')
  assert.ok(dropdown.includes('meetingSelect'), '下拉样式类保持')
  assert.ok(dropdown.includes("translate('meetingSelect')"), '无障碍标签保持')
})

test('受控模式旧接口 initialMeetingId / initialSelectionApplied 已彻底移除', () => {
  assert.equal(view.includes('initialMeetingId'), false)
  assert.equal(view.includes('initialSelectionApplied'), false)
})

test('全局面板传 controlledMeetingId 与 onMeetingDeleted，不再传 initialMeetingId', () => {
  assert.ok(panel.includes('controlledMeetingId={selected.id}'))
  assert.ok(panel.includes('onMeetingDeleted={handleMeetingDeleted}'))
  assert.equal(panel.includes('initialMeetingId'), false)
})

test('全局面板：筛选掉当前会议后把 selectedId 收回到 visible 中真实存在的那一场', () => {
  assert.match(panel, /const selected = visible\.find\(\(meeting\) => meeting\.id === selectedId\) \?\? visible\[0\]/)
  assert.match(panel, /if \(selected\.id !== selectedId\) setSelectedId\(selected\.id\)/)
})

test('全局面板：删除成功后立即从本地会议数组移除该场，而不仅等下一次轮询；在途旧快照不得把它写回', () => {
  assert.match(panel, /setMeetings\(\(previous\) => previous\.filter\(\(meeting\) => meeting\.id !== meetingId\)\)/)
  assert.match(panel, /deletionEpoch\.current \+= 1/)
  assert.match(panel, /const epochAtStart = deletionEpoch\.current/)
  assert.match(panel, /if \(deletionEpoch\.current !== epochAtStart\) return/)
})

test('受控与会话标签页两条路径的删除行为分开：受控交回上层结算，非受控仍是本地清空', () => {
  assert.match(view, /if \(usingExternal\) props\.onMeetingDeleted\?\.\(meeting\.id\)\s*\n\s*else setSelectedId\(undefined\)/)
  assert.match(view, /onChange=\{\(event\) => setSelectedId\(event\.target\.value\)\}/)
})

test('全局面板的会议卡具备当前项语义与键盘可达性（原生 button + aria-current）', () => {
  assert.match(panel, /aria-current=\{active \? 'true' : undefined\}/)
  assert.match(panel, /className=\{active \? `\$\{styles\.item\} \$\{styles\.itemActive\}` : styles\.item\}/)
})

test('视觉回归：两层面板都不使用硬编码亮色作为底色，改用主题令牌', () => {
  assert.equal(/#fff(?:fff)?\b|\bwhite(?!-space)\b/i.test(panelCss), false, '全局面板不应硬编码白色来适配主题')
  // 拓扑视图里的白字只用于“品牌头像/主持人深色卡片/错误按钮”这类有固定深底的前景；
  // 不允许出现硬编码亮色的大面积背景。
  assert.equal(/background(?:-color)?:\s*(?:#fff(?:fff)?|#ffffff|white)\b/i.test(viewCss), false)
  // 面板根与拓扑画布都显式跟主题底色，深色模式下不会出现亮色大块。
  assert.match(panelCss, /\.root \{[^}]*background: var\(--dsw-alias-bg-base\)/s)
  assert.match(viewCss, /\.canvas \{[^}]*background-color: var\(--rt-surface\)/s)
})

test('视觉回归：焦点态存在且只依赖主题令牌，不写死颜色', () => {
  assert.match(panelCss, /\.item:focus-visible \{[^}]*border-color: var\(--rt-panel-accent\)/s)
  assert.match(panelCss, /\.itemActive,[\s\S]*?box-shadow: inset 3px 0 0 var\(--rt-panel-accent\)/)
  assert.match(viewCss, /--rt-accent: var\(--dsw-alias-brand-primary-new-colorprimary-new-color\)/)
})

test('视觉回归：两处响应式断点都在，窄宽度不会把画布挤到不可用', () => {
  assert.match(panelCss, /@media \(max-width: 1180px\)/)
  assert.match(panelCss, /@media \(max-width: 900px\)/)
  assert.match(viewCss, /@media \(max-width: 1360px\)/)
  assert.match(viewCss, /@media \(max-width: 980px\)/)
  assert.match(viewCss, /@media \(prefers-reduced-motion: reduce\)/)
})

test('图标：新增的 folder / refresh / trash 都有实际路径，InlineIcon 仍随 currentColor', () => {
  const icons = readFileSync(join(root, 'src/client/icons.tsx'), 'utf8')
  for (const name of ['folder', 'refresh', 'trash']) {
    assert.match(icons, new RegExp(`\\b${name}: \\(`))
  }
  assert.ok(icons.includes("aria-hidden=\"true\""))
  assert.ok(icons.includes('currentColor'))
})

test('标题行的会议状态也用本地化文案，不直接向用户暴露 active/ended 枚举值', () => {
  assert.equal(/\{meeting\.status\}<\/span>/.test(view), false, '标题行不应直接打印 meeting.status')
  assert.match(view, /meeting\.status === 'ended' \|\| meeting\.status === 'archived'[\s\S]{0,200}translate\('panelStatusEnded'\)/)
  assert.match(view, /meeting\.status === 'muted'[\s\S]{0,80}translate\('panelStatusMuted'\)/)
  assert.match(panel, /if \(meeting\.status === 'muted'\) return 'panelStatusMuted'/)
})

test('删除失败不得把会议从列表里先摘掉：仅 result.ok 才通知上层 / 清空选中', () => {
  assert.match(view, /'roundtable\/meeting\.delete'[\s\S]{0,600}if \(!result\.ok\)[\s\S]{0,200}return/)
  const deleteBlock = view.slice(view.indexOf("'roundtable/meeting.delete'"), view.indexOf("'roundtable/meeting.delete'") + 1300)
  const failCheck = deleteBlock.indexOf('if (!result.ok)')
  const notify = deleteBlock.indexOf('onMeetingDeleted?.(meeting.id)')
  assert.ok(failCheck > 0 && notify > failCheck, '必须先检查失败，成功后才 onMeetingDeleted')
  assert.match(view, /translate\('meetingDeleteFailed'\)/)
})

test('焦点环：选中卡片聚焦时保留外环；会议下拉聚焦不使用 outline:none 单独降级', () => {
  assert.match(panelCss, /\.itemActive:focus-visible \{[^}]*box-shadow:[^}]*inset 3px 0 0 var\(--rt-panel-accent\)[^}]*0 0 0 3px/s)
  assert.match(viewCss, /\.meetingSelect:focus-visible \{[^}]*outline: 2px solid var\(--rt-accent\)/s)
})
