/**
 * 三栏会议设置卡（rc.21 M1，v2 §2.1.2）。
 *
 * 左栏可编辑基础参数与高级开关；中栏（阵容/资料）与右栏（目标/变更）只读。
 * 同一个组件被全局浮层（SetupOverlay）和侧边栏面板（SetupPanel）复用；已确认
 * 的最近设置以 `readOnly` 方式展示。
 *
 * @module @y9931666/dsh-plugin-roundtable/client/SetupCard
 */

import { useEffect, useMemo, useState } from 'react'
import type * as React from 'react'
import type {
  RpcCaller,
  WireAdvancedSettings,
  WireConfirmedPlan,
  WireDraftExpert,
  WireMeetingDraft,
  WirePendingPlan,
  WirePromptFragment,
  WireToolDetail,
} from './wire.ts'
import { answerPlan, savePlanDefaults, updatePlanDraft, useSetupStore } from './setup-store.ts'
import { KbIndexReminder } from './KbIndexReminder.tsx'
import styles from './SetupCard.module.css'

export interface SetupCardInjected {
  rpc: RpcCaller
  t: (key: string) => string
}

export interface SetupCardProps extends SetupCardInjected {
  plan: WirePendingPlan | WireConfirmedPlan
  readOnly?: boolean
  /** 浮层里的最小化按钮；侧边栏面板不传。 */
  onMinimize?: () => void
}

interface OptionRowProps {
  checked: boolean
  disabled?: boolean
  title: string
  hint: string
  onChange: (next: boolean) => void
  children?: React.ReactNode
}

/** 高级设置的一行：开关 + 标题 + 一句话解释 + 可选内联配置。 */
function OptionRow(props: OptionRowProps): React.JSX.Element {
  return (
    <div className={styles.option}>
      <label className={styles.switchRow}>
        <input
          type="checkbox"
          className={styles.switchInput}
          checked={props.checked}
          disabled={props.disabled === true}
          onChange={(event) => props.onChange(event.target.checked)}
        />
        <span className={styles.switchTrack} aria-hidden="true" />
        <span className={styles.optionTitle}>{props.title}</span>
      </label>
      <div className={styles.optionHint}>{props.hint}</div>
      {props.children === undefined ? null : <div className={styles.optionBody}>{props.children}</div>}
    </div>
  )
}

