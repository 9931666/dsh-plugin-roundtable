/**
 * 任务分配路由偏好设置（rc.21 M5，v2 §2.6.1）。
 *
 * 给主持人的预写规则：属性标签 + 解释说明 + 希望专家模型路由（provider/model，
 * 可选 reasoning effort）。模型下拉复用宿主 `roundtable/models.list` 目录；
 * 插件不管理端口、base URL 或密钥。规则可增删、可启停；本组件只编辑本地值，
 * 每次 onChange 由父组件立即写回偏好（与角色/阵容预设一致），刷新后仍在。
 *
 * @module @y9931666/dsh-plugin-roundtable/client/RoutingPreferencesSettings
 */

import { useMemo, useState } from 'react'
import type * as React from 'react'
import type { WireProviderOption, WireRoutingPreference } from './wire.ts'
import {
  ROUTING_PREFERENCE_MAX,
  ROUTING_PROMPT_MAX_CHARS,
  renderRoutingPreferencesDetailed,
} from '../routing-preferences.ts'
import styles from './RoundTableSettings.module.css'

export interface RoutingPreferencesSettingsProps {
  t: (key: string) => string
  providers: readonly WireProviderOption[]
  value?: readonly WireRoutingPreference[]
  onChange: (next: WireRoutingPreference[]) => void
  saveNotice?: 'saved' | 'failed' | null
}

interface RuleDraft {
  tag: string
  description: string
  provider: string
  model: string
  reasoningEffort: string
}

const EMPTY_DRAFT: RuleDraft = { tag: '', description: '', provider: '', model: '', reasoningEffort: '' }

