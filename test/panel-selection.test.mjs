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
  assert.match(view, /\{!usingExternal \? \(\s*<MeetingDeleteButton[\s\S]{0,800}onDeleted=\{\(\) => \{\s*setSelectedId\(undefined\)/)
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
  // 删除逻辑集中在共享组件 MeetingDeleteButton：失败只回调 onError（不调 onDeleted），
  // 只有 result.ok 才回调 onDeleted；调用方负责把 onError 转成可见提示。
  const del = readFileSync(join(root, 'src/client/MeetingDeleteButton.tsx'), 'utf8')
  assert.match(del, /'roundtable\/meeting\.delete'[\s\S]{0,500}if \(!result\.ok\)[\s\S]{0,200}return/)
  const failCheck = del.indexOf('if (!result.ok)')
  const notify = del.indexOf('onDeleted()')
  assert.ok(failCheck > 0 && notify > failCheck, '必须先检查失败，成功后才 onDeleted')
  assert.ok(!del.slice(del.indexOf('if (!result.ok)'), del.indexOf('onDeleted()')).includes('onDeleted'))
  assert.match(del, /translateNothing|t\('meetingDeleteFailed'\)|t\('meetingDelete'\)/)
  assert.match(view, /<MeetingDeleteButton[\s\S]{0,500}onError=\{\(message\) => setToast\(\{ kind: 'err', text: message \}\)\}/)
  assert.match(panel, /<MeetingDeleteButton[\s\S]{0,500}onError=\{setDeleteError\}/)
})

test('焦点环：选中卡片聚焦时保留外环；会议下拉聚焦不使用 outline:none 单独降级', () => {
  assert.match(panelCss, /\.itemActive:focus-visible \{[^}]*box-shadow:[^}]*inset 3px 0 0 var\(--rt-panel-accent\)[^}]*0 0 0 3px/s)
  assert.match(viewCss, /\.meetingSelect:focus-visible \{[^}]*outline: 2px solid var\(--rt-accent\)/s)
})

test('左栏可收：全局面板有会议列表开关与受控展开态', () => {
  assert.match(panel, /const \[leftOpen, setLeftOpen\] = useState\(true\)/)
  assert.match(panel, /aria-expanded="true"/)
  assert.match(panel, /aria-controls="roundtable-meeting-list"/)
  assert.match(panel, /onClick=\{\(\) => setLeftOpen\(true\)\}/)
  assert.match(panel, /data-left-open=\{leftOpen \? 'true' : 'false'\}/)
})

