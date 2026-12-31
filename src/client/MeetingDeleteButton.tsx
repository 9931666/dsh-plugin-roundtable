/**
 * 删除会议按钮 —— 会话标签页与全局面板共用的唯一实现。
 *
 * 约束（原先写在 RoundTableView 内联 onClick 里，现集中在此）：
 *  - 先弹确认框；
 *  - 请求必须带 `workspace` 标签（不同工作区可能有同名会议）；
 *  - **失败不回调 onDeleted**（绝不能先把会议从列表里摘掉）/ 不回显服务端原始路径；
 *  - 只有服务端确认删除成功后才调用 onDeleted，由调用方决定怎么结算选中态。
 */

import { useState } from 'react'
import type * as React from 'react'
import type { RpcCaller } from './wire.ts'
import { InlineIcon } from './icons.tsx'

export interface MeetingDeleteButtonProps {
  rpc: RpcCaller
  t: (key: string) => string
  meetingId: string
  meetingName: string
  workspace?: string
  className?: string
  /** 服务端确认删除成功后调用。 */
  onDeleted: () => void
  /** 删除失败时调用，参数是给用户看的原因。 */
  onError?: (message: string) => void
}

export function MeetingDeleteButton(props: MeetingDeleteButtonProps): React.JSX.Element {
  const { rpc, t, meetingId, meetingName, workspace, className, onDeleted, onError } = props
  const [busy, setBusy] = useState(false)
  const remove = (): void => {
    const confirmed = window.confirm(t('meetingDeleteConfirm').replace('{name}', meetingName))
    if (!confirmed) return
    setBusy(true)
    void rpc<{ deleted?: boolean }>('roundtable/meeting.delete', {
      meetingId,
      ...(workspace !== undefined && workspace !== '' ? { workspace } : {}),
    })
      .then((result) => {
        if (!result.ok) {
          onError?.(result.error?.message ?? t('meetingDeleteFailed'))
          return
        }
        onDeleted()
      })
      .catch(() => onError?.(t('meetingDeleteFailed')))
      .finally(() => setBusy(false))
  }
  return (
    <button
      type="button"
      className={className}
      aria-label={t('meetingDelete')}
      title={t('meetingDelete')}
      disabled={busy}
      onClick={remove}
    >
      <InlineIcon name="trash" size={14} />
      {t('meetingDelete')}
    </button>
  )
}
