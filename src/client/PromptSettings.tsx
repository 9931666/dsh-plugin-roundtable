/**
 * 专家提示词与回答格式设置（rc.21 M4，v2 §2.5.3）。
 *
 * 回答格式单选、提示词片段按类别勾选、合成预览、官方/用户双来源、
 * 新建/编辑/恢复初始/删除，以及红队风格。官方提示词只读；第一次保存修改
 * 时服务端自动生成用户副本，恢复初始只移走用户副本。
 *
 * @module @y9931666/dsh-plugin-roundtable/client/PromptSettings
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import type * as React from 'react'
import type { RpcCaller, WirePromptDefaults, WirePromptFragment } from './wire.ts'
import styles from './PromptSettings.module.css'

export interface PromptSettingsInjected {
  rpc: RpcCaller
  t: (key: string) => string
}

export interface PromptSettingsProps extends PromptSettingsInjected {
  value?: WirePromptDefaults
  onChange: (next: WirePromptDefaults) => void
}

const FALLBACK: WirePromptDefaults = { answerFormat: 'standard', redteamStyle: 'objective' }

const CATEGORY_KEYS: Record<WirePromptFragment['category'], string> = {
  persona: 'promptsCategoryPersona',
  charter: 'promptsCategoryCharter',
  redteam: 'promptsCategoryRedteam',
}

const FORMAT_IDS: WirePromptDefaults['answerFormat'][] = ['standard', 'concise', 'evidence', 'custom']
const FORMAT_KEYS: Record<WirePromptDefaults['answerFormat'], string> = {
  standard: 'promptsFormatStandard',
  concise: 'promptsFormatConcise',
  evidence: 'promptsFormatEvidence',
  custom: 'promptsFormatCustom',
}

interface EditorState {
  id?: string
  name: string
  description: string
  category: WirePromptFragment['category']
  appliesTo: string
  defaultOn: boolean
  order: number
  body: string
  locked: boolean
}

function blankEditor(): EditorState {
  return {
    name: '',
    description: '',
    category: 'persona',
    appliesTo: 'all',
    defaultOn: false,
    order: 100,
    body: '',
    locked: false,
  }
}

export function PromptSettings(props: PromptSettingsProps): React.JSX.Element {
  const { rpc, t, onChange } = props
  const value = props.value ?? FALLBACK
  const [fragments, setFragments] = useState<WirePromptFragment[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [target, setTarget] = useState<'shared' | 'expert'>('shared')
  const [expertKey, setExpertKey] = useState('')
  const [previewMode, setPreviewMode] = useState<'orchestrated' | 'redteam'>('orchestrated')
  const [preview, setPreview] = useState('')
  const [previewError, setPreviewError] = useState('')
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [busy, setBusy] = useState(false)
  const [deleteArmed, setDeleteArmed] = useState(false)
  const activeExpert = target === 'expert' && expertKey.trim() !== '' ? expertKey.trim() : undefined

  const loadFragments = useCallback(async (): Promise<WirePromptFragment[]> => {
    setLoading(true)
    try {
      const result = await rpc<{ fragments?: WirePromptFragment[] }>('roundtable/prompts.list', {})
      if (!result.ok) {
        setError(result.error?.message ?? t('promptsLoadFailed'))
        return []
      }
      const next = Array.isArray(result.value?.fragments) ? result.value.fragments : []
      setFragments(next)
      setError('')
      return next
    } catch (loadError: unknown) {
      setError(loadError instanceof Error ? loadError.message : String(loadError))
      return []
    } finally {
      setLoading(false)
    }
  }, [rpc, t])

  useEffect(() => {
    void loadFragments()
  }, [loadFragments])

  const defaultPersonaIds = useMemo(
    () => fragments
      .filter((fragment) => fragment.defaultOn && (fragment.category === 'persona' || fragment.category === 'redteam'))
      .map((fragment) => fragment.id),
    [fragments],
  )
  const defaultCharterIds = useMemo(
    () => fragments.filter((fragment) => fragment.defaultOn && fragment.category === 'charter').map((fragment) => fragment.id),
    [fragments],
  )
  const sharedIds = value.fragmentIds ?? defaultPersonaIds
  const charterIds = value.charterFragmentIds ?? defaultCharterIds
  const selectedIds = activeExpert !== undefined ? (value.perExpert?.[activeExpert] ?? sharedIds) : sharedIds
  const hasExpertOverride = activeExpert !== undefined
    && Object.prototype.hasOwnProperty.call(value.perExpert ?? {}, activeExpert)

  const update = (patch: Partial<WirePromptDefaults>): void => {
    onChange({ ...value, ...patch })
    setNotice('')
  }

  const toggleFragment = (fragment: WirePromptFragment, checked: boolean): void => {
    if (fragment.locked) return
    if (fragment.category === 'charter') {
      const next = checked
        ? [...charterIds.filter((id) => id !== fragment.id), fragment.id]
        : charterIds.filter((id) => id !== fragment.id)
      update({ charterFragmentIds: next })
      return
    }
    const current = selectedIds
    const next = checked
      ? [...current.filter((id) => id !== fragment.id), fragment.id]
      : current.filter((id) => id !== fragment.id)
    if (activeExpert === undefined) {
      update({ fragmentIds: next })
    } else {
      update({ perExpert: { ...(value.perExpert ?? {}), [activeExpert]: next } })
    }
  }

  const inheritShared = (): void => {
    if (activeExpert === undefined) return
    const next = { ...(value.perExpert ?? {}) }
    delete next[activeExpert]
    update({ perExpert: next })
  }

  const selectionForPreview = useMemo(() => ({
    enabled: true,
    answerFormat: value.answerFormat,
    ...(value.customAnswerFormat === undefined ? {} : { customAnswerFormat: value.customAnswerFormat }),
    ...(value.fragmentIds === undefined ? {} : { fragmentIds: value.fragmentIds }),
    ...(value.charterFragmentIds === undefined ? {} : { charterFragmentIds: value.charterFragmentIds }),
    redteamStyle: value.redteamStyle,
    ...(value.perExpert === undefined ? {} : { perExpert: value.perExpert }),
  }), [value])
  const selectionKey = JSON.stringify(selectionForPreview)

  useEffect(() => {
    let alive = true
    const timer = setTimeout(() => {
      void rpc<{ text?: string }>('roundtable/prompts.preview', {
        selection: JSON.parse(selectionKey) as unknown,
        mode: previewMode,
        ...(activeExpert === undefined ? {} : { expertKey: activeExpert }),
      }).then((result) => {
        if (!alive) return
        if (!result.ok) {
          setPreviewError(result.error?.message ?? t('promptsPreviewFailed'))
          return
        }
        setPreview(typeof result.value?.text === 'string' ? result.value.text : '')
        setPreviewError('')
      }).catch((previewFailure: unknown) => {
        if (!alive) return
        setPreviewError(previewFailure instanceof Error ? previewFailure.message : String(previewFailure))
      })
    }, 180)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [rpc, t, selectionKey, previewMode, activeExpert, fragments.length])

  const selected = fragments.find((fragment) => fragment.id === selectedId)
  const grouped = useMemo(() => ([
    { category: 'persona' as const, items: fragments.filter((fragment) => fragment.category === 'persona') },
    { category: 'charter' as const, items: fragments.filter((fragment) => fragment.category === 'charter') },
    { category: 'redteam' as const, items: fragments.filter((fragment) => fragment.category === 'redteam') },
  ]), [fragments])

  const beginEdit = (fragment: WirePromptFragment): void => {
    setEditor({
      id: fragment.id,
      name: fragment.name,
      description: fragment.description,
      category: fragment.category,
      appliesTo: fragment.appliesTo,
      defaultOn: fragment.defaultOn,
      order: fragment.order,
      body: fragment.text,
      locked: fragment.locked,
    })
    setNotice('')
    setError('')
  }

  const beginNew = (): void => {
    setEditor(blankEditor())
    setSelectedId(null)
    setNotice('')
    setError('')
    setDeleteArmed(false)
  }

  const saveEditor = async (): Promise<void> => {
    if (editor === null || busy) return
    if (editor.name.trim() === '') {
      setError(t('promptsNameRequired'))
      return
    }
    if (editor.body.trim() === '') {
      setError(t('promptsBodyRequired'))
      return
    }
    setBusy(true)
    setError('')
    try {
      const result = await rpc<{ fragment?: WirePromptFragment }>('roundtable/prompts.save', {
        ...(editor.id === undefined ? {} : { id: editor.id }),
        name: editor.name.trim(),
        description: editor.description.trim(),
        category: editor.category,
        appliesTo: editor.appliesTo.trim() === '' ? 'all' : editor.appliesTo.trim(),
        defaultOn: editor.defaultOn,
        order: editor.order,
        body: editor.body,
      })
      if (!result.ok) {
        setError(result.error?.message ?? t('promptsSaveFailed'))
        return
      }
      const savedId = result.value?.fragment?.id ?? editor.id
      await loadFragments()
      if (savedId !== undefined) setSelectedId(savedId)
      setEditor(null)
      setNotice(t('promptsSaved'))
    } catch (saveError: unknown) {
      setError(saveError instanceof Error ? saveError.message : String(saveError))
    } finally {
      setBusy(false)
    }
  }

  const restoreFragment = async (fragment: WirePromptFragment): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await rpc<{ restored?: boolean }>('roundtable/prompts.restore', { id: fragment.id })
      if (!result.ok) {
        setError(result.error?.message ?? t('promptsRestoreFailed'))
        return
      }
      await loadFragments()
      setEditor(null)
      setDeleteArmed(false)
      setNotice(result.value?.restored === true ? t('promptsRestored') : t('promptsLoadFailed'))
    } catch (restoreError: unknown) {
      setError(restoreError instanceof Error ? restoreError.message : String(restoreError))
    } finally {
      setBusy(false)
    }
  }

  const deleteFragment = async (fragment: WirePromptFragment): Promise<void> => {
    if (busy) return
    if (!deleteArmed) {
      setDeleteArmed(true)
      return
    }
    setBusy(true)
    setError('')
    try {
      const result = await rpc<{ deleted?: boolean }>('roundtable/prompts.delete', { id: fragment.id })
      if (!result.ok) {
        setError(result.error?.message ?? t('promptsDeleteFailed'))
        return
      }
      await loadFragments()
      setSelectedId(null)
      setEditor(null)
      setDeleteArmed(false)
      setNotice(result.value?.deleted === true ? t('promptsDeleted') : t('promptsLoadFailed'))
    } catch (deleteError: unknown) {
      setError(deleteError instanceof Error ? deleteError.message : String(deleteError))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.root}>
      <div className={styles.title}>{t('promptsTitle')}</div>
      <div className={styles.hint}>{t('promptsHint')}</div>

      <div className={styles.block}>
        <div className={styles.blockTitle}>{t('promptsAnswerFormat')}</div>
        <div className={styles.formatGrid}>
          {FORMAT_IDS.map((format) => (
            <label key={format} className={value.answerFormat === format ? styles.formatOn : styles.formatOff}>
              <input
                type="radio"
                name="roundtable-answer-format"
                checked={value.answerFormat === format}
                onChange={() => update({ answerFormat: format })}
              />
              <span>{t(FORMAT_KEYS[format])}</span>
            </label>
          ))}
        </div>
        {value.answerFormat === 'custom' ? (
          <div className={styles.field}>
            <label className={styles.label}>{t('promptsCustomFormat')}</label>
            <textarea
              className={styles.textarea}
              rows={3}
              value={value.customAnswerFormat ?? ''}
              placeholder={t('promptsCustomFormatPlaceholder')}
              onChange={(event) => update({ customAnswerFormat: event.target.value })}
            />
          </div>
        ) : null}
      </div>

      <div className={styles.block}>
        <div className={styles.blockTitle}>{t('promptsTarget')}</div>
        <div className={styles.targetRow}>
          <select
            className={styles.select}
            value={target}
            onChange={(event) => {
              setTarget(event.target.value === 'expert' ? 'expert' : 'shared')
              setDeleteArmed(false)
            }}
          >
            <option value="shared">{t('promptsTargetShared')}</option>
            <option value="expert">{t('promptsTargetExpert')}</option>
          </select>
          {target === 'expert' ? (
            <input
              className={styles.input}
              value={expertKey}
              placeholder={t('promptsExpertKeyPlaceholder')}
              onChange={(event) => setExpertKey(event.target.value)}
            />
          ) : null}
          {activeExpert !== undefined ? (
            <span className={styles.badge}>
              {hasExpertOverride ? t('promptsOwnOverride') : t('promptsInheritShared')}
            </span>
          ) : null}
          {activeExpert !== undefined && hasExpertOverride ? (
            <button type="button" className={styles.secondary} onClick={inheritShared}>
              {t('promptsInheritShared')}
            </button>
          ) : null}
        </div>
        <div className={styles.hint}>{t('promptsTargetHint')}</div>
      </div>

      <div className={styles.block}>
        <div className={styles.blockTitleRow}>
          <div>
            <div className={styles.blockTitle}>{t('promptsFragments')}</div>
            <div className={styles.hint}>{t('promptsFragmentsHint')}</div>
          </div>
          <button type="button" className={styles.secondary} onClick={beginNew}>
            {t('promptsNew')}
          </button>
        </div>
        {loading ? (
          <div className={styles.hint}>{t('promptsLoading')}</div>
        ) : error !== '' && fragments.length === 0 ? (
          <div className={styles.error}>{error}</div>
        ) : (
          <div className={styles.listGrid}>
            <div className={styles.list}>
              {grouped.map((group) => group.items.length === 0 ? null : (
                <div key={group.category} className={styles.group}>
                  <div className={styles.groupTitle}>{t(CATEGORY_KEYS[group.category])}</div>
                  {group.items.map((fragment) => {
                    const checked = fragment.category === 'charter'
                      ? charterIds.includes(fragment.id)
                      : selectedIds.includes(fragment.id)
                    return (
                      <div key={fragment.id} className={selectedId === fragment.id ? styles.itemOn : styles.item}>
                        <input
                          type="checkbox"
                          className={styles.circle}
                          checked={checked}
                          disabled={fragment.locked}
                          aria-label={fragment.name}
                          onChange={(event) => toggleFragment(fragment, event.target.checked)}
                        />
                        <button
                          type="button"
                          className={styles.itemName}
                          onClick={() => {
                            setSelectedId(fragment.id)
                            setDeleteArmed(false)
                            setEditor(null)
                          }}
                        >
                          {fragment.name}
                        </button>
                        <span className={fragment.source === 'user' ? styles.userBadge : styles.officialBadge}>
                          {fragment.source === 'user' ? t('promptsUser') : t('promptsOfficial')}
                        </span>
                        {fragment.hasUserCopy ? <span className={styles.badge}>{t('promptsOverride')}</span> : null}
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
            <div className={styles.detail}>
              {selected === undefined ? (
                <div className={styles.hint}>{t('promptsSelectHint')}</div>
              ) : (
                <>
                  <div className={styles.detailTitle}>{selected.name}</div>
                  <div className={styles.detailMeta}>
                    {t(CATEGORY_KEYS[selected.category])} · {selected.source === 'user' ? t('promptsUser') : t('promptsOfficial')}
                  </div>
                  {selected.description !== '' ? <div className={styles.hint}>{selected.description}</div> : null}
                  <pre className={styles.body}>{selected.text}</pre>
                  <div className={styles.actionRow}>
                    <button type="button" className={styles.secondary} onClick={() => beginEdit(selected)}>
                      {t('promptsEdit')}
                    </button>
                    {selected.hasUserCopy ? (
                      <button type="button" className={styles.secondary} onClick={() => { void restoreFragment(selected) }}>
                        {t('promptsRestore')}
                      </button>
                    ) : null}
                    {selected.source === 'user' && selected.hasUserCopy !== true ? (
                      <button
                        type="button"
                        className={styles.danger}
                        onClick={() => { void deleteFragment(selected) }}
                      >
                        {deleteArmed ? t('promptsDeleteConfirm') : t('promptsDelete')}
                      </button>
                    ) : null}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {editor !== null ? (
        <div className={styles.editor}>
          <div className={styles.blockTitle}>
            {editor.id === undefined && editor.name === '' ? t('promptsEditorNew') : t('promptsEditorEdit')}
          </div>
          <div className={styles.hint}>{t('promptsOfficialReadonlyHint')}</div>
          <div className={styles.formGrid}>
            <div className={styles.field}>
              <label className={styles.label}>{t('promptsName')}</label>
              <input
                className={styles.input}
                value={editor.name}
                onChange={(event) => setEditor({ ...editor, name: event.target.value })}
              />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>{t('promptsCategory')}</label>
              <select
                className={styles.select}
                value={editor.category}
                onChange={(event) => setEditor({
                  ...editor,
                  category: event.target.value === 'charter' ? 'charter' : event.target.value === 'redteam' ? 'redteam' : 'persona',
                })}
              >
                <option value="persona">{t('promptsCategoryPersona')}</option>
                <option value="charter">{t('promptsCategoryCharter')}</option>
                <option value="redteam">{t('promptsCategoryRedteam')}</option>
              </select>
            </div>
            <div className={styles.field}>
              <label className={styles.label}>{t('promptsDescription')}</label>
              <input
                className={styles.input}
                value={editor.description}
                onChange={(event) => setEditor({ ...editor, description: event.target.value })}
              />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>{t('promptsAppliesTo')}</label>
              <input
                className={styles.input}
                value={editor.appliesTo}
                placeholder={t('promptsAppliesToPlaceholder')}
                onChange={(event) => setEditor({ ...editor, appliesTo: event.target.value })}
              />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>{t('promptsOrder')}</label>
              <input
                className={styles.input}
                type="number"
                value={editor.order}
                onChange={(event) => setEditor({ ...editor, order: Math.floor(Number(event.target.value) || 0) })}
              />
            </div>
            <label className={styles.checkRow}>
              <input
                type="checkbox"
                checked={editor.defaultOn}
                onChange={(event) => setEditor({ ...editor, defaultOn: event.target.checked })}
              />
              <span>{t('promptsDefaultOn')}</span>
            </label>
          </div>
          <div className={styles.field}>
            <label className={styles.label}>{t('promptsBody')}</label>
            <textarea
              className={styles.textarea}
              rows={5}
              value={editor.body}
              onChange={(event) => setEditor({ ...editor, body: event.target.value })}
            />
          </div>
          <div className={styles.actionRow}>
            <button type="button" className={styles.primary} disabled={busy} onClick={() => { void saveEditor() }}>
              {busy ? t('promptsSaving') : t('promptsSave')}
            </button>
            <button type="button" className={styles.secondary} disabled={busy} onClick={() => setEditor(null)}>
              {t('promptsCancel')}
            </button>
          </div>
        </div>
      ) : null}

      <div className={styles.block}>
        <div className={styles.blockTitle}>{t('promptsRedteamStyle')}</div>
        <div className={styles.hint}>{t('promptsRedteamStyleHint')}</div>
        <div className={styles.formatGrid}>
          <label className={value.redteamStyle === 'objective' ? styles.formatOn : styles.formatOff}>
            <input
              type="radio"
              name="roundtable-redteam-style"
              checked={value.redteamStyle === 'objective'}
              onChange={() => update({ redteamStyle: 'objective' })}
            />
            <span>{t('promptsRedteamObjective')}</span>
          </label>
          <label className={value.redteamStyle === 'emotional' ? styles.formatOn : styles.formatOff}>
            <input
              type="radio"
              name="roundtable-redteam-style"
              checked={value.redteamStyle === 'emotional'}
              onChange={() => update({ redteamStyle: 'emotional' })}
            />
            <span>{t('promptsRedteamEmotional')}</span>
          </label>
        </div>
        {value.redteamStyle === 'emotional' ? (
          <div className={styles.warning}>{t('promptsRedteamEmotionalReminder')}</div>
        ) : null}
      </div>

      <div className={styles.block}>
        <div className={styles.blockTitleRow}>
          <div>
            <div className={styles.blockTitle}>{t('promptsPreview')}</div>
            <div className={styles.hint}>{t('promptsPreviewHint')}</div>
          </div>
          <select
            className={styles.select}
            value={previewMode}
            onChange={(event) => setPreviewMode(event.target.value === 'redteam' ? 'redteam' : 'orchestrated')}
          >
            <option value="orchestrated">{t('promptsPreviewModeNormal')}</option>
            <option value="redteam">{t('promptsPreviewModeRedteam')}</option>
          </select>
        </div>
        {previewError !== '' ? <div className={styles.error}>{previewError}</div> : null}
        <pre className={styles.preview}>{preview}</pre>
      </div>

      <div className={styles.hint}>{t('promptsSelectionsSaveHint')}</div>
      {notice !== '' ? <div className={styles.notice}>{notice}</div> : null}
      {error !== '' ? <div className={styles.error}>{error}</div> : null}
    </div>
  )
}