test('右栏保留常驻：不提供收起开关；嵌入全局面板只隐藏重复的会议选择器，状态头保留', () => {
  assert.ok(!view.includes('rightOpen'))
  assert.ok(!view.includes('sidebarToggle'))
  assert.ok(!view.includes('sidebarReopen'))
  assert.ok(!view.includes('roundtable-right-panel'))
  assert.match(view, /<div className=\{styles\.header\}>/)
  assert.match(view, /\{!usingExternal && shownMeetings\.length > 1 \? \(/)
  assert.match(view, /<aside className=\{styles\.sidebar\}>/)
})

test('单顶栏布局：左侧标题块与会议清单同列；左栏收起时整块不渲染，圆桌 logo 作为标题行前导按钮', () => {
  assert.match(panel, /data-left-open=\{leftOpen \? 'true' : 'false'\}/)
  // 展开：标题块和清单都在左栏容器里渲染。
  assert.match(panel, /\{leftOpen \? \(\s*<div className=\{styles\.leftColumn\}>[\s\S]{0,1200}className=\{styles\.leftHeader\}[\s\S]{0,1400}t\('sidebarEntry'\)/)
  // 收起：左栏整块不渲染（不残留窄竖条），圆桌 logo 通过 leading 进入标题行首（与会议标题同一行）。
  assert.match(panel, /leading=\{leftOpen \? undefined : \(\s*<button[\s\S]{0,500}className=\{styles\.reopenMark\}[\s\S]{0,400}<InlineIcon name="roundtable"/)
  assert.match(view, /\{props\.leading\}\s*<span className=\{styles\.meetingName\}>/)
  // 两列（左栏 | 主区），没有独立的 topbar 行；收起态只剩主区一列。
  assert.match(panelCss, /\.root \{[\s\S]{0,500}display: grid;[\s\S]{0,200}grid-template-areas: 'left detail';/)
  assert.match(panelCss, /\.root\[data-left-open="false"\] \{\s*grid-template-columns: minmax\(0, 1fr\);\s*grid-template-areas: 'detail';/)
  assert.ok(!panelCss.includes('grid-area: topbar'))
  assert.match(panelCss, /\.reopenMark \{[\s\S]{0,500}color: var\(--rt-panel-accent\);[\s\S]{0,500}\.reopenMark:focus-visible/)
  // 窄屏的网格规则只改展开态，不覆盖收起态单列布局。
  assert.ok(!/data-left-open="false"[\s\S]{0,120}grid-template-columns/.test(panelCss.slice(panelCss.indexOf('@media (max-width: 1180px)'))))
  // 嵌入模式顶部留白与左侧标题块同为 16px 刻度。
  assert.match(viewCss, /\.root\[data-embedded="true"\] \{\s*padding-top: 16px;/)
})

test('单顶栏：会议标题与 筛选 / 刷新 / 删除会议 同一水平带，不折行、不重复', () => {
  // 全局面板把三个控件作为 trailing 传入 RoundTableView 的标题行。
  assert.match(panel, /trailing=\{\(/)
  assert.match(view, /\{props\.trailing \? <div className=\{styles\.titleTrailing\}>\{props\.trailing\}<\/div> : null\}/)
  assert.match(viewCss, /\.titleTrailing \{[^}]*margin-left: auto;/)
  assert.match(panelCss, /\.controls \{[^}]*flex-wrap: nowrap;/)
  assert.match(panelCss, /\.refresh \{[^}]*flex: none;[^}]*white-space: nowrap;/)
  // 全局面板：顺序是 工作区筛选 → 刷新 → 删除会议，删除按钮在同一组里。
  assert.match(panel, /<select[\s\S]{0,1200}className=\{styles\.refresh\} onClick=\{\(\) => \{ void load\(\) \}\}[\s\S]{0,600}<MeetingDeleteButton[\s\S]{0,500}onError=\{setDeleteError\}/)
  // 嵌入时右栏不重复渲染删除按钮；标签页保留自己的入口。
  assert.match(view, /\{!usingExternal \? \(\s*<MeetingDeleteButton/)
  // 删除按钮与刷新同尺寸，但走危险色样式（hover 变红），不会看起来像普通刷新。
  assert.match(panel, /className=\{`\$\{styles\.refresh\} \$\{styles\.destructive\}`\}/)
  assert.match(panelCss, /\.destructive \{[^}]*color: var\(--dsw-alias-state-error-primary\);/)
})

test('分栏方框图标：与官方侧栏图标形状对应，样式走主题令牌且有焦点环', () => {
  const icons = readFileSync(join(root, 'src/client/icons.tsx'), 'utf8')
  assert.ok(icons.includes("'panelLeft'"))
  const shape = icons.slice(icons.indexOf('panelLeft: ('), icons.indexOf('// skill'))
  assert.match(shape, /width="11\.6" height="9\.6"/, '圆角外框')
  assert.match(shape, /M6\.2 3\.2v9\.6/, '偏左的竖向分隔线')
  assert.match(panelCss, /\.panelToggle \{[\s\S]{0,400}color: var\(--rt-panel-fg-2\)/)
  assert.match(panelCss, /\.panelToggle:focus-visible \{[^}]*outline: 2px solid var\(--rt-panel-accent\)/)
})

test('样式注入回归：插件热重载时必须用新 CSS 替换同名 <style>，不能旧 CSS 配新 JSX', () => {
  const buildConfig = readFileSync(join(root, 'tsdown.config.ts'), 'utf8')
  assert.ok(buildConfig.includes('const existing = document.querySelector('))
  assert.ok(buildConfig.includes('existing ?? document.createElement('))
  assert.ok(buildConfig.includes('tag.textContent = css'))
  assert.ok(buildConfig.includes('if (existing === null) document.head.appendChild(tag);'))
})
