/**
 * 品牌图标位置（用户 2027-01-01 明确）：
 *   - 插件管理页 / 已安装列表：保留 GPT 生成的彩色围桌图（icon.png）；
 *   - 左侧导航「圆桌会议」入口：六个实心圆球等距围成一圈（RoundTableSidebarIcon）。
 * 两处不要混用；「会议设置」入口仍用滑杆图标。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pluginDir = resolve(here, '..')

test('插件管理页图标保留彩色原图：icon.png 透明 PNG、≤256 KiB，manifest 指向它', () => {
  const pkg = JSON.parse(readFileSync(join(pluginDir, 'package.json'), 'utf8'))
  assert.equal(pkg.icon, './icon.png', '包图标应指向彩色原图 icon.png')
  assert.equal(pkg.exports['./icon'], './icon.png', '应导出 ./icon 资源')
  assert.ok(pkg.files.includes('icon.png'), 'icon.png 必须在 npm files 清单里')
  assert.ok(!pkg.files.includes('icon.svg'), '六球 SVG 不应再作为包图标')

  const file = join(pluginDir, 'icon.png')
  assert.ok(existsSync(file), '缺少 icon.png')
  const stat = statSync(file)
  assert.ok(stat.size > 0 && stat.size <= 256 * 1024, `icon.png 大小 ${stat.size} 应 ≤256 KiB`)
  const bytes = readFileSync(file)
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'icon.png 应为 PNG')
  assert.equal(bytes.readUInt32BE(16), 512, 'icon.png 宽应为 512')
  assert.equal(bytes.readUInt32BE(20), 512, 'icon.png 高应为 512')
})

test('左侧「圆桌会议」入口图标是六个实心圆球等距围成一圈', () => {
  const icons = readFileSync(join(pluginDir, 'src', 'client', 'icons.tsx'), 'utf8')
  const start = icons.indexOf('export function RoundTableSidebarIcon')
  assert.ok(start >= 0, '缺少 RoundTableSidebarIcon')
  const end = icons.indexOf('\n}', start)
  const source = icons.slice(start, end)
  assert.ok(!source.includes('InlineIcon'), '侧栏入口不应继续渲染旧的 roundtable 线性图标')
  const circles = source.match(/<circle\b/g) ?? []
  assert.equal(circles.length, 6, `应有 6 个圆球，实际 ${circles.length}`)
  assert.ok(source.includes('fill="currentColor"'), '颜色应跟随宿主主题与选中态')
  for (const [cx, cy] of [
    ['8', '3'],
    ['12.33', '5.5'],
    ['12.33', '10.5'],
    ['8', '13'],
    ['3.67', '10.5'],
    ['3.67', '5.5'],
  ]) {
    assert.ok(source.includes(`cx="${cx}" cy="${cy}" r="1.9"`), `缺少圆球 (${cx}, ${cy})`)
  }
})
