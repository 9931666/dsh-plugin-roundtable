import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { buildDecisionBrief, renderDecisionBrief } from '../src/decision-brief.ts'

// Run the report code through TypeScript so native Node type stripping does
// not misread the existing compact comparisons as a shift before testing it.
const moduleSource = ts.transpileModule(readFileSync(new URL('../src/decision-brief.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText
const outDir = mkdtempSync(join(tmpdir(), 'roundtable-brief-origin-'))
try {
  for (const file of ['claims.ts', 'evidence-card.ts']) copyFileSync(new URL(`../src/${file}`, import.meta.url), join(outDir, file))
  writeFileSync(join(outDir, 'decision-brief.mjs'), moduleSource)
  const compiled = await import(pathToFileURL(join(outDir, 'decision-brief.mjs')).href)
  runBriefOriginTests(compiled)
} finally {
  rmSync(outDir, { recursive: true, force: true })
}
function runBriefOriginTests(compiled) {

const utterance = { id: 'u1', nodeKey: 'expert', kind: 'speech', content: '[证据]\n命令返回退出码 0\n[核心产出]\n- 支持方案 A\n[下一步建议]\n- 先运行回归', round: 1, ts: 1 }
const input = (content = utterance.content) => ({
  utterances: [{ ...utterance, content }],
  meeting: { id: 'b', name: '导出核对', goal: '验证证据来源', mode: 'orchestrated', decisions: [], budget: { maxRounds: 1, maxTokens: 1, usedRounds: 1, usedTokens: 1 }, nodes: [], edges: [], round: 1, status: 'ended', createdAt: 0, updatedAt: 0 },
  claims: [{ id: 'u1#1', utteranceId: 'u1', by: 'expert', round: 1, kind: 'proposal', status: 'accepted', adjudgedBy: 'captain', reason: '保留', text: '支持方案 A', ts: 1 }],
})

test('brief evidence and action resolve their own line, not the last core bullet', () => {
  const brief = compiled.buildDecisionBrief(input())
  assert.equal(brief.evidenceCards[0].missingEvidence, false)
  assert.equal(brief.evidenceOrigins[0].missing, undefined)
  assert.equal(brief.evidenceOrigins[0].excerpt.text, '命令返回退出码 0')
  assert.equal(brief.actionOrigins[0].excerpt.text, '先运行回归')
  assert.match(compiled.renderDecisionBrief(brief), /证据：命令返回退出码 0/)
  assert.doesNotMatch(compiled.renderDecisionBrief(brief), /发言中没有该证据块的逐字原文/)
})

test('brief accepted claim resolves a real core line without fabricating a conclusion', () => {
  const brief = compiled.buildDecisionBrief(input())
  assert.notEqual(brief.claimSources[0].status, 'truncated')
  assert.equal(brief.claimSources[0].excerpt.text, '支持方案 A')
  assert.match(compiled.renderDecisionBrief(brief), /支持方案 A/)
})

test('brief keeps multiple evidence cards independently addressable', () => {
  const second = { ...utterance, id: 'u2', content: '[证据]\n测试返回 3 个失败\n[核心产出]\n- 覆盖不够', ts: 2 }
  const cards = [
    { utteranceId: 'u1', evidence: '命令返回退出码 0', claim: '支持方案 A', assumptions: [], falsifiers: [], missingEvidence: false },
    { utteranceId: 'u2', evidence: '测试返回 3 个失败', claim: '覆盖不够', assumptions: [], falsifiers: [], missingEvidence: false },
  ]
  const brief = compiled.buildDecisionBrief({ meeting: input().meeting, claims: [], utterances: [utterance, second], evidenceCards: cards })
  assert.equal(brief.evidenceOrigins.length, 2)
  assert.equal(brief.evidenceOrigins[1].utteranceId, 'u2')
  assert.equal(brief.evidenceOrigins[1].missing, undefined)
  assert.equal(brief.evidenceOrigins[1].excerpt.text, '测试返回 3 个失败')
})

test('brief distinguishes same-evidence quotes by speaker/round even with duplicate IDs', () => {
  const same = { ...utterance, content: '[证据]\n存在可重新验证的失败' }
  const otherRound = { ...same, nodeKey: 'other-expert', round: 2 }
  const brief = compiled.buildDecisionBrief({ meeting: input().meeting, claims: [], utterances: [{ ...same, id: 'u1' }, otherRound], evidenceCards: [
    { utteranceId: 'u1', evidence: '存在可重新验证的失败', claim: '方案 A', assumptions: [], falsifiers: [], missingEvidence: false },
    { utteranceId: 'u2', evidence: '存在可重新验证的失败', claim: '方案 B', assumptions: [], falsifiers: [], missingEvidence: false },
  ] })
  assert.equal(brief.evidenceOrigins[0].excerpt.text, '存在可重新验证的失败')
  assert.equal(brief.evidenceOrigins[1].excerpt.text, '存在可重新验证的失败')
})
}