export function RoutingPreferencesSettings(props: RoutingPreferencesSettingsProps): React.JSX.Element {
  const { t, providers, onChange, saveNotice } = props
  const rules: WireRoutingPreference[] = Array.isArray(props.value) ? [...props.value] : []
  const [formOpen, setFormOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState<RuleDraft>(EMPTY_DRAFT)
  const [notice, setNotice] = useState<'invalid' | 'limit' | null>(null)

  // 与主持人提示段共用同一套渲染/预算逻辑，超预算时在这里提前提示。
  const stats = useMemo(
    () => renderRoutingPreferencesDetailed(rules, { maxChars: ROUTING_PROMPT_MAX_CHARS }),
    [rules],
  )

  const newId = (): string =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `route-${Date.now()}-${Math.floor(Math.random() * 1e6)}`

  const openForm = (rule?: WireRoutingPreference): void => {
    setNotice(null)
    if (rule === undefined) {
      setEditingId(null)
      setDraft(EMPTY_DRAFT)
    } else {
      setEditingId(rule.id)
      setDraft({
        tag: rule.tag,
        description: rule.description,
        provider: rule.provider,
        model: rule.model,
        reasoningEffort: rule.reasoningEffort ?? '',
      })
    }
    setFormOpen(true)
  }

  const closeForm = (): void => {
    setFormOpen(false)
    setEditingId(null)
    setDraft(EMPTY_DRAFT)
  }

  const submit = (): void => {
    const tag = draft.tag.trim()
    const description = draft.description.trim()
    const provider = draft.provider.trim()
    const model = draft.model.trim()
    if (tag === '' || description === '' || provider === '' || model === '') {
      setNotice('invalid')
      return
    }
    if (editingId === null && rules.length >= ROUTING_PREFERENCE_MAX) {
      setNotice('limit')
      return
    }
    const effort = draft.reasoningEffort.trim()
    const existing = editingId === null ? undefined : rules.find((rule) => rule.id === editingId)
    const entry: WireRoutingPreference = {
      id: editingId ?? newId(),
      tag,
      description,
      provider,
      model,
      ...(effort === '' ? {} : { reasoningEffort: effort }),
      enabled: existing?.enabled !== false,
    }
    const next = editingId === null
      ? [...rules, entry]
      : rules.map((rule) => (rule.id === editingId ? entry : rule))
    onChange(next)
    closeForm()
  }

  const toggle = (id: string, enabled: boolean): void => {
    onChange(rules.map((rule) => (rule.id === id ? { ...rule, enabled } : rule)))
  }

  const remove = (id: string): void => {
    onChange(rules.filter((rule) => rule.id !== id))
    if (editingId === id) closeForm()
  }

  return (
    <>
      <div className={styles.sectionTitle}>{t('routingTitle')}</div>
      <div className={styles.field}>
        <div className={styles.hint}>{t('routingHint')}</div>
        <div className={styles.hint}>{t('routingSaveHint')}</div>
        {rules.length === 0 ? (
          <div className={styles.note}>{t('routingEmpty')}</div>
        ) : (
          <div className={styles.presetList}>
            {rules.map((rule) => (
              <div key={rule.id} className={styles.presetItem}>
                <div className={styles.presetInfo}>
                  <div className={styles.presetName}>{rule.tag}</div>
                  <div className={styles.presetMeta}>{rule.description}</div>
                  <div className={styles.presetRoute}>
                    {`${rule.provider}/${rule.model}${rule.reasoningEffort !== undefined && rule.reasoningEffort !== '' ? ` @ ${rule.reasoningEffort}` : ''}`}
                  </div>
                </div>
                <div className={styles.presetActions}>
                  <label className={styles.switchRow} title={t('routingEnabled')}>
                    <input
                      type="checkbox"
                      className={styles.switchInput}
                      checked={rule.enabled !== false}
                      onChange={(event) => toggle(rule.id, event.target.checked)}
                    />
                    <span className={styles.switchTrack} aria-hidden="true" />
                    <span className={styles.switchLabel}>{t('routingEnabled')}</span>
                  </label>
                  <button type="button" className={styles.presetBtn} onClick={() => openForm(rule)}>
                    {t('routingEdit')}
                  </button>
                  <button
                    type="button"
                    className={`${styles.presetBtn} ${styles.presetDeleteBtn}`}
                    onClick={() => remove(rule.id)}
                  >
                    {t('routingDelete')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        {stats.truncated ? (
          <div className={styles.warning}>
            {t('routingTruncated')
              .replace('{max}', String(ROUTING_PROMPT_MAX_CHARS))
              .replace('{omitted}', String(stats.total - stats.included))}
          </div>
        ) : null}
        {formOpen ? (
          <div className={styles.presetForm}>
            <div className={styles.presetFormRow}>
              <label className={styles.label}>{t('routingTag')}</label>
              <input
                className={styles.input}
                value={draft.tag}
                placeholder={t('routingTagPlaceholder')}
                onChange={(event) => setDraft((previous) => ({ ...previous, tag: event.target.value }))}
              />
            </div>
            <div className={styles.presetFormRow}>
              <label className={styles.label}>{t('routingDescription')}</label>
              <input
                className={styles.input}
                value={draft.description}
                placeholder={t('routingDescriptionPlaceholder')}
                onChange={(event) => setDraft((previous) => ({ ...previous, description: event.target.value }))}
              />
            </div>
            <div className={styles.presetFormRow}>
              <label className={styles.label}>{t('routingModel')}</label>
              <div className={styles.presetModelRow}>
                <select
                  className={styles.presetSelect}
                  value={draft.provider}
                  onChange={(event) => setDraft((previous) => ({ ...previous, provider: event.target.value, model: '' }))}
                >
                  <option value="">{t('manageModelInherit')}</option>
                  {providers.map((provider) => (
                    <option key={provider.id} value={provider.id}>{provider.name || provider.id}</option>
                  ))}
                </select>
                <select
                  className={styles.presetSelect}
                  value={draft.model}
                  disabled={draft.provider === ''}
                  onChange={(event) => setDraft((previous) => ({ ...previous, model: event.target.value }))}
                >
                  <option value="">{t('manageModelInherit')}</option>
                  {(providers.find((provider) => provider.id === draft.provider)?.models ?? []).map((model) => (
                    <option key={model.id} value={model.id}>{model.name || model.id}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className={styles.presetFormRow}>
              <label className={styles.label}>{t('routingEffort')}</label>
              <input
                className={styles.input}
                value={draft.reasoningEffort}
                placeholder={t('routingEffortPlaceholder')}
                onChange={(event) => setDraft((previous) => ({ ...previous, reasoningEffort: event.target.value }))}
              />
            </div>
            <div className={styles.presetFormActions}>
              <button type="button" className={styles.presetAddBtn} onClick={submit}>
                {t('routingSave')}
              </button>
              <button type="button" className={styles.presetCancelBtn} onClick={closeForm}>
                {t('routingCancel')}
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className={styles.presetAddBtn} onClick={() => openForm()}>
            + {t('routingAdd')}
          </button>
        )}
        {notice === 'invalid' ? <span className={styles.failed}>{t('routingInvalid')}</span> : null}
        {notice === 'limit' ? (
          <span className={styles.failed}>{t('routingLimit').replace('{max}', String(ROUTING_PREFERENCE_MAX))}</span>
        ) : null}
        {saveNotice === 'saved' ? <span className={styles.saved}>{t('routingSaved')}</span> : null}
        {saveNotice === 'failed' ? <span className={styles.failed}>{t('routingSaveFailed')}</span> : null}
      </div>
    </>
  )
}
