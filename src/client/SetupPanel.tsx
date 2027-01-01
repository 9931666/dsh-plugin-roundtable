/**
 * 会议设置侧边栏入口与主面板（`main` key + `sidebar.panellist` id 均为
 * `roundtable-setup`）。
 *
 * - 有待确认草案：显示同一个三栏卡（可编辑并提交）。
 * - 没有 pending：显示最近一次已确认设置（只读）；再没有则显示空态。
 * - 侧边栏图标上的小圆点提示仍有「待确认」草案（即使浮层被最小化）。
 *
 * @module @y9931666/dsh-plugin-roundtable/client/SetupPanel
 */

import { useMemo, useState } from 'react'
import type * as React from 'react'
import type { RpcCaller } from './wire.ts'
import { useSetupStore } from './setup-store.ts'
import { SetupCard } from './SetupCard.tsx'
import { RoundTableSettings } from './RoundTableSettings.tsx'
import { InlineIcon } from './icons.tsx'
import styles from './SetupCard.module.css'

export interface SetupPanelInjected {
  rpc: RpcCaller
  t: (key: string) => string
}

export interface SetupPanelProps extends SetupPanelInjected {}

export function SetupPanel(props: SetupPanelProps): React.JSX.Element {
  const { rpc, t } = props
  const state = useSetupStore()
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined)
  const pending = useMemo(
    () => state.pending.slice().sort((left, right) => right.createdAt - left.createdAt),
    [state.pending],
  )
  const active = pending.find((plan) => plan.planId === selectedId) ?? pending[0]

  return (
    <div className={styles.panelRoot}>
      <div className={styles.panelHead}>
        <div>
          <div className={styles.panelTitle}>{t('setupSidebarEntry')}</div>
          <div className={styles.panelHint}>{t('setupPanelHint')}</div>
        </div>
        {pending.length > 0 ? (
          <div className={styles.pendingBadge}>
            {t('setupPendingCount').replace('{n}', String(pending.length))}
          </div>
        ) : null}
      </div>

      {pending.length > 1 ? (
        <div className={styles.planTabs}>
          {pending.map((plan) => (
            <button
              key={plan.planId}
              type="button"
              className={plan.planId === active?.planId ? `${styles.planTab} ${styles.planTabActive}` : styles.planTab}
              onClick={() => setSelectedId(plan.planId)}
            >
              {plan.draft.name.trim() === '' ? t('setupUnnamed') : plan.draft.name}
            </button>
          ))}
        </div>
      ) : null}

      {active !== undefined ? (
        <div className={styles.panelBody}>
          <SetupCard rpc={rpc} t={t} plan={active} />
        </div>
      ) : state.recent !== null ? (
        <div className={styles.panelBody}>
          <SetupCard rpc={rpc} t={t} plan={state.recent} readOnly />
        </div>
      ) : (
        <div className={styles.emptyPanel}>{state.loaded ? t('setupEmptyPanel') : t('setupLoading')}</div>
      )}

      {state.error !== '' ? (
        <div className={styles.panelError} role="status">
          {t('setupLoadFailed')}：{state.error}
        </div>
      ) : null}

      {/* 圆桌会议基础设置（与设置页「圆桌会议」同一组件）：待确认卡下方直接调参。 */}
      <div className={styles.settingsSection}>
        <div className={styles.settingsSectionHead}>
          <div className={styles.settingsSectionTitle}>{t('setupPanelSettingsTitle')}</div>
          <div className={styles.settingsSectionHint}>{t('setupPanelSettingsHint')}</div>
        </div>
        <RoundTableSettings rpc={rpc} t={t} wide />
      </div>
    </div>
  )
}

export interface SetupSidebarIconProps {
  size?: number
  active?: boolean
  t?: (key: string) => string
}

/** 侧边栏图标：有 pending 时带一个小圆点（不依赖浮层是否被最小化）。 */
export function SetupSidebarIcon(owner: SetupSidebarIconProps = {}): React.JSX.Element {
  const state = useSetupStore()
  const size = typeof owner.size === 'number' && owner.size > 0 ? owner.size : 16
  const hasPending = state.pending.length > 0
  const badgeLabel = typeof owner.t === 'function' ? owner.t('setupPendingBadge') : 'pending'
  return (
    <span className={styles.iconWrap} title={hasPending ? badgeLabel : undefined}>
      <InlineIcon name="setup" size={size} />
      {hasPending ? <span className={styles.iconBadge} aria-label={badgeLabel} /> : null}
    </span>
  )
}
