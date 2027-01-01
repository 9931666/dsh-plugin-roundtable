/**
 * 工具库设置（rc.21 M2，v2 §2.2.3）。
 *
 * 左列：工具卡片列表 + 新建；右列：manifest JSON / 适配器脚本 / README
 * 编辑、风险与状态、验证（带确认）、删除、以及“默认带入会议”。底部是
 * “对接其他工具”提示词（可复制给另一个 AI/插件生成适配器）。
 *
 * 所有写操作都经插件 RPC；工具的实际运行/审批在 `roundtable_tool_call`。
 *
 * @module @y9931666/dsh-plugin-roundtable/client/ToolLibrarySettings
 */

import { useCallback, useEffect, useState } from 'react'
import type * as React from 'react'
import type { RoundTablePrefs, RpcCaller, WireToolDetail } from './wire.ts'
import styles from './ToolLibrarySettings.module.css'

export interface ToolLibrarySettingsInjected {
  rpc: RpcCaller
  t: (key: string) => string
}

export interface ToolLibrarySettingsProps extends ToolLibrarySettingsInjected {}

export interface ToolLibraryDialogProps extends ToolLibrarySettingsInjected {
  onClose: () => void
}

const TEMPLATE_MANIFEST = {
  schemaVersion: 1,
  id: 'my-tool',
  name: '我的工具',
  description: '说明这个工具做什么、数据来源是什么',
  interfaceSummary: '输入一个字符串；返回处理后的结果',
  source: 'custom',
  command: ['node', 'adapter.mjs'],
  parameters: {
    type: 'object',
    properties: {
      input: { type: 'string', description: '输入内容' },
    },
    required: ['input'],
  },
  risk: 'read',
  timeoutMs: 30000,
  env: [],
  status: 'draft',
  lastVerifiedAt: 0,
}

const TEMPLATE_SCRIPT = [
  '// adapter.mjs — 从 stdin 读 { tool, arguments, context }，向 stdout 写 { ok: true, result }。',
  "let raw = ''",
  "process.stdin.setEncoding('utf8')",
  "process.stdin.on('data', (chunk) => { raw += chunk })",
  "process.stdin.on('end', () => {",
  '  try {',
  '    const payload = JSON.parse(raw)',
  '    const input = payload && payload.arguments ? payload.arguments.input : null',
  "    process.stdout.write(JSON.stringify({ ok: true, result: { echo: input ?? null } }))",
  '  } catch (error) {',
  "    process.stdout.write(JSON.stringify({ ok: false, error: String(error) }))",
  '  }',
  '})',
].join('\n')

/** 给另一个 AI/插件生成适配器的提示词（也可从 docs/TOOL-ADAPTER-SPEC.md 阅读完整协议）。 */
export const ADAPTER_PROMPT = [
  '请把下面的目标接口转换成圆桌会议插件（DSH RoundTable）的工具适配器。请直接输出两段：',
  '1. manifest.json（schemaVersion=1；字段：id/name/description/interfaceSummary/source/command/parameters/risk/timeoutMs/env/workspaces）',
  '2. 适配器脚本（例如 adapter.mjs）',
  '',
  '协议：插件用子进程启动 command（shell:false），工作目录=工具文件夹；',
  'stdin 传 {"tool":"工具id","arguments":{...},"context":{"meetingId":"...","agent":"captain 或专家 key","workspace":"...","round":0}}；',
  'stdout 输出整段或最后一行 JSON：{"ok":true,"result":...}；失败用 {"ok":false,"error":"..."} 或非零退出；错误写 stderr（会被截断）。',
  'risk 只能是 read/network/write/destructive；写入/破坏性每次调用都会让用户确认。',
  '不要把密钥写进 manifest 或输出；需要密钥时在 manifest.env 声明环境变量名，值由用户在本机环境变量里提供。',
  '',
  '目标接口（在这里粘贴说明 / API / 命令）：',
  '<目标接口说明>',
].join('\n')

function statusLabel(t: (key: string) => string, status: string): string {
  return t(status === 'verified' ? 'toolsStatusVerified' : status === 'invalid' ? 'toolsStatusInvalid' : 'toolsStatusDraft')
}

function riskLabel(t: (key: string) => string, risk: string): string {
  return t(
    risk === 'network'
      ? 'toolsRiskNetwork'
      : risk === 'write'
        ? 'toolsRiskWrite'
        : risk === 'destructive'
          ? 'toolsRiskDestructive'
          : 'toolsRiskRead',
  )
}