export function SetupCard(props: SetupCardProps): React.JSX.Element {
  const { rpc, t, plan, readOnly = false, onMinimize } = props
  const pendingPlan: WirePendingPlan | null = 'revised' in plan ? plan : null
  const store = useSetupStore()
  // 未提交编辑放在共享 store 里：浮层最小化后从侧栏重开、或两个入口同时
  // 显示同一草案时，用户改到一半的值不会丢。
  const draft: WireMeetingDraft = store.drafts[plan.planId] ?? plan.draft
  const [reviseOpen, setReviseOpen] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [cancelArmed, setCancelArmed] = useState(false)
  const [toolList, setToolList] = useState<WireToolDetail[]>([])
  const [promptList, setPromptList] = useState<WirePromptFragment[]>([])

  useEffect(() => {
    let alive = true
    void rpc<{ tools?: WireToolDetail[] }>('roundtable/tools.list', {})
      .then((result) => {
        if (!alive || !result.ok) return
        setToolList(Array.isArray(result.value?.tools) ? result.value.tools : [])
      })
      .catch(() => undefined)
    return () => { alive = false }
  }, [rpc])

  useEffect(() => {
    let alive = true
    void rpc<{ fragments?: WirePromptFragment[] }>('roundtable/prompts.list', {})
      .then((result) => {
        if (!alive || !result.ok) return
        setPromptList(Array.isArray(result.value?.fragments) ? result.value.fragments : [])
      })
      .catch(() => undefined)
    return () => { alive = false }
  }, [rpc])

  // 只在切换到另一张草案时重置本地表单；轮询会不断产生新的 plan.draft 对象，
  // 不能按对象引用重置，否则用户正在编辑的值每秒都会被服务端快照冲掉。
  // 草稿正文本身已移到共享 store，这里只重置交互态。
  useEffect(() => {
    setReviseOpen(false)
    setNote('')
    setNotice('')
    setError('')
    setCancelArmed(false)
  }, [plan.planId])

  const advanced: WireAdvancedSettings = draft.advanced ?? {}
  const toolsEnabled = advanced.tools?.enabled === true
  const kbGuardEnabled = advanced.kbGuard?.enabled === true
  const promptsEnabled = advanced.prompts?.enabled === true
  const routingEnabled = advanced.routing?.enabled === true
  const directionGate = advanced.directionGate !== false
  const kbReminder = advanced.kbReminder !== false
  const feedbackEnabled = advanced.feedbackEnabled !== false
  const redteamStyle = advanced.redteamStyle === 'emotional' ? 'emotional' : 'objective'
  const kbGuard = advanced.kbGuard ?? { enabled: false, smallFileBytes: 1_048_576, defaultLimit: 5, trustedFolders: [] }
  const promptFormat = advanced.prompts?.answerFormat ?? 'standard'
  const promptDefaultIds = useMemo(
    () => promptList
      .filter((fragment) => fragment.defaultOn && (fragment.category === 'persona' || fragment.category === 'redteam'))
      .map((fragment) => fragment.id),
    [promptList],
  )
  const promptDefaultCharterIds = useMemo(
    () => promptList.filter((fragment) => fragment.defaultOn && fragment.category === 'charter').map((fragment) => fragment.id),
    [promptList],
  )
  const promptFragments = advanced.prompts?.fragmentIds ?? promptDefaultIds
  const promptCharterFragments = advanced.prompts?.charterFragmentIds ?? promptDefaultCharterIds
  const promptCatalog = promptList.filter((fragment) => fragment.category !== 'charter')
  const promptCharterCatalog = promptList.filter((fragment) => fragment.category === 'charter')

  const nameOk = draft.name.trim() !== ''
  const goalOk = draft.goal.trim() !== ''
  const budgetOk = Number.isFinite(draft.maxRounds) && draft.maxRounds >= 1
    && Number.isFinite(draft.maxTokens) && draft.maxTokens >= 1000
  const canSubmit = !readOnly && nameOk && goalOk && budgetOk && !busy

  const patch = (next: Partial<WireMeetingDraft>): void => {
    if (readOnly) return
    updatePlanDraft(plan.planId, (previous) => ({ ...previous, ...next }))
    setNotice('')
  }
  const patchAdvanced = (mutator: (previous: WireAdvancedSettings) => WireAdvancedSettings): void => {
    if (readOnly) return
    updatePlanDraft(plan.planId, (previous) => ({
      ...previous,
      advanced: mutator({ ...(previous.advanced ?? {}) }),
    }))
    setNotice('')
  }
  const setTools = (next: Partial<NonNullable<WireAdvancedSettings['tools']>>): void => {
    patchAdvanced((previous) => ({
      ...previous,
      tools: {
        enabled: previous.tools?.enabled ?? false,
        selectedIds: previous.tools?.selectedIds ?? [],
        ...previous.tools,
        ...next,
      },
    }))
  }
  const setKbGuard = (next: Partial<NonNullable<WireAdvancedSettings['kbGuard']>>): void => {
    patchAdvanced((previous) => ({
      ...previous,
      kbGuard: {
        enabled: previous.kbGuard?.enabled ?? false,
        smallFileBytes: previous.kbGuard?.smallFileBytes ?? 1_048_576,
        defaultLimit: previous.kbGuard?.defaultLimit ?? 5,
        trustedFolders: previous.kbGuard?.trustedFolders ?? [],
        ...previous.kbGuard,
        ...next,
      },
    }))
  }
  const setPrompts = (next: Partial<NonNullable<WireAdvancedSettings['prompts']>>): void => {
    patchAdvanced((previous) => ({
      ...previous,
      prompts: {
        enabled: previous.prompts?.enabled ?? false,
        ...previous.prompts,
        ...next,
      },
    }))
  }
  const togglePromptFragment = (fragment: WirePromptFragment, checked: boolean): void => {
    const current = fragment.category === 'charter' ? promptCharterFragments : promptFragments
    const next = checked
      ? [...current.filter((id) => id !== fragment.id), fragment.id]
      : current.filter((id) => id !== fragment.id)
    if (fragment.category === 'charter') setPrompts({ charterFragmentIds: next })
    else setPrompts({ fragmentIds: next })
  }
  const setExpertPromptOverride = (expertKey: string, enabled: boolean): void => {
    patchAdvanced((previous) => {
      const perExpert = { ...(previous.prompts?.perExpert ?? {}) }
      if (enabled) perExpert[expertKey] = [...(previous.prompts?.fragmentIds ?? promptDefaultIds)]
      else delete perExpert[expertKey]
      return {
        ...previous,
        prompts: {
          enabled: previous.prompts?.enabled ?? false,
          ...previous.prompts,
          perExpert,
        },
      }
    })
  }
  const toggleExpertPrompt = (expertKey: string, id: string, checked: boolean): void => {
    patchAdvanced((previous) => {
      const current = previous.prompts?.perExpert?.[expertKey] ?? previous.prompts?.fragmentIds ?? promptDefaultIds
      const next = checked ? [...current.filter((entry) => entry !== id), id] : current.filter((entry) => entry !== id)
      return {
        ...previous,
        prompts: {
          enabled: previous.prompts?.enabled ?? false,
          ...previous.prompts,
          perExpert: { ...(previous.prompts?.perExpert ?? {}), [expertKey]: next },
        },
      }
    })
  }

  const skillOptions = useMemo(() => {
    const map = new Map<string, string | undefined>()
    for (const skill of pendingPlan?.availableSkills ?? []) map.set(skill.name, skill.description)
    for (const name of draft.skills) if (!map.has(name)) map.set(name, undefined)
    return [...map.entries()].map(([name, description]) => ({ name, description }))
  }, [pendingPlan?.availableSkills, draft.skills])

  const toggleSkill = (name: string, checked: boolean): void => {
    const next = checked
      ? [...draft.skills.filter((item) => item !== name), name]
      : draft.skills.filter((item) => item !== name)
    patch({ skills: next })
  }

  const toolOptions = useMemo(
    () => toolList.filter((detail) => detail.error === undefined).map((detail) => detail.manifest),
    [toolList],
  )
  const toolNameOf = (id: string): string => toolOptions.find((manifest) => manifest.id === id)?.name ?? id
  const riskLabel = (risk: string): string => t(
    risk === 'network'
      ? 'setupToolRiskNetwork'
      : risk === 'write'
        ? 'setupToolRiskWrite'
        : risk === 'destructive'
          ? 'setupToolRiskDestructive'
          : 'setupToolRiskRead',
  )
  const toggleTool = (id: string, checked: boolean): void => {
    const current = advanced.tools?.selectedIds ?? []
    const next = checked ? [...current.filter((item) => item !== id), id] : current.filter((item) => item !== id)
    setTools({ selectedIds: next })
    // 共享集合变化时，没有单独覆盖的专家自动继承；已有覆盖的专家保持原样。
  }
  const setExpertOverride = (expertKey: string, enabled: boolean): void => {
    patchAdvanced((previous) => {
      const perExpert = { ...(previous.tools?.perExpert ?? {}) }
      if (enabled) perExpert[expertKey] = [...(previous.tools?.selectedIds ?? [])]
      else delete perExpert[expertKey]
      return {
        ...previous,
        tools: {
          enabled: previous.tools?.enabled ?? false,
          selectedIds: previous.tools?.selectedIds ?? [],
          ...previous.tools,
          perExpert,
        },
      }
    })
  }
  const toggleExpertTool = (expertKey: string, id: string, checked: boolean): void => {
    patchAdvanced((previous) => {
      const current = Array.isArray(previous.tools?.perExpert?.[expertKey])
        ? previous.tools?.perExpert?.[expertKey] ?? []
        : (previous.tools?.selectedIds ?? [])
      const next = checked ? [...current.filter((item) => item !== id), id] : current.filter((item) => item !== id)
      return {
        ...previous,
        tools: {
          enabled: previous.tools?.enabled ?? false,
          selectedIds: previous.tools?.selectedIds ?? [],
          ...previous.tools,
          perExpert: { ...(previous.tools?.perExpert ?? {}), [expertKey]: next },
        },
      }
    })
  }

  const inheritedRoute = pendingPlan?.inheritedRoute
  const modelLabel = (expert: WireDraftExpert): string => {
    const provider = (expert.provider ?? '').trim()
    const model = (expert.model ?? '').trim()
    if (provider !== '' && model !== '') return `${provider}/${model}`
    const inheritedProvider = (inheritedRoute?.provider ?? '').trim()
    const inheritedModel = (inheritedRoute?.model ?? '').trim()
    return inheritedProvider !== '' && inheritedModel !== ''
      ? `${t('setupInheritModel')}（${inheritedProvider}/${inheritedModel}）`
      : t('setupInheritModel')
  }
  const promptSummary = (expert: WireDraftExpert): string => {
    const text = (expert.prompt ?? '').replace(/\s+/g, ' ').trim()
    if (text === '') return t('setupAutoPrompt')
    return text.length > 40 ? `${text.slice(0, 40)}…` : text
  }

  const submit = async (action: 'approve' | 'revise' | 'cancel'): Promise<void> => {
    if (pendingPlan === null || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (action === 'revise') {
        const trimmed = note.trim()
        if (trimmed === '') {
          setError(t('setupReviseNoteRequired'))
          return
        }
        const result = await answerPlan(rpc, pendingPlan, 'revise', draft, trimmed)
        if (!result.ok) setError(result.error)
        else {
          setReviseOpen(false)
          setNote('')
        }
      } else if (action === 'cancel') {
        const result = await answerPlan(rpc, pendingPlan, 'cancel')
        if (!result.ok) setError(result.error)
      } else {
        const result = await answerPlan(rpc, pendingPlan, 'approve', draft)
        if (!result.ok) setError(result.error)
        else setNotice(t('setupSubmitted'))
      }
    } finally {
      setBusy(false)
    }
  }

  const saveDefaults = async (): Promise<void> => {
    if (readOnly || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    const result = await savePlanDefaults(rpc, draft)
    setBusy(false)
    if (!result.ok) setError(result.error)
    else setNotice(t('setupSavedDefaults'))
  }

  const heading = readOnly ? t('setupRecentTitle') : t('setupCardTitle')
  const confirmedAt = 'confirmedAt' in plan ? plan.confirmedAt : undefined
  const subtitle = readOnly
    ? t('setupConfirmedAt').replace('{time}', new Date(confirmedAt ?? Date.now()).toLocaleString())
    : t('setupCardSubtitle')

  return (
    <div className={styles.card} data-readonly={readOnly ? 'true' : 'false'} data-testid="roundtable-setup-card">
      <header className={styles.header}>
        <div className={styles.headerText}>
          <div className={styles.eyebrow}>{t('setupEyebrow')}</div>
          <h2 className={styles.title}>{heading}</h2>
          <div className={styles.subtitle}>{subtitle}</div>
        </div>
        {onMinimize === undefined ? null : (
          <button
            type="button"
            className={styles.minimize}
            aria-label={t('setupMinimize')}
            title={t('setupMinimize')}
            onClick={onMinimize}
          >
            ×
          </button>
        )}
      </header>

      <div className={styles.columns}>
        <section className={`${styles.column} ${styles.left}`} aria-label={t('setupLeftTitle')}>
          <div className={styles.columnTitle}>{t('setupLeftTitle')}</div>

          <label className={styles.field}>
            <span className={styles.label}>{t('setupName')}</span>
            <input
              className={styles.input}
              type="text"
              value={draft.name}
              disabled={readOnly}
              onChange={(event) => patch({ name: event.target.value })}
            />
            {nameOk ? null : <span className={styles.fieldError}>{t('setupNameRequired')}</span>}
          </label>

          <label className={styles.field}>
            <span className={styles.label}>{t('setupMode')}</span>
            <select
              className={styles.select}
              value={draft.mode}
              disabled={readOnly}
              onChange={(event) => patch({ mode: event.target.value as WireMeetingDraft['mode'] })}
            >
              <option value="orchestrated">{t('modeOrchestrated')}</option>
              <option value="egalitarian">{t('modeEgalitarian')}</option>
              <option value="redteam">{t('modeRedteam')}</option>
            </select>
          </label>

          <div className={styles.twoCol}>
            <label className={styles.field}>
              <span className={styles.label}>{t('setupMaxRounds')}</span>
              <input
                className={styles.input}
                type="number"
                min={1}
                step={1}
                value={draft.maxRounds}
                disabled={readOnly}
                onChange={(event) => {
                  const value = Math.max(1, Math.floor(Number(event.target.value) || 1))
                  patch({ maxRounds: value })
                }}
              />
              <span className={styles.hint}>{t('setupMaxRoundsHint')}</span>
            </label>
            <label className={styles.field}>
              <span className={styles.label}>{t('setupMaxTokens')}</span>
              <input
                className={styles.input}
                type="number"
                min={1000}
                step={1000}
                value={draft.maxTokens}
                disabled={readOnly}
                onChange={(event) => {
                  const value = Math.max(1000, Math.floor(Number(event.target.value) || 1000))
                  patch({ maxTokens: value })
                }}
              />
              <span className={styles.hint}>{t('setupMaxTokensHint')}</span>
            </label>
          </div>

          <label className={styles.field}>
            <span className={styles.label}>{t('setupKbPath')}</span>
            <input
              className={styles.input}
              type="text"
              value={draft.kbPath}
              disabled={readOnly}
              placeholder={t('setupKbPathPlaceholder')}
              onChange={(event) => patch({ kbPath: event.target.value })}
            />
            <span className={styles.hint}>{t('setupKbPathHint')}</span>
          </label>

          <div className={styles.field}>
            <span className={styles.label}>{t('setupSkills')}</span>
            {skillOptions.length === 0 ? (
              <span className={styles.hint}>{t('setupNoSkills')}</span>
            ) : (
              <div className={styles.skillList}>
                {skillOptions.map((skill) => (
                  <label key={skill.name} className={styles.skillRow} title={skill.description ?? ''}>
                    <input
                      type="checkbox"
                      checked={draft.skills.includes(skill.name)}
                      disabled={readOnly}
                      onChange={(event) => toggleSkill(skill.name, event.target.checked)}
                    />
                    <span className={styles.skillName}>{skill.name}</span>
                    {skill.description === undefined ? null : (
                      <span className={styles.skillDesc}>{skill.description}</span>
                    )}
                  </label>
                ))}
              </div>
            )}
          </div>

          <label className={styles.field}>
            <span className={styles.label}>{t('setupSkillDelivery')}</span>
            <select
              className={styles.select}
              value={draft.skillDelivery}
              disabled={readOnly}
              onChange={(event) => patch({ skillDelivery: event.target.value as WireMeetingDraft['skillDelivery'] })}
            >
              <option value="relay">{t('setupSkillRelay')}</option>
              <option value="direct">{t('setupSkillDirect')}</option>
            </select>
          </label>

          <details className={styles.advanced}>
            <summary className={styles.advancedSummary}>
              <span className={styles.advancedTitle}>{t('setupAdvanced')}</span>
              <span className={styles.advancedHint}>{t('setupAdvancedHint')}</span>
            </summary>
            <div className={styles.advancedBody}>
              <OptionRow
                checked={toolsEnabled}
                disabled={readOnly}
                title={t('setupAdvancedTools')}
                hint={t('setupAdvancedToolsHint')}
                onChange={(next) => setTools({ enabled: next })}
              >
                <div className={styles.miniHint}>
                  {t('setupToolsSelectedCount').replace('{n}', String(advanced.tools?.selectedIds.length ?? 0))}
                  {' · '}
                  {t('setupToolsPickHint')}
                </div>
                {toolOptions.length === 0 ? (
                  <div className={styles.miniHint}>{t('setupToolsEmpty')}</div>
                ) : (
                  <div className={styles.toolPickList}>
                    {toolOptions.map((tool) => {
                      const checked = (advanced.tools?.selectedIds ?? []).includes(tool.id)
                      return (
                        <label key={tool.id} className={styles.toolPickRow}>
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={readOnly || !toolsEnabled}
                            onChange={(event) => toggleTool(tool.id, event.target.checked)}
                          />
                          <span className={styles.toolPickName}>{tool.name}<code>{tool.id}</code></span>
                          <span className={styles.toolRisk} data-risk={tool.risk}>{riskLabel(tool.risk)}</span>
                          <span className={styles.toolPickDesc}>{tool.description}</span>
                        </label>
                      )
                    })}
                  </div>
                )}
                {draft.experts.length > 0 ? (
                  <details className={styles.perExpert}>
                    <summary>{t('setupPerExpertTools')}</summary>
                    {draft.experts.map((expert) => {
                      const override = advanced.tools?.perExpert?.[expert.key]
                      const custom = override !== undefined
                      const selectedForExpert = custom ? (override ?? []) : (advanced.tools?.selectedIds ?? [])
                      return (
                        <div key={expert.key} className={styles.perExpertRow}>
                          <label className={styles.switchRowSmall}>
                            <input
                              type="checkbox"
                              checked={custom}
                              disabled={readOnly || !toolsEnabled}
                              onChange={(event) => setExpertOverride(expert.key, event.target.checked)}
                            />
                            <code>{expert.key}</code>
                          </label>
                          {custom ? (
                            <div className={styles.perExpertTools}>
                              {toolOptions.length === 0 ? (
                                <span className={styles.miniHint}>{t('setupToolsEmpty')}</span>
                              ) : toolOptions.map((tool) => (
                                <label key={tool.id} className={styles.perExpertToolOption}>
                                  <input
                                    type="checkbox"
                                    checked={selectedForExpert.includes(tool.id)}
                                    disabled={readOnly || !toolsEnabled}
                                    onChange={(event) => toggleExpertTool(expert.key, tool.id, event.target.checked)}
                                  />
                                  <span>{tool.name}</span>
                                </label>
                              ))}
                            </div>
                          ) : (
                            <span className={styles.miniHint}>{t('setupInheritSharedTools')}</span>
                          )}
                        </div>
                      )
                    })}
                  </details>
                ) : null}
              </OptionRow>

              <OptionRow
                checked={kbGuardEnabled}
                disabled={readOnly}
                title={t('setupAdvancedKbGuard')}
                hint={t('setupAdvancedKbGuardHint')}
                onChange={(next) => setKbGuard({ enabled: next })}
              >
                <div className={styles.inlineFields}>
                  <label className={styles.inlineField}>
                    <span>{t('setupKbGuardSmallFile')}</span>
                    <input
                      className={styles.input}
                      type="number"
                      min={0}
                      step={0.25}
                      value={Math.round((kbGuard.smallFileBytes / 1_048_576) * 100) / 100}
                      disabled={readOnly || !kbGuardEnabled}
                      onChange={(event) => {
                        const mib = Math.max(0, Number(event.target.value) || 0)
                        setKbGuard({ smallFileBytes: Math.floor(mib * 1_048_576) })
                      }}
                    />
                  </label>
                  <label className={styles.inlineField}>
                    <span>{t('setupKbGuardDefaultLimit')}</span>
                    <input
                      className={styles.input}
                      type="number"
                      min={0}
                      step={1}
                      value={kbGuard.defaultLimit}
                      disabled={readOnly || !kbGuardEnabled}
                      onChange={(event) => {
                        const value = Math.max(0, Math.floor(Number(event.target.value) || 0))
                        setKbGuard({ defaultLimit: value })
                      }}
                    />
                  </label>
                </div>
                <label className={styles.inlineField}>
                  <span>{t('setupKbGuardTrusted')}</span>
                  <input
                    className={styles.input}
                    type="text"
                    value={kbGuard.trustedFolders.join(', ')}
                    disabled={readOnly || !kbGuardEnabled}
                    placeholder={t('setupKbGuardTrustedPlaceholder')}
                    onChange={(event) => {
                      const trustedFolders = event.target.value
                        .split(/[,，\n]/)
                        .map((item) => item.trim())
                        .filter((item) => item !== '')
                      setKbGuard({ trustedFolders })
                    }}
                  />
                  <span className={styles.miniHint}>{t('setupKbGuardTrustedHint')}</span>
                </label>
              </OptionRow>

              <OptionRow
                checked={directionGate}
                disabled={readOnly}
                title={t('setupAdvancedDirectionGate')}
                hint={t('setupAdvancedDirectionGateHint')}
                onChange={(next) => patchAdvanced((previous) => ({ ...previous, directionGate: next }))}
              />

              <OptionRow
                checked={promptsEnabled}
                disabled={readOnly}
                title={t('setupAdvancedPrompts')}
                hint={t('setupAdvancedPromptsHint')}
                onChange={(next) => setPrompts({ enabled: next })}
              >
                <div className={styles.miniHint}>
                  {promptsEnabled
                    ? t('setupPromptSummaryCustom')
                      .replace('{format}', promptFormat)
                      .replace('{fragments}', String(promptFragments.length))
                    : t('setupPromptSummaryDefault')}
                  {' · '}
                  {t('setupPromptsConfigLater')}
                </div>
                {promptsEnabled ? (
                  <>
                    <label className={styles.field}>
                      <span className={styles.inlineField}>{t('promptsAnswerFormat')}</span>
                      <select
                        className={styles.select}
                        value={promptFormat}
                        disabled={readOnly}
                        onChange={(event) => setPrompts({ answerFormat: event.target.value })}
                      >
                        <option value="standard">{t('promptsFormatStandard')}</option>
                        <option value="concise">{t('promptsFormatConcise')}</option>
                        <option value="evidence">{t('promptsFormatEvidence')}</option>
                        <option value="custom">{t('promptsFormatCustom')}</option>
                      </select>
                    </label>
                    {promptFormat === 'custom' ? (
                      <input
                        className={styles.input}
                        value={advanced.prompts?.customAnswerFormat ?? ''}
                        disabled={readOnly}
                        placeholder={t('promptsCustomFormatPlaceholder')}
                        onChange={(event) => setPrompts({ customAnswerFormat: event.target.value })}
                      />
                    ) : null}
                    <div className={styles.miniHint}>{t('promptsFragmentsHint')}</div>
                    {promptCatalog.length === 0 && promptCharterCatalog.length === 0 ? (
                      <div className={styles.miniHint}>{t('promptsLoadFailed')}</div>
                    ) : (
                      <>
                        <div className={styles.toolPickList}>
                          {promptCatalog.map((fragment) => (
                            <label key={fragment.id} className={styles.toolPickRow}>
                              <input
                                type="checkbox"
                                checked={promptFragments.includes(fragment.id)}
                                disabled={readOnly || fragment.locked || (fragment.appliesTo === 'redteam' && draft.mode !== 'redteam')}
                                onChange={(event) => togglePromptFragment(fragment, event.target.checked)}
                              />
                              <span className={styles.toolPickName}>{fragment.name}
                                <code>{fragment.category === 'redteam' ? t('promptsCategoryRedteam') : t('promptsCategoryPersona')}</code>
                              </span>
                              <span className={styles.toolPickDesc}>{fragment.description}</span>
                            </label>
                          ))}
                        </div>
                        {promptCharterCatalog.length > 0 ? (
                          <>
                            <div className={styles.miniHint}>{t('promptsCategoryCharter')}</div>
                            <div className={styles.toolPickList}>
                              {promptCharterCatalog.map((fragment) => (
                                <label key={fragment.id} className={styles.toolPickRow}>
                                  <input
                                    type="checkbox"
                                    checked={promptCharterFragments.includes(fragment.id)}
                                    disabled={readOnly || fragment.locked}
                                    onChange={(event) => togglePromptFragment(fragment, event.target.checked)}
                                  />
                                  <span className={styles.toolPickName}>{fragment.name}</span>
                                  <span className={styles.toolPickDesc}>{fragment.description}</span>
                                </label>
                              ))}
                            </div>
                          </>
                        ) : null}
                      </>
                    )}
                    {draft.experts.length > 0 && promptCatalog.length > 0 ? (
                      <details className={styles.perExpert}>
                        <summary>{t('setupPerExpertPrompts')}</summary>
                        {draft.experts.map((expert) => {
                          const override = advanced.prompts?.perExpert?.[expert.key]
                          const custom = override !== undefined
                          const selectedForExpert = custom ? (override ?? []) : promptFragments
                          return (
                            <div key={expert.key} className={styles.perExpertRow}>
                              <label className={styles.switchRowSmall}>
                                <input
                                  type="checkbox"
                                  checked={custom}
                                  disabled={readOnly || !promptsEnabled}
                                  onChange={(event) => setExpertPromptOverride(expert.key, event.target.checked)}
                                />
                                <code>{expert.key}</code>
                              </label>
                              {custom ? (
                                <div className={styles.perExpertTools}>
                                  {promptCatalog.map((fragment) => (
                                    <label key={fragment.id} className={styles.perExpertToolOption}>
                                      <input
                                        type="checkbox"
                                        checked={selectedForExpert.includes(fragment.id)}
                                        disabled={readOnly || fragment.locked || (fragment.appliesTo === 'redteam' && draft.mode !== 'redteam')}
                                        onChange={(event) => toggleExpertPrompt(expert.key, fragment.id, event.target.checked)}
                                      />
                                      <span>{fragment.name}</span>
                                    </label>
                                  ))}
                                </div>
                              ) : (
                                <span className={styles.miniHint}>{t('setupInheritSharedPrompts')}</span>
                              )}
                            </div>
                          )
                        })}
                      </details>
                    ) : null}
                  </>
                ) : null}
              </OptionRow>

              <OptionRow
                checked={routingEnabled}
                disabled={readOnly}
                title={t('setupAdvancedRouting')}
                hint={t('setupAdvancedRoutingHint')}
                onChange={(next) => patchAdvanced((previous) => ({ ...previous, routing: { enabled: next } }))}
              />

              {draft.mode === 'redteam' ? (
                <div className={styles.option}>
                  <label className={styles.field}>
                    <span className={styles.optionTitle}>{t('setupAdvancedRedteamStyle')}</span>
                    <select
                      className={styles.select}
                      value={redteamStyle}
                      disabled={readOnly}
                      onChange={(event) => patchAdvanced((previous) => ({
                        ...previous,
                        redteamStyle: event.target.value === 'emotional' ? 'emotional' : 'objective',
                      }))}
                    >
                      <option value="objective">{t('setupRedteamObjective')}</option>
                      <option value="emotional">{t('setupRedteamEmotional')}</option>
                    </select>
                  </label>
                  <div className={styles.optionHint}>{t('setupAdvancedRedteamStyleHint')}</div>
                  {redteamStyle === 'emotional' ? (
                    <div className={styles.miniHint}>{t('setupRedteamEmotionalReminder')}</div>
                  ) : null}
                </div>
              ) : null}

              <OptionRow
                checked={kbReminder}
                disabled={readOnly}
                title={t('setupAdvancedKbReminder')}
                hint={t('setupAdvancedKbReminderHint')}
                onChange={(next) => patchAdvanced((previous) => ({ ...previous, kbReminder: next }))}
              />

              <OptionRow
                checked={feedbackEnabled}
                disabled={readOnly}
                title={t('setupAdvancedFeedback')}
                hint={t('setupAdvancedFeedbackHint')}
                onChange={(next) => patchAdvanced((previous) => ({ ...previous, feedbackEnabled: next }))}
              />
            </div>
          </details>
        </section>

        <section className={`${styles.column} ${styles.middle}`} aria-label={t('setupMiddleTitle')}>
          <div className={styles.columnTitle}>{t('setupMiddleTitle')}</div>

          <div className={styles.metaBlock}>
            <div className={styles.metaLabel}>{t('setupRosterLabel').replace('{n}', String(draft.experts.length))}</div>
            {draft.experts.length === 0 ? (
              <div className={styles.empty}>{t('setupExpertsEmpty')}</div>
            ) : (
              <div className={styles.expertList}>
                {draft.experts.map((expert) => (
                  <div key={expert.key} className={styles.expert}>
                    <div className={styles.expertTop}>
                      <code className={styles.expertKey}>{expert.key}</code>
                      <span className={styles.expertRole}>{expert.role?.trim() || t('setupRoleUnset')}</span>
                    </div>
                    <div className={styles.expertMeta}>{t('setupExpertModel')}：{modelLabel(expert)}</div>
                    <div className={styles.expertMeta}>{t('setupExpertPrompt')}：{promptSummary(expert)}</div>
                    <div className={styles.chips}>
                      <span className={styles.chip}>{t('setupExpertTools')}：{toolsEnabled ? t('setupOn') : t('setupOff')}</span>
                      <span className={styles.chip}>{t('setupExpertPrompts')}：{promptsEnabled ? t('setupOn') : t('setupOff')}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className={styles.metaBlock}>
            <div className={styles.metaLabel}>{t('setupKbPath')}</div>
            <div className={styles.metaValue}>{draft.kbPath.trim() === '' ? t('setupKbNone') : draft.kbPath.trim()}</div>
            {kbReminder && pendingPlan !== null && draft.kbPath.trim() !== '' && pendingPlan.kbHasIndex === false ? (
              <KbIndexReminder
                rpc={rpc}
                t={t}
                kbPath={draft.kbPath.trim()}
                kbHasIndex={false}
                enabled={kbReminder}
                workspace={pendingPlan.workspace}
              />
            ) : null}
          </div>

          <div className={styles.metaBlock}>
            <div className={styles.metaLabel}>{t('setupSelectedTools')}</div>
            <div className={styles.metaValue}>
              {(advanced.tools?.selectedIds ?? []).length === 0
                ? t('setupToolsNone')
                : (advanced.tools?.selectedIds ?? []).map((id) => toolNameOf(id)).join('、')}
            </div>
          </div>

          <div className={styles.metaBlock}>
            <div className={styles.metaLabel}>{t('setupPromptPlan')}</div>
            <div className={styles.metaValue}>
              {promptsEnabled
                ? t('setupPromptSummaryCustom')
                  .replace('{format}', promptFormat)
                  .replace('{fragments}', String(promptFragments.length))
                : t('setupPromptSummaryDefault')}
            </div>
          </div>
        </section>

        <section className={`${styles.column} ${styles.right}`} aria-label={t('setupRightTitle')}>
          <div className={styles.columnTitle}>{t('setupRightTitle')}</div>

          {pendingPlan?.revised === true ? (
            <div className={styles.changes}>
              <div className={styles.metaLabel}>{t('setupChanges')}</div>
              {pendingPlan.changes.length === 0 ? (
                <div className={styles.muted}>{t('setupChangesNone')}</div>
              ) : (
                <ul className={styles.changeList}>
                  {pendingPlan.changes.map((change, index) => (
                    <li key={`${index}-${change}`}>{change}</li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}

          <div className={styles.metaBlock}>
            <div className={styles.metaLabel}>{t('setupGoal')}</div>
            <div className={styles.goal}>{draft.goal.trim() || t('setupGoalPlaceholder')}</div>
          </div>
        </section>
      </div>

      {readOnly ? null : (
        <footer className={styles.footer}>
          {reviseOpen ? (
            <div className={styles.reviseBox}>
              <label className={styles.field}>
                <span className={styles.label}>{t('setupRevise')}</span>
                <textarea
                  className={styles.textarea}
                  value={note}
                  disabled={busy}
                  placeholder={t('setupRevisePlaceholder')}
                  onChange={(event) => {
                    setNote(event.target.value)
                    setError('')
                  }}
                />
                <span className={styles.hint}>{t('setupReviseHint')}</span>
              </label>
              <div className={styles.actionRow}>
                <button
                  type="button"
                  className={styles.primary}
                  disabled={busy || note.trim() === ''}
                  onClick={() => { void submit('revise') }}
                >
                  {busy ? t('setupSubmitting') : t('setupReviseSubmit')}
                </button>
                <button
                  type="button"
                  className={styles.secondary}
                  disabled={busy}
                  onClick={() => {
                    setReviseOpen(false)
                    setError('')
                  }}
                >
                  {t('setupBack')}
                </button>
              </div>
            </div>
          ) : null}

          {!nameOk ? <div className={styles.formError}>{t('setupNameRequired')}</div> : null}
          {!goalOk ? <div className={styles.formError}>{t('setupGoalRequired')}</div> : null}
          {!budgetOk ? <div className={styles.formError}>{t('setupBudgetInvalid')}</div> : null}
          {error !== '' ? <div className={styles.formError} role="alert">{error}</div> : null}
          {notice !== '' ? <div className={styles.formNotice} role="status">{notice}</div> : null}

          <div className={styles.actionRow}>
            <button
              type="button"
              className={styles.primary}
              disabled={!canSubmit}
              onClick={() => { void submit('approve') }}
            >
              {busy ? t('setupSubmitting') : t('setupConfirm')}
            </button>
            <button
              type="button"
              className={styles.secondary}
              disabled={busy}
              onClick={() => {
                setReviseOpen(true)
                setError('')
              }}
            >
              {t('setupRevise')}
            </button>
            <button
              type="button"
              className={styles.secondary}
              disabled={busy}
              onClick={() => { void saveDefaults() }}
            >
              {t('setupSaveDefaults')}
            </button>
            {cancelArmed ? (
              <>
                <button
                  type="button"
                  className={styles.danger}
                  disabled={busy}
                  onClick={() => { void submit('cancel') }}
                >
                  {t('setupCancelConfirmed')}
                </button>
                <button
                  type="button"
                  className={styles.ghost}
                  disabled={busy}
                  onClick={() => setCancelArmed(false)}
                >
                  {t('setupBack')}
                </button>
              </>
            ) : (
              <button
                type="button"
                className={styles.ghost}
                disabled={busy}
                onClick={() => setCancelArmed(true)}
              >
                {t('setupCancelSetup')}
              </button>
            )}
          </div>
        </footer>
      )}
    </div>
  )
}
