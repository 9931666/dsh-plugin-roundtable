/**
 * 知识库整理提醒（rc.21 M6，v2 §2.9）。
 *
 * 非阻断：知识库根目录没有 AI-INDEX.md / INDEX.md / index.json 时提醒，
 * 可复制整理模板、预览并确认写入 AI-INDEX.md 草稿（不调用 LLM，零 token）。
 * 写入前先调用 RPC 取预览（confirm=false），用户确认后再写；若检测到已有
 * 索引，点按钮先进入「重新生成」二次确认。只在用户点击后写盘。
 *
 * 同一组件用于三栏设置卡中栏与知识库面板；`kbHasIndex` 为 true 时只显示
 * 整理入口（重新生成 / 复制模板），不再显示「还没有索引」的提醒。
 *
 * @module @y9931666/dsh-plugin-roundtable/client/KbIndexReminder
 */

import { useEffect, useState } from 'react'
import type * as React from 'react'
import type { RpcCaller, WireKbIndexDraft } from './wire.ts'
import { KB_INDEX_TEMPLATE } from '../kb-index-template.ts'
import styles from './KbIndexReminder.module.css'

export interface KbIndexReminderProps {
  rpc: RpcCaller
  t: (key: string) => string
  kbPath: string
  kbHasIndex: boolean
  /** 单场高级开关 advanced.kbReminder（默认开）；false 时整个提醒不渲染。 */
  enabled?: boolean
  /** 已存在的会议：按 meetingId 取 kbPath；设置卡里传 kbPath + workspace。 */
  meetingId?: string
  workspace?: string
  /** 写入成功后通知父级刷新（知识库面板据此重新拉目录）。 */
  onGenerated?: () => void
}

interface PreviewState {
  content: string
  fileCount: number
  truncated: boolean
  existing: string[]
}

async function copyPlainText(text: string): Promise<boolean> {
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

export function KbIndexReminder(props: KbIndexReminderProps): React.JSX.Element | null {
  const { rpc, t, kbPath, kbHasIndex, enabled = true, meetingId, workspace, onGenerated } = props
  const [indexPresent, setIndexPresent] = useState(kbHasIndex)
  const [arming, setArming] = useState(false)
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null)
  const [error, setError] = useState('')

  // 切换知识库路径时重置交互态；轮询刷新同一路径不打断预览。
  useEffect(() => {
    setIndexPresent(kbHasIndex)
    setArming(false)
    setPreview(null)
    setDone(false)
    setCopied(null)
    setError('')
  }, [kbPath])
  // 目录刷新后检测到索引即视为已整理（但不会把刚生成的状态改回 false）。
  useEffect(() => {
    if (kbHasIndex) setIndexPresent(true)
  }, [kbHasIndex])

  if (!enabled || kbPath.trim() === '') return null

  const basePayload = meetingId !== undefined && meetingId !== ''
    ? { meetingId, ...(workspace === undefined ? {} : { workspace }) }
    : { kbPath, ...(workspace === undefined ? {} : { workspace }) }

  const fetchPreview = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const result = await rpc<WireKbIndexDraft>('roundtable/kb.indexDraft', { ...basePayload, confirm: false })
      if (!result.ok) {
        setError(result.error?.message ?? t('kbIndexWriteFailed'))
        return
      }
      setPreview({
        content: result.value.content,
        fileCount: result.value.file_count,
        truncated: result.value.truncated,
        existing: Array.isArray(result.value.existing_indexes) ? result.value.existing_indexes : [],
      })
    } catch {
      setError(t('kbIndexWriteFailed'))
    } finally {
      setBusy(false)
    }
  }

  const handleGenerate = (): void => {
    setError('')
    setCopied(null)
    if (indexPresent && !arming) {
      setArming(true)
      return
    }
    setArming(false)
    void fetchPreview()
  }

  const writeDraft = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const result = await rpc<WireKbIndexDraft>('roundtable/kb.indexDraft', { ...basePayload, confirm: true })
      if (!result.ok) {
        setError(result.error?.message ?? t('kbIndexWriteFailed'))
        return
      }
      if (result.value.written !== true) {
        setError(t('kbIndexWriteFailed'))
        return
      }
      setPreview(null)
      setIndexPresent(true)
      setDone(true)
      onGenerated?.()
    } catch {
      setError(t('kbIndexWriteFailed'))
    } finally {
      setBusy(false)
    }
  }

  const copyTemplate = async (): Promise<void> => {
    const ok = await copyPlainText(KB_INDEX_TEMPLATE)
    setCopied(ok ? 'ok' : 'fail')
  }

  const fileName = 'AI-INDEX.md'

  return (
    <div className={styles.root} role="note">
      {indexPresent ? null : (
        <>
          <div className={styles.title}>{t('setupKbReminderTitle')}</div>
          <div>{t('setupKbReminderBody')}</div>
          <div className={styles.muted}>{t('setupKbReminderLater')}</div>
        </>
      )}

      {done ? <div className={styles.done}>{t('kbIndexWriteDone').replace('{file}', fileName)}</div> : null}

      {preview !== null ? (
        <div className={styles.confirmBox}>
          <div className={styles.title}>{t('kbIndexPreviewTitle')}</div>
          <div className={styles.muted}>
            {t('kbIndexPreviewHint').replace('{count}', String(preview.fileCount)).replace('{file}', fileName)}
          </div>
          {preview.existing.length > 0 ? (
            <div className={styles.muted}>{t('kbIndexExisting').replace('{files}', preview.existing.join('、'))}</div>
          ) : null}
          {preview.truncated ? (
            <div className={styles.muted}>{t('kbIndexTruncatedNote').replace('{count}', String(preview.fileCount))}</div>
          ) : null}
          <pre className={styles.preview}>{preview.content}</pre>
          <div className={styles.actions}>
            <button type="button" className={styles.primary} disabled={busy} onClick={() => void writeDraft()}>
              {busy ? '…' : t('kbIndexConfirmWrite')}
            </button>
            <button
              type="button"
              className={styles.secondary}
              disabled={busy}
              onClick={() => { setPreview(null); setError('') }}
            >
              {t('kbIndexCancel')}
            </button>
          </div>
        </div>
      ) : arming ? (
        <div className={styles.confirmBox}>
          <div>{t('kbIndexRegenArm').replace('{file}', fileName)}</div>
          <div className={styles.actions}>
            <button type="button" className={styles.primary} disabled={busy} onClick={() => void fetchPreview()}>
              {busy ? '…' : t('kbIndexContinue')}
            </button>
            <button type="button" className={styles.secondary} disabled={busy} onClick={() => setArming(false)}>
              {t('kbIndexCancel')}
            </button>
          </div>
        </div>
      ) : (
        <div className={styles.actions}>
          <button type="button" className={styles.primary} disabled={busy} onClick={handleGenerate}>
            {busy ? '…' : indexPresent ? t('kbIndexRegenerate') : t('kbIndexGenerate')}
          </button>
          <button type="button" className={styles.secondary} disabled={busy} onClick={() => void copyTemplate()}>
            {t('kbIndexCopyTemplate')}
          </button>
          {copied === 'ok' ? <span className={styles.done}>{t('kbIndexCopied')}</span> : null}
          {copied === 'fail' ? <span className={styles.error}>{t('kbIndexCopyFailed')}</span> : null}
        </div>
      )}

      {error !== '' ? <div className={styles.error}>{error}</div> : null}
    </div>
  )
}
