/**
 * 全局会议设置浮层（宿主 `shell.overlay` 槽，root 作用域）。
 *
 * 只有出现新的待确认草案时才自动弹出；用户点最小化/关闭后，同一个 planId
 * 不再自动弹（记录在 setup-store 的 dismissed 集合里），可从侧边栏重新打开。
 * 宿主 overlay 层本身可点击穿透，所以这里自己铺一层可接收点击的 backdrop；
 * 点击 backdrop 等同于最小化，不会取消 pending。
 *
 * @module @y9931666/dsh-plugin-roundtable/client/SetupOverlay
 */

import { useEffect } from 'react'
import type * as React from 'react'
import type { RpcCaller } from './wire.ts'
import { dismissPlan, useSetupStore } from './setup-store.ts'
import { SetupCard } from './SetupCard.tsx'
import styles from './SetupCard.module.css'

export interface SetupOverlayInjected {
  rpc: RpcCaller
  t: (key: string) => string
}

export interface SetupOverlayProps extends SetupOverlayInjected {}

export function SetupOverlay(props: SetupOverlayProps): React.JSX.Element | null {
  const { rpc, t } = props
  const state = useSetupStore()
  const active = state.pending
    .filter((plan) => !state.dismissed.has(plan.planId))
    .slice()
    .sort((left, right) => right.createdAt - left.createdAt)[0]
  const activeId = active?.planId

  useEffect(() => {
    if (activeId === undefined) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') dismissPlan(activeId)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeId])

  if (active === undefined) return null
  return (
    <div
      className={styles.overlayBackdrop}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) dismissPlan(active.planId)
      }}
    >
      <div className={styles.overlaySheet} role="dialog" aria-modal="true" aria-label={t('setupCardTitle')}>
        <SetupCard rpc={rpc} t={t} plan={active} onMinimize={() => dismissPlan(active.planId)} />
      </div>
    </div>
  )
}