function formatTs(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '—'
  try {
    return new Date(ts).toLocaleString()
  } catch {
    return String(ts)
  }
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch { /* fall through */ }
  try {
    if (typeof document === 'undefined') return false
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

export function ToolLibrarySettings(props: ToolLibrarySettingsProps): React.JSX.Element {
  const { rpc, t } = props
  const [tools, setTools] = useState<WireToolDetail[]>([])
  const [toolDefaults, setToolDefaults] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [manifestText, setManifestText] = useState('')
  const [scriptText, setScriptText] = useState('')
  const [scriptName, setScriptName] = useState('adapter.mjs')
  const [readmeText, setReadmeText] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleteArmed, setDeleteArmed] = useState(false)
  const [verifyArmed, setVerifyArmed] = useState(false)
  const [verifyArgs, setVerifyArgs] = useState('{}')
  const [verifyResult, setVerifyResult] = useState('')
  const [copied, setCopied] = useState(false)

  const loadTools = useCallback(async (): Promise<WireToolDetail[]> => {
    setLoading(true)
    try {
      const result = await rpc<{ tools?: WireToolDetail[] }>('roundtable/tools.list', {})
      if (!result.ok) {
        setError(result.error?.message ?? t('toolsLoadFailed'))
        return []
      }
      const next = Array.isArray(result.value?.tools) ? result.value.tools : []
      setTools(next)
      setError('')
      return next
    } catch (loadError: unknown) {
      setError(loadError instanceof Error ? loadError.message : String(loadError))
      return []
    } finally {
      setLoading(false)
    }
  }, [rpc, t])

  const loadDefaults = useCallback(async (): Promise<void> => {
    const result = await rpc<RoundTablePrefs>('roundtable/prefs.get', {})
    if (result.ok) setToolDefaults(Array.isArray(result.value?.toolDefaults) ? result.value.toolDefaults : [])
  }, [rpc])

  useEffect(() => {
    void loadTools()
    void loadDefaults()
  }, [loadTools, loadDefaults])

  const selectTool = (detail: WireToolDetail): void => {
    setSelectedId(detail.manifest.id)
    setCreating(false)
    setManifestText(detail.error !== undefined && detail.rawManifest !== undefined
      ? detail.rawManifest
      : JSON.stringify(detail.manifest, null, 2))
    setScriptText(detail.script)
    setScriptName(detail.scriptName)
    setReadmeText(detail.readme)
    setNotice('')
    setError('')
    setDeleteArmed(false)
    setVerifyArmed(false)
    setVerifyResult('')
  }

  const newTool = (): void => {
    setSelectedId(null)
    setCreating(true)
    setManifestText(JSON.stringify(TEMPLATE_MANIFEST, null, 2))
    setScriptText(TEMPLATE_SCRIPT)
    setScriptName('adapter.mjs')
    setReadmeText('')
    setNotice('')
    setError('')
    setDeleteArmed(false)
    setVerifyArmed(false)
    setVerifyResult('')
  }

  const selected = tools.find((detail) => detail.manifest.id === selectedId)
  const defaultSet = new Set(toolDefaults)

  const save = async (): Promise<void> => {
    if (busy) return
    let manifest: unknown
    try {
      manifest = JSON.parse(manifestText) as unknown
    } catch (parseError: unknown) {
      setError(`${t('toolsManifestInvalid')}：${parseError instanceof Error ? parseError.message : String(parseError)}`)
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await rpc<{ tool_id?: string; status?: string }>('roundtable/tools.save', {
        manifest,
        script: scriptText,
        ...(scriptName.trim() === '' ? {} : { scriptName: scriptName.trim() }),
        readme: readmeText,
      })
      if (!result.ok) {
        setError(`${t('toolsSaveFailed')}：${result.error?.message ?? ''}`)
        return
      }
      const savedId = result.value?.tool_id ?? (manifest as { id?: string }).id ?? ''
      const list = await loadTools()
      const detail = list.find((item) => item.manifest.id === savedId)
      if (detail !== undefined) selectTool(detail)
      else {
        setCreating(false)
        setSelectedId(savedId)
      }
      setNotice(t('toolsSaved'))
    } catch (saveError: unknown) {
      setError(`${t('toolsSaveFailed')}：${saveError instanceof Error ? saveError.message : String(saveError)}`)
    } finally {
      setBusy(false)
    }
  }

  const remove = async (): Promise<void> => {
    if (busy || selected === undefined) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await rpc<{ deleted?: boolean }>('roundtable/tools.delete', { id: selected.manifest.id })
      if (!result.ok) {
        setError(`${t('toolsDeleteFailed')}：${result.error?.message ?? ''}`)
        return
      }
      const nextDefaults = toolDefaults.filter((id) => id !== selected.manifest.id)
      if (nextDefaults.length !== toolDefaults.length) {
        void rpc('roundtable/prefs.set', { toolDefaults: nextDefaults }).then((prefsResult) => {
          if (prefsResult.ok) setToolDefaults(nextDefaults)
        })
      }
      setSelectedId(null)
      setDeleteArmed(false)
      setNotice(t('toolsDeleted'))
      await loadTools()
    } catch (deleteError: unknown) {
      setError(`${t('toolsDeleteFailed')}：${deleteError instanceof Error ? deleteError.message : String(deleteError)}`)
    } finally {
      setBusy(false)
    }
  }

  const toggleDefault = async (id: string, checked: boolean): Promise<void> => {
    const next = checked
      ? [...toolDefaults.filter((item) => item !== id), id]
      : toolDefaults.filter((item) => item !== id)
    const result = await rpc('roundtable/prefs.set', { toolDefaults: next })
    if (result.ok) {
      setToolDefaults(next)
      setNotice(t('toolsDefaultSaved'))
    } else {
      setError(`${t('toolsDefaultFailed')}：${result.error?.message ?? ''}`)
    }
  }

  const verify = async (): Promise<void> => {
    if (busy || selected === undefined) return
    let args: unknown
    try {
      args = JSON.parse(verifyArgs.trim() === '' ? '{}' : verifyArgs) as unknown
    } catch (parseError: unknown) {
      setError(`${t('toolsVerifyArgsInvalid')}：${parseError instanceof Error ? parseError.message : String(parseError)}`)
      return
    }
    if (args === null || typeof args !== 'object' || Array.isArray(args)) {
      setError(t('toolsVerifyArgsInvalid'))
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    setVerifyArmed(false)
    try {
      const result = await rpc<{ verified?: boolean; result?: unknown; error?: string; durationMs?: number }>(
        'roundtable/tools.verify',
        { id: selected.manifest.id, arguments: args, confirm: true },
      )
      if (!result.ok) {
        setError(`${t('toolsVerifyFailed')}：${result.error?.message ?? ''}`)
        return
      }
      if (result.value?.verified === true) {
        setNotice(t('toolsVerifyDone').replace('{ms}', String(result.value.durationMs ?? 0)))
        try {
          setVerifyResult(JSON.stringify(result.value.result ?? null, null, 2))
        } catch {
          setVerifyResult(String(result.value.result))
        }
      } else {
        setVerifyResult('')
        setError(`${t('toolsVerifyFailed')}：${result.value?.error ?? ''}`)
      }
      await loadTools()
    } catch (verifyError: unknown) {
      setError(`${t('toolsVerifyFailed')}：${verifyError instanceof Error ? verifyError.message : String(verifyError)}`)
    } finally {
      setBusy(false)
    }
  }

  const copyPrompt = async (): Promise<void> => {
    const ok = await copyText(ADAPTER_PROMPT)
    setCopied(ok)
    if (ok) window.setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div className={styles.root}>
      <div className={styles.header}>
        <div>
          <div className={styles.title}>{t('toolsTitle')}</div>
          <div className={styles.hint}>{t('toolsHint')}</div>
        </div>
        <div className={styles.headerActions}>
          <button type="button" className={styles.secondary} disabled={loading || busy} onClick={() => { void loadTools() }}>
            {t('toolsRefresh')}
          </button>
          <button type="button" className={styles.primary} disabled={busy} onClick={newTool}>
            {t('toolsNew')}
          </button>
        </div>
      </div>

      {error !== '' ? <div className={styles.error} role="alert">{error}</div> : null}
      {notice !== '' ? <div className={styles.notice} role="status">{notice}</div> : null}

      <div className={styles.grid}>
        <div className={styles.listPane}>
          {loading && tools.length === 0 ? (
            <div className={styles.empty}>{t('toolsLoading')}</div>
          ) : tools.length === 0 ? (
            <div className={styles.empty}>{t('toolsEmpty')}</div>
          ) : (
            <div className={styles.list}>
              {tools.map((detail) => {
                const manifest = detail.manifest
                const active = !creating && selectedId === manifest.id
                return (
                  <button
                    key={manifest.id}
                    type="button"
                    className={active ? `${styles.card} ${styles.cardActive}` : styles.card}
                    onClick={() => selectTool(detail)}
                  >
                    <span className={styles.cardTop}>
                      <span className={styles.cardName}>{manifest.name}</span>
                      <span className={styles.status} data-status={manifest.status}>{statusLabel(t, manifest.status)}</span>
                    </span>
                    <span className={styles.cardId}>{manifest.id}</span>
                    <span className={styles.cardDesc}>{manifest.description || detail.error || '—'}</span>
                    <span className={styles.cardMeta}>
                      {t('toolsRisk')}：{riskLabel(t, manifest.risk)}
                      {' · '}
                      {t('toolsLastVerified')}：{formatTs(manifest.lastVerifiedAt)}
                    </span>
                    {defaultSet.has(manifest.id) ? <span className={styles.defaultMark}>{t('toolsDefault')}</span> : null}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        <div className={styles.detailPane}>
          {creating || selected !== undefined ? (
            <>
              <div className={styles.detailHead}>
                <div>
                  <div className={styles.detailTitle}>{creating ? t('toolsNew') : selected?.manifest.name}</div>
                  {selected !== undefined ? (
                    <div className={styles.detailMeta}>
                      <span className={styles.status} data-status={selected.manifest.status}>{statusLabel(t, selected.manifest.status)}</span>
                      <span>{t('toolsRisk')}：{riskLabel(t, selected.manifest.risk)}</span>
                      <span>{t('toolsLastVerified')}：{formatTs(selected.manifest.lastVerifiedAt)}</span>
                    </div>
                  ) : null}
                </div>
                {selected !== undefined && !creating ? (
                  <label className={styles.defaultToggle}>
                    <input
                      type="checkbox"
                      checked={defaultSet.has(selected.manifest.id)}
                      onChange={(event) => { void toggleDefault(selected.manifest.id, event.target.checked) }}
                    />
                    <span>{t('toolsDefault')}</span>
                  </label>
                ) : null}
              </div>

              {selected !== undefined && selected.error !== undefined ? (
                <div className={styles.error}>{t('toolsErrorDetail')}：{selected.error}</div>
              ) : null}

              {selected !== undefined && !creating ? (
                <div className={styles.summary}>
                  <div><strong>{t('toolsDescription')}：</strong>{selected.manifest.description}</div>
                  {selected.manifest.interfaceSummary === undefined ? null : (
                    <div><strong>{t('toolsInterface')}：</strong>{selected.manifest.interfaceSummary}</div>
                  )}
                  <div><strong>{t('toolsCommand')}：</strong><code>{selected.manifest.command.join(' ')}</code></div>
                  <div><strong>{t('toolsPath')}：</strong><code>{selected.dir}</code></div>
                  <details className={styles.parameters}>
                    <summary>{t('toolsParameters')}</summary>
                    <pre>{JSON.stringify(selected.manifest.parameters, null, 2)}</pre>
                  </details>
                </div>
              ) : null}

              <label className={styles.field}>
                <span className={styles.label}>{t('toolsManifest')}</span>
                <textarea
                  className={styles.codeArea}
                  spellCheck={false}
                  value={manifestText}
                  disabled={busy}
                  onChange={(event) => { setManifestText(event.target.value); setNotice('') }}
                />
              </label>

              <div className={styles.scriptRow}>
                <label className={styles.field}>
                  <span className={styles.label}>{t('toolsScriptName')}</span>
                  <input
                    className={styles.input}
                    type="text"
                    value={scriptName}
                    disabled={busy}
                    onChange={(event) => setScriptName(event.target.value)}
                  />
                </label>
                <div className={styles.scriptHint}>{t('toolsScriptHint')}</div>
              </div>
              <label className={styles.field}>
                <span className={styles.label}>{t('toolsScript')}</span>
                <textarea
                  className={styles.codeArea}
                  spellCheck={false}
                  value={scriptText}
                  disabled={busy}
                  onChange={(event) => { setScriptText(event.target.value); setNotice('') }}
                />
              </label>
              <label className={styles.field}>
                <span className={styles.label}>{t('toolsReadme')}</span>
                <textarea
                  className={styles.textArea}
                  value={readmeText}
                  disabled={busy}
                  onChange={(event) => setReadmeText(event.target.value)}
                />
              </label>
              <div className={styles.field}>
                <span className={styles.label}>{t('toolsDefaultHint')}</span>
                {selected !== undefined && !creating ? (
                  <div className={styles.inlineEntry}>
                    <label className={styles.defaultToggle}>
                      <input
                        type="checkbox"
                        checked={defaultSet.has(selected.manifest.id)}
                        disabled={busy}
                        onChange={(event) => { void toggleDefault(selected.manifest.id, event.target.checked) }}
                      />
                      <span>{t('toolsDefault')}</span>
                    </label>
                  </div>
                ) : (
                  <div className={styles.hint}>{t('toolsDefaultSaveFirst')}</div>
                )}
              </div>

              <div className={styles.actionRow}>
                <button type="button" className={styles.primary} disabled={busy} onClick={() => { void save() }}>
                  {busy ? t('toolsSaving') : t('toolsSave')}
                </button>
                {selected !== undefined && !creating ? (
                  <>
                    <button
                      type="button"
                      className={styles.secondary}
                      disabled={busy}
                      onClick={() => { setVerifyArmed(true); setVerifyResult(''); setError('') }}
                    >
                      {t('toolsVerify')}
                    </button>
                    {deleteArmed ? (
                      <>
                        <button type="button" className={styles.danger} disabled={busy} onClick={() => { void remove() }}>
                          {t('toolsDeleteConfirm')}
                        </button>
                        <button type="button" className={styles.ghost} disabled={busy} onClick={() => setDeleteArmed(false)}>
                          {t('toolsCancel')}
                        </button>
                      </>
                    ) : (
                      <button type="button" className={styles.ghost} disabled={busy} onClick={() => setDeleteArmed(true)}>
                        {t('toolsDelete')}
                      </button>
                    )}
                  </>
                ) : null}
              </div>

              {verifyArmed && selected !== undefined && !creating ? (
                <div className={styles.verifyBox}>
                  <div className={styles.verifyTitle}>{t('toolsVerifyConfirmTitle')}</div>
                  <label className={styles.field}>
                    <span className={styles.label}>{t('toolsVerifyArgs')}</span>
                    <textarea
                      className={styles.textArea}
                      spellCheck={false}
                      value={verifyArgs}
                      disabled={busy}
                      onChange={(event) => setVerifyArgs(event.target.value)}
                    />
                  </label>
                  <div className={styles.actionRow}>
                    <button type="button" className={styles.primary} disabled={busy} onClick={() => { void verify() }}>
                      {t('toolsVerifyConfirm')}
                    </button>
                    <button type="button" className={styles.ghost} disabled={busy} onClick={() => setVerifyArmed(false)}>
                      {t('toolsCancel')}
                    </button>
                  </div>
                </div>
              ) : null}

              {verifyResult !== '' ? (
                <label className={styles.field}>
                  <span className={styles.label}>{t('toolsVerifyResult')}</span>
                  <pre className={styles.resultBox}>{verifyResult}</pre>
                </label>
              ) : null}
            </>
          ) : (
            <div className={styles.empty}>{t('toolsSelectHint')}</div>
          )}
        </div>
      </div>

      <details className={styles.integration}>
        <summary>{t('toolsIntegrationTitle')}</summary>
        <div className={styles.hint}>{t('toolsIntegrationHint')}</div>
        <button type="button" className={styles.secondary} onClick={() => { void copyPrompt() }}>
          {copied ? t('toolsPromptCopied') : t('toolsCopyPrompt')}
        </button>
        <pre className={styles.promptBox}>{ADAPTER_PROMPT}</pre>
      </details>
    </div>
  )
}

/** 圆桌面板里的快捷入口：以模态框复用同一份工具库设置。 */
export function ToolLibraryDialog(props: ToolLibraryDialogProps): React.JSX.Element {
  return (
    <div className={styles.dialogBackdrop} role="presentation">
      <div className={styles.dialog} role="dialog" aria-modal="true" aria-label={props.t('toolsTitle')}>
        <div className={styles.dialogHead}>
          <span className={styles.dialogTitle}>{props.t('toolsTitle')}</span>
          <button type="button" className={styles.dialogClose} aria-label={props.t('toolsClose')} onClick={props.onClose}>×</button>
        </div>
        <div className={styles.dialogBody}>
          <ToolLibrarySettings rpc={props.rpc} t={props.t} />
        </div>
      </div>
    </div>
  )
}
