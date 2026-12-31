/**
 * 评审记录窗口不再自动弹出（rc.21 M1，v2 §2.1.4）。
 *
 * 这是一个源码/契约测试：RoundTableView 读的是构建产物，但“自动弹逻辑已删除、
 * 手动入口仍在、反馈自动提示未受影响”必须先由源码本身钉住。之前用
 * `reviewAutoShown` ref + status=ready 的 effect 自动 `setReviewOpen(true)`，
 * 现在只能由用户点击评审徽标/按钮/卡片打开。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const pluginDir = resolve(here, '..')
const viewSource = readFileSync(join(pluginDir, 'src', 'client', 'RoundTableView.tsx'), 'utf8')

test('评审自动弹用的 reviewAutoShown ref 已删除', () => {
  assert.ok(!viewSource.includes('reviewAutoShown'), 'reviewAutoShown 已被删除，不能重新加回来自动弹评审窗口')
})

test('评审窗口仍保留用户手动入口（点击徽标/按钮/卡片）', () => {
  const manual = viewSource.match(/onClick=\{\(\) => setReviewOpen\(true\)\}/g) ?? []
  assert.ok(manual.length >= 2, `评审窗口缺少手动入口（找到 ${manual.length} 处 setReviewOpen(true)）`)
  assert.ok(viewSource.includes("meeting.review.status === 'ready'"), '评审徽标/提示应仍显示 ready 状态')
})

test('反馈条的自动提示逻辑保持不动（不能顺手删掉 feedbackAutoShown）', () => {
  assert.ok(viewSource.includes('feedbackAutoShown'), '反馈条的自动提示逻辑应保持不变')
  assert.ok(viewSource.includes("meeting.status !== 'ended'"), '反馈条仍只在会议结束后自动出现')
})

test('M1 三栏设置卡与两个入口源码存在，且使用 shell.overlay', () => {
  for (const file of ['SetupCard.tsx', 'SetupOverlay.tsx', 'SetupPanel.tsx', 'SetupCard.module.css']) {
    assert.ok(existsSync(join(pluginDir, 'src', 'client', file)), `缺少 ${file}`)
  }
  const card = readFileSync(join(pluginDir, 'src', 'client', 'SetupCard.tsx'), 'utf8')
  assert.ok(card.includes('setupLeftTitle'))
  assert.ok(card.includes('setupMiddleTitle'))
  assert.ok(card.includes('setupRightTitle'))
  assert.ok(card.includes('readOnly'))
  const entry = readFileSync(join(pluginDir, 'src', 'client', 'index.ts'), 'utf8')
  assert.ok(entry.includes("'shell.overlay'"), '客户端入口应注册 shell.overlay 全局浮层')
  assert.ok(entry.includes("'roundtable-setup'"), '客户端入口应注册会议设置侧栏/主面板')
})
