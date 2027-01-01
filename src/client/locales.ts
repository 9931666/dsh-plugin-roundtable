/**
 * Locale dictionaries for the RoundTable browser UI.
 * @module dsh-plugin-roundtable/client/locales
 */

export const NS = 'roundtable'

export type RoundTableKey =
  | 'tab'
  | 'empty'
  | 'emptyHint'
  | 'modeOrchestrated'
  | 'modeEgalitarian'
  | 'modeRedteam'
  | 'round'
  | 'roundsBudget'
  | 'tokensBudget'
  | 'pendingDecision'
  | 'pendingDecisionOptions'
  | 'ledgerTag'
  | 'ledgerOpen'
  | 'ledgerDecided'
  | 'logKindThinking'
  | 'logKindRetrieval'
  | 'logShowPath'
  | 'logHidePath'
  | 'logPathReasoning'
  | 'logPathStatus'
  | 'logPathNext'
  | 'logPathUnavailable'
  | 'ledgerPanelTitle'
  | 'ledgerPanelEmpty'
  | 'ledgerMore'
  | 'ledgerAllDone'
  | 'claimKindProposal'
  | 'claimKindRisk'
  | 'claimKindQuestion'
  | 'gatewayDigest'
  | 'noDigest'
  | 'edgeSetForward'
  | 'edgeSetBidirectional'
  | 'edgeRemove'
  | 'activityRunning'
  | 'activityIdle'
  | 'activityReady'
  | 'activityRemoved'
  | 'activityUnspawned'
  | 'activityMissing'
  | 'activityLifecycleHint'
  | 'legendTitle'
  | 'legendOrchestrated'
  | 'legendEgalitarian'
  | 'legendRedteam'
  | 'legendSynthetic'
  | 'legendPorts'
  | 'legendHide'
  | 'settingsLegend'
  | 'settingsLegendHint'
  | 'sidebarEntry'
  | 'settingsEntryTitle'
  | 'settingsSidebarEntry'
  | 'settingsSidebarEntryHint'
  | 'settingsConversationTab'
  | 'settingsConversationTabHint'
  | 'panelAllWorkspaces'
  | 'panelRefresh'
  | 'panelEmpty'
  | 'panelHint'
  | 'collapseSidebar'
  | 'expandSidebar'
  | 'panelStatusActive'
  | 'panelStatusEnded'
  | 'panelStatusMuted'
  | 'panelMeta'
  | 'panelListTitle'
  | 'panelCountAria'
  | 'settingsSquadTitle'
  | 'settingsSquadHint'
  | 'settingsSquadAdd'
  | 'settingsSquadEmpty'
  | 'settingsSquadName'
  | 'settingsSquadNamePlaceholder'
  | 'settingsSquadMembers'
  | 'settingsSquadMemberKey'
  | 'settingsSquadMemberKeyPlaceholder'
  | 'settingsSquadAddMember'
  | 'settingsSquadRemoveMember'
  | 'settingsSquadSave'
  | 'settingsSquadCancel'
  | 'settingsSquadInvalid'
  | 'settingsSquadLimit'
  | 'settingsSquadUpdated'
  | 'settingsSquadEdit'
  | 'settingsSquadDelete'
  | 'settingsSquadMemberCount'
  | 'manageSquadLabel'
  | 'manageSquadPlaceholder'
  | 'manageSquadEmpty'
  | 'manageSquadAdded'
  | 'manageSquadSkipped'
  | 'settingsNav'
  | 'settingsDefaultMode'
  | 'settingsDefaultModeHint'
  | 'settingsEgalitarianWarning'
  | 'settingsMaxRounds'
  | 'settingsMaxTokens'
  | 'settingsSave'
  | 'settingsSaved'
  | 'settingsLoadFailed'
  | 'settingsSaveFailed'
  | 'fetchFailed'
  | 'fetchFailedHint'
  | 'renderFailed'
  | 'renderFailedHint'
  | 'meetingSelect'
  | 'agents'
  | 'tasks'
  | 'kb'
  | 'activity'
  | 'files'
  | 'kbEmpty'
  | 'filesEmpty'
  | 'noActivity'
  | 'editAgents'
  | 'editKb'
  | 'kbTitle'
  | 'kbPathLabel'
  | 'kbPathPlaceholder'
  | 'kbPathRequired'
  | 'kbSave'
  | 'kbSaved'
  | 'kbSaveFailed'
  | 'kbFiles'
  | 'kbLoadHint'
  | 'kbContentChanged'
  | 'kbBrowseHint'
  | 'kbNotSet'
  | 'meetingDelete'
  | 'meetingDeleteFailed'
  | 'meetingDeleteConfirm'
  | 'settingsShowAll'
  | 'settingsShowAllHint'
  | 'settingsShowAllOn'
  | 'settingsShowAllOff'
  | 'settingsLimitsTitle'
  | 'settingsSkillTitle'
  | 'settingsSkillDelivery'
  | 'settingsSkillDeliveryRelay'
  | 'settingsSkillDeliveryDirect'
  | 'settingsSkillDeliveryRelayHint'
  | 'settingsSkillDeliveryDirectHint'
  | 'skillsTitle'
  | 'skillsEmpty'
  | 'skillsDeliveryRelay'
  | 'skillsDeliveryDirect'
  | 'settingsPanelsTitle'
  | 'settingsPanelsHint'
  | 'panelOn'
  | 'panelOff'
  | 'settingsExpertMaxTokens'
  | 'settingsExpertMaxTokensHint'
  | 'settingsExpertMaxOpinions'
  | 'settingsExpertMaxOpinionsHint'
  | 'feedbackTitle'
  | 'feedbackEnabled'
  | 'feedbackEnabledHint'
  | 'feedbackPrivacyNote'
  | 'feedbackListEmpty'
  | 'feedbackListTitle'
  | 'feedbackClear'
  | 'feedbackCleared'
  | 'feedbackLoadFailed'
  | 'feedbackEntryMeta'
  | 'feedbackAskTitle'
  | 'feedbackAskGood'
  | 'feedbackAskMeh'
  | 'feedbackAskBad'
  | 'feedbackAskNotePlaceholder'
  | 'feedbackAskSkip'
  | 'feedbackAskSubmitted'
  | 'feedbackAskFailed'
  | 'pendingBadge'
  | 'manageTitle'
  | 'managePendingNote'
  | 'manageExisting'
  | 'manageRemove'
  | 'manageRemoveConfirm'
  | 'manageRemovedSoon'
  | 'manageQueueFailed'
  | 'managePendingRemove'
  | 'managePendingAdd'
  | 'managePendingAddRole'
  | 'manageAddTitle'
  | 'manageName'
  | 'manageNamePlaceholder'
  | 'manageNameRequired'
  | 'manageNameTaken'
  | 'manageRole'
  | 'manageRolePlaceholder'
  | 'manageModel'
  | 'manageModelInherit'
  | 'manageAddBtn'
  | 'manageAddedSoon'
  | 'manageEffectiveHint'
  | 'manageClose'
  | 'manageNoExperts'
  | 'reviewTitle'
  | 'reviewQuestion'
  | 'reviewPlan'
  | 'reviewViewpoints'
  | 'reviewEmpty'
  | 'reviewSupport'
  | 'reviewSupported'
  | 'reviewSupportedToast'
  | 'reviewEndorsed'
  | 'reviewEndorseFailed'
  | 'reviewHint'
  | 'reviewClose'
  | 'reviewBadge'
  | 'reviewOpen'
  | 'reviewPanelTitle'
  | 'reviewPanelEmpty'
  | 'reviewStatusReady'
  | 'reviewStatusReviewing'
  | 'reviewStatusDone'
  | 'reviewEndorsedCount'
  | 'reviewPending'
  | 'reviewRejected'
  | 'reviewReject'
  | 'reviewRejectedDone'
  | 'reviewRejectedToast'
  | 'reviewPendingToast'
  | 'reviewRejectReasonPrompt'
  | 'reviewRejectReasonPlaceholder'
  | 'reviewRejectReasonRequired'
  | 'reviewRejectConfirm'
  | 'reviewRejectCancel'
  | 'reviewEvidenceRepro'
  | 'reviewEvidenceArgument'
  | 'reviewPassBadge'
  | 'reviewImpactTitle'
  | 'reviewImpactThresholdHint'
  | 'reviewImpactOk'
  | 'reviewExportHint'
  | 'settingsPresetsTitle'
  | 'settingsPresetsHint'
  | 'settingsPresetsEmpty'
  | 'settingsPresetName'
  | 'settingsPresetNamePlaceholder'
  | 'settingsPresetRole'
  | 'settingsPresetRolePlaceholder'
  | 'settingsPresetModel'
  | 'settingsPresetAdd'
  | 'settingsPresetEdit'
  | 'settingsPresetSave'
  | 'settingsPresetCancel'
  | 'settingsPresetDelete'
  | 'settingsPresetInvalid'
  | 'settingsPresetLimit'
  | 'settingsPresetUpdated'
  | 'managePresetLabel'
  | 'managePresetPlaceholder'
  | 'managePresetEmpty'
  | 'settingsSetupEntry'
  | 'settingsSetupEntryHint'
  | 'setupSidebarEntry'
  | 'setupPendingBadge'
  | 'setupPendingCount'
  | 'setupPanelHint'
  | 'setupPanelSettingsTitle'
  | 'setupPanelSettingsHint'
  | 'setupEmptyPanel'
  | 'setupLoading'
  | 'setupLoadFailed'
  | 'setupUnnamed'
  | 'setupEyebrow'
  | 'setupCardTitle'
  | 'setupRecentTitle'
  | 'setupCardSubtitle'
  | 'setupConfirmedAt'
  | 'setupMinimize'
  | 'setupLeftTitle'
  | 'setupMiddleTitle'
  | 'setupRightTitle'
  | 'setupName'
  | 'setupNameRequired'
  | 'setupMode'
  | 'setupMaxRounds'
  | 'setupMaxRoundsHint'
  | 'setupMaxTokens'
  | 'setupMaxTokensHint'
  | 'setupKbPath'
  | 'setupKbPathPlaceholder'
  | 'setupKbPathHint'
  | 'setupSkills'
  | 'setupNoSkills'
  | 'setupSkillDelivery'
  | 'setupSkillRelay'
  | 'setupSkillDirect'
  | 'setupAdvanced'
  | 'setupAdvancedHint'
  | 'setupAdvancedTools'
  | 'setupAdvancedToolsHint'
  | 'setupToolsSelectedCount'
  | 'setupToolsConfigLater'
  | 'setupAdvancedKbGuard'
  | 'setupAdvancedKbGuardHint'
  | 'setupKbGuardSmallFile'
  | 'setupKbGuardDefaultLimit'
  | 'setupKbGuardTrusted'
  | 'setupKbGuardTrustedPlaceholder'
  | 'setupKbGuardTrustedHint'
  | 'setupAdvancedDirectionGate'
  | 'setupAdvancedDirectionGateHint'
  | 'setupAdvancedPrompts'
  | 'setupAdvancedPromptsHint'
  | 'setupPromptsConfigLater'
  | 'setupPromptSummaryDefault'
  | 'setupPromptSummaryCustom'
  | 'setupAdvancedRouting'
  | 'setupAdvancedRoutingHint'
  | 'setupAdvancedRedteamStyle'
  | 'setupAdvancedRedteamStyleHint'
  | 'setupRedteamObjective'
  | 'setupRedteamEmotional'
  | 'setupRedteamEmotionalReminder'
  | 'setupAdvancedKbReminder'
  | 'setupAdvancedKbReminderHint'
  | 'setupAdvancedFeedback'
  | 'setupAdvancedFeedbackHint'
  | 'setupRosterLabel'
  | 'setupExpertsEmpty'
  | 'setupRoleUnset'
  | 'setupInheritModel'
  | 'setupAutoPrompt'
  | 'setupExpertModel'
  | 'setupExpertPrompt'
  | 'setupExpertTools'
  | 'setupExpertPrompts'
  | 'setupOn'
  | 'setupOff'
  | 'setupKbNone'
  | 'setupKbReminderTitle'
  | 'setupKbReminderBody'
  | 'setupKbReminderLater'
  | 'kbIndexGenerate'
  | 'kbIndexRegenerate'
  | 'kbIndexCopyTemplate'
  | 'kbIndexCopied'
  | 'kbIndexCopyFailed'
  | 'kbIndexRegenArm'
  | 'kbIndexContinue'
  | 'kbIndexCancel'
  | 'kbIndexPreviewTitle'
  | 'kbIndexPreviewHint'
  | 'kbIndexExisting'
  | 'kbIndexConfirmWrite'
  | 'kbIndexWriteDone'
  | 'kbIndexWriteFailed'
  | 'kbIndexTruncatedNote'
  | 'setupSelectedTools'
  | 'setupToolsNone'
  | 'setupPromptPlan'
  | 'setupChanges'
  | 'setupChangesNone'
  | 'setupGoal'
  | 'setupGoalPlaceholder'
  | 'setupGoalRequired'
  | 'setupRevise'
  | 'setupRevisePlaceholder'
  | 'setupReviseHint'
  | 'setupReviseSubmit'
  | 'setupReviseNoteRequired'
  | 'setupBack'
  | 'setupConfirm'
  | 'setupSubmitting'
  | 'setupSubmitted'
  | 'setupSaveDefaults'
  | 'setupSavedDefaults'
  | 'setupCancelSetup'
  | 'setupCancelConfirmed'
  | 'setupBudgetInvalid'
  | 'setupInheritSharedTools'
  | 'setupPerExpertTools'
  | 'setupToolsEmpty'
  | 'setupToolsPickHint'
  | 'setupToolRiskNetwork'
  | 'setupToolRiskWrite'
  | 'setupToolRiskDestructive'
  | 'setupToolRiskRead'
  | 'toolsTitle'
  | 'toolsHint'
  | 'toolsRefresh'
  | 'toolsNew'
  | 'toolsLoading'
  | 'toolsEmpty'
  | 'toolsLoadFailed'
  | 'toolsSelectHint'
  | 'toolsManifest'
  | 'toolsManifestInvalid'
  | 'toolsScriptName'
  | 'toolsScriptHint'
  | 'toolsScript'
  | 'toolsReadme'
  | 'toolsDescription'
  | 'toolsInterface'
  | 'toolsCommand'
  | 'toolsPath'
  | 'toolsParameters'
  | 'toolsRisk'
  | 'toolsRiskRead'
  | 'toolsRiskNetwork'
  | 'toolsRiskWrite'
  | 'toolsRiskDestructive'
  | 'toolsStatusDraft'
  | 'toolsStatusVerified'
  | 'toolsStatusInvalid'
  | 'toolsLastVerified'
  | 'toolsSave'
  | 'toolsSaving'
  | 'toolsSaved'
  | 'toolsSaveFailed'
  | 'toolsDelete'
  | 'toolsDeleteConfirm'
  | 'toolsDeleteFailed'
  | 'toolsDeleted'
  | 'toolsCancel'
  | 'toolsVerify'
  | 'toolsVerifyConfirmTitle'
  | 'toolsVerifyArgs'
  | 'toolsVerifyArgsInvalid'
  | 'toolsVerifyConfirm'
  | 'toolsVerifyDone'
  | 'toolsVerifyResult'
  | 'toolsVerifyFailed'
  | 'toolsDefault'
  | 'toolsDefaultHint'
  | 'toolsDefaultSaved'
  | 'toolsDefaultFailed'
  | 'toolsDefaultSaveFirst'
  | 'toolsErrorDetail'
  | 'toolsIntegrationTitle'
  | 'toolsIntegrationHint'
  | 'toolsCopyPrompt'
  | 'toolsPromptCopied'
  | 'toolsOpen'
  | 'toolsQuickHint'
  | 'toolsClose'
  | 'promptsTitle'
  | 'promptsHint'
  | 'promptsAnswerFormat'
  | 'promptsFormatStandard'
  | 'promptsFormatConcise'
  | 'promptsFormatEvidence'
  | 'promptsFormatCustom'
  | 'promptsCustomFormat'
  | 'promptsCustomFormatPlaceholder'
  | 'promptsTarget'
  | 'promptsTargetShared'
  | 'promptsTargetExpert'
  | 'promptsTargetHint'
  | 'promptsExpertKeyPlaceholder'
  | 'promptsInheritShared'
  | 'promptsOwnOverride'
  | 'promptsFragments'
  | 'promptsFragmentsHint'
  | 'promptsNew'
  | 'promptsLoading'
  | 'promptsSelectHint'
  | 'promptsName'
  | 'promptsCategory'
  | 'promptsDescription'
  | 'promptsAppliesTo'
  | 'promptsAppliesToPlaceholder'
  | 'promptsOrder'
  | 'promptsDefaultOn'
  | 'promptsBody'
  | 'promptsEditorNew'
  | 'promptsEditorEdit'
  | 'promptsOfficialReadonlyHint'
  | 'promptsSave'
  | 'promptsSaving'
  | 'promptsSaved'
  | 'promptsSaveFailed'
  | 'promptsCancel'
  | 'promptsNameRequired'
  | 'promptsBodyRequired'
  | 'promptsEdit'
  | 'promptsDelete'
  | 'promptsDeleteConfirm'
  | 'promptsDeleted'
  | 'promptsDeleteFailed'
  | 'promptsRestore'
  | 'promptsRestored'
  | 'promptsRestoreFailed'
  | 'promptsLoadFailed'
  | 'promptsUser'
  | 'promptsOfficial'
  | 'promptsOverride'
  | 'promptsRedteamStyle'
  | 'promptsRedteamStyleHint'
  | 'promptsRedteamObjective'
  | 'promptsRedteamEmotional'
  | 'promptsRedteamEmotionalReminder'
  | 'promptsPreview'
  | 'promptsPreviewHint'
  | 'promptsPreviewModeNormal'
  | 'promptsPreviewModeRedteam'
  | 'promptsSelectionsSaveHint'
  | 'promptsPreviewFailed'
  | 'promptsCategoryPersona'
  | 'promptsCategoryCharter'
  | 'promptsCategoryRedteam'
  | 'routingTitle'
  | 'routingHint'
  | 'routingEmpty'
  | 'routingAdd'
  | 'routingTag'
  | 'routingTagPlaceholder'
  | 'routingDescription'
  | 'routingDescriptionPlaceholder'
  | 'routingModel'
  | 'routingEffort'
  | 'routingEffortPlaceholder'
  | 'routingEnabled'
  | 'routingEdit'
  | 'routingDelete'
  | 'routingSave'
  | 'routingCancel'
  | 'routingInvalid'
  | 'routingLimit'
  | 'routingTruncated'
  | 'routingSaveHint'
  | 'routingSaved'
  | 'routingSaveFailed'
  | 'setupPerExpertPrompts'
  | 'setupInheritSharedPrompts'
  | 'setupExpertPromptOverride'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** The roundtable topology tab + settings page copy. */
    roundtable: RoundTableKey
  }
}

export const zh: Record<RoundTableKey, string> = {
  tab: '圆桌会议',
  empty: '当前工作区还没有圆桌会议',
  emptyHint: '回到聊天，说一句「开个圆桌会议讨论……」，主持人就会拉起一支专家队伍并出现在这里。历史会议会一直保留在这个 Tab 里，随时可以切换查看。',
  modeOrchestrated: '主持人统筹',
  modeEgalitarian: '多模型平等',
  modeRedteam: '针锋相对',
  round: '轮',
  roundsBudget: '回合数',
  tokensBudget: '文本估算',
  pendingDecision: '待人类决策',
  pendingDecisionOptions: '选项',
  ledgerTag: '决策账本',
  ledgerOpen: '还有 {n} 条主张没有去向',
  ledgerDecided: '已定 {a}/{t}',
  logKindThinking: '代理思考',
  logKindRetrieval: '检索',
  logShowPath: '看思考路径',
  logHidePath: '收起',
  logPathReasoning: '推理过程',
  logPathStatus: '当时状态',
  logPathNext: '下一步建议',
  logPathUnavailable: '这是一条旧快照，没有保存发言原文；完整内容可在会议导出里查看。',
  ledgerPanelTitle: '决策账本',
  ledgerPanelEmpty: '还没有登记任何主张。专家发言里的 [核心产出] 会自动进账本。',
  ledgerMore: '还有 {n} 条未裁决，完整账本见会议导出。',
  ledgerAllDone: '全部主张都有去向。',
  claimKindProposal: '主张',
  claimKindRisk: '风险',
  claimKindQuestion: '待澄清',
  gatewayDigest: '汇聚网关 · 结构化摘要',
  noDigest: '（暂无发言）',
  edgeSetForward: '设为单向通道',
  edgeSetBidirectional: '设为双向通道',
  edgeRemove: '删除连线',
  activityRunning: '工作中',
  // 画布节点只有 68px 宽：状态标签必须短到不换行（长语义走 activityLifecycleHint
  // 的悬停提示），否则会像"就绪（可唤醒）"那样撑出卡片、文字错位。
  activityIdle: '空闲',
  activityReady: '就绪',
  activityRemoved: '已退出',
  activityUnspawned: '未唤醒',
  activityMissing: '宿主失联',
  activityLifecycleHint: '专家是持久子代理：空闲与就绪都还能被再次唤醒，没有「已结束」这种状态。',
  legendTitle: '图例',
  legendOrchestrated: '主持人 → 专家：逐次派发；专家发言 → 汇聚网关',
  legendEgalitarian: '专家 ↔ 专家：直达互辩（超预算自动闭麦）',
  legendRedteam: '专家 → 方案：只挑毛病，不提替代方案',
  legendSynthetic: '虚线 = 系统补的骨架通道，不是真实流转',
  legendPorts: '拖节点边缘的圆点可拉出连线；右键连线可改向或删除',
  legendHide: '关闭图例（可在设置页重新打开）',
  settingsLegend: '画布图例',
  settingsLegendHint: '画布左上角的模式图例。关掉后画布更干净，随时可以在这里或图例上的叉号切换。',
  sidebarEntry: '圆桌会议',
  settingsEntryTitle: '界面入口',
  settingsSidebarEntry: '侧边栏入口',
  settingsSidebarEntryHint: '在左侧导航栏加一个「圆桌会议」入口，点开是只读的全局面板：顶部按工作区筛选，左侧列出全部会议，右侧看拓扑与发言。关掉后入口与面板一起消失（会议数据不受影响）。',
  settingsConversationTab: '会话标签页入口',
  settingsConversationTabHint: '在对话页顶部保留「圆桌会议」标签页。关掉后标签页隐藏；历史会议仍在，可从侧边栏面板查看。',
  panelAllWorkspaces: '全部工作区',
  panelRefresh: '刷新',
  panelEmpty: '暂无会议',
  panelHint: '只读面板：点击左侧会议切换右侧视图。要开会请回到对话里进行。',
  collapseSidebar: '收起会议列表',
  expandSidebar: '展开会议列表',
  panelListTitle: '会议列表',
  panelCountAria: '{n} 场会议',
  panelStatusActive: '进行中',
  panelStatusEnded: '已结束',
  panelStatusMuted: '已闭麦',
  panelMeta: '{rounds} 轮 · {experts} 位专家',
  settingsSquadTitle: '阵容预设（一次套用多位专家）',
  settingsSquadHint: '阵容只回答「谁来开会」：它保存几位专家的 key、角色与模型。它不描述「会怎么开」——没有节点、没有连线、没有流程。',
  settingsSquadAdd: '新建阵容',
  settingsSquadEmpty: '（暂无阵容预设）',
  settingsSquadName: '阵容名称',
  settingsSquadNamePlaceholder: '如「方案评审三人组」',
  settingsSquadMembers: '成员',
  settingsSquadMemberKey: '专家 key',
  settingsSquadMemberKeyPlaceholder: '如 architect',
  settingsSquadAddMember: '＋ 加一位成员',
  settingsSquadRemoveMember: '移除',
  settingsSquadSave: '保存阵容',
  settingsSquadCancel: '取消',
  settingsSquadInvalid: '阵容名称与每位成员的 key 都不能为空',
  settingsSquadLimit: '最多 {max} 个阵容，每个阵容最多 {members} 位成员',
  settingsSquadUpdated: '阵容已保存',
  settingsSquadEdit: '编辑',
  settingsSquadDelete: '删除',
  settingsSquadMemberCount: '{count} 位成员',
  manageSquadLabel: '阵容（一次加入多位专家）',
  manageSquadPlaceholder: '选择阵容…',
  manageSquadEmpty: '（设置页还没有阵容预设）',
  manageSquadAdded: '已排入 {count} 位专家，主持人下一轮加入',
  manageSquadSkipped: '（{names} 已存在，跳过）',
  settingsNav: '圆桌会议',
  settingsDefaultMode: '默认协作模式',
  settingsDefaultModeHint: '主持人统筹：一切经由主持人转达；多模型平等：专家互相直达辩论，超预算自动闭麦（选择它会弹出安全限制）。',
  settingsEgalitarianWarning: '已选择「多模型平等」：专家互相直达、无主持人中转，请务必设置足够的轮数/Token 上限，超限将自动闭麦。',
  settingsMaxRounds: '默认最大回合数',
  settingsMaxTokens: '默认发言文本估算额度',
  settingsSave: '保存',
  settingsSaved: '已保存',
  settingsLoadFailed: '读取设置失败',
  settingsSaveFailed: '保存设置失败',
  fetchFailed: '拉取会议状态失败，正在重试…',
  fetchFailedHint: '若持续失败：确认圆桌会议插件已启用，然后刷新页面；仍未恢复请把上面的错误信息贴到 issue。',
  renderFailed: '面板渲染失败（插件界面报错）',
  renderFailedHint: '上面这条报错就是原因。请连同操作步骤反馈给插件作者；切换到别的页签不受影响，控制台（F12）里有完整堆栈。',
  meetingSelect: '切换会议',
  agents: '专家',
  tasks: '分工',
  kb: '知识库',
  activity: '发言记录',
  files: '产出文件',
  kbEmpty: '该文件夹内暂无文件',
  filesEmpty: '暂无文件产出',
  noActivity: '（暂无发言）',
  editAgents: '新增 / 修改专家',
  editKb: '知识库管理',
  kbTitle: '知识库阅览',
  kbPathLabel: '路径',
  kbPathPlaceholder: '输入电脑上的文件夹路径（支持相对工作区路径）',
  kbPathRequired: '请输入知识库路径',
  kbSave: '保存并阅览',
  kbSaved: '知识库路径已保存，已记录待主持人同步',
  kbSaveFailed: '保存知识库路径失败',
  kbFiles: '文件列表',
  kbLoadHint: '输入路径并保存后，这里会显示文件夹内的文件列表',
  kbContentChanged: '已修改知识库部分内容',
  kbBrowseHint: '仅供阅览：点击文件无反应；专家需要内容时由主持人读取并转交。',
  kbNotSet: '未设置知识库路径',
  meetingDelete: '删除会议',
  meetingDeleteFailed: '删除会议失败',
  meetingDeleteConfirm: '确定删除会议「{name}」？此操作不可恢复（会议文件将被永久删除）。',
  settingsShowAll: '互通（跨对话查看会议）',
  settingsShowAllHint: '开启：查看所有对话开启的圆桌会议；关闭：仅查看当前对话开启的圆桌会议。',
  settingsShowAllOn: '开启',
  settingsShowAllOff: '关闭',
  settingsLimitsTitle: '回答限制（省 token）',
  settingsSkillTitle: 'Skill（DSH 原生能力）',
  settingsSkillDelivery: 'skill 传递方式',
  settingsSkillDeliveryRelay: '主持人中转',
  settingsSkillDeliveryDirect: '专家直接调用',
  settingsSkillDeliveryRelayHint: '主持人读取 skill 正文后按需转交专家：省 token、行为可预测。',
  settingsSkillDeliveryDirectHint: '专家自己用 skill 工具加载：更自主，但每个专家都会各自读取一遍。',
  skillsTitle: '已选 skill',
  skillsEmpty: '本次会议未选 skill',
  skillsDeliveryRelay: '传递方式：主持人中转',
  skillsDeliveryDirect: '传递方式：专家直接调用',
  settingsPanelsTitle: '右栏面板显示',
  settingsPanelsHint: '点亮的圆圈 = 在「圆桌会议」页右栏显示该面板；暗掉的即隐藏（保存后立即生效）。',
  panelOn: '显示',
  panelOff: '隐藏',
  settingsExpertMaxTokens: '专家每轮输出上限（token）',
  settingsExpertMaxTokensHint: '每次专家调用模型的输出 token 上限（max_tokens）；0 = 不限制（用模型默认）。',
  settingsExpertMaxOpinions: '专家每轮最多意见数',
  settingsExpertMaxOpinionsHint: '每轮最多提出的意见条数（提示词约束）；0 = 不限制。',
  pendingBadge: '{n} 条操作待下一轮生效',
  manageTitle: '专家管理',
  managePendingNote: '以下操作已记录，主持人将在下一轮对话中逐条执行；执行失败会保留记录。',
  manageExisting: '现有专家',
  manageRemove: '删除',
  manageRemoveConfirm: '确定删除专家「{name}」？会议状态将在主持人下一轮执行时更新。',
  manageRemovedSoon: '已记录：专家 {name} 将在下一轮移除',
  manageQueueFailed: '记录操作失败',
  managePendingRemove: '待移除',
  managePendingAdd: '待生效',
  managePendingAddRole: '新增专家 · 待主持人拉入',
  manageAddTitle: '新增专家',
  manageName: '名称',
  manageNamePlaceholder: '如 researcher（唯一标识）',
  manageNameRequired: '请输入专家名称',
  manageNameTaken: '专家 {name} 已存在',
  manageRole: '角色',
  manageRolePlaceholder: '如 安全审查',
  manageModel: '模型',
  manageModelInherit: '（继承主持人默认）',
  manageAddBtn: '加入队列',
  manageAddedSoon: '已记录：专家 {name} 将在下一轮加入',
  manageEffectiveHint: '改动将在主持人下一轮对话中正式起效（UI 会先行标记状态）。',
  manageClose: '关闭',
  manageNoExperts: '暂无专家，可通过下方表单新增',
  reviewTitle: '针锋相对 · 方案评审',
  reviewQuestion: '用户提出的问题',
  reviewPlan: '主持人提供的方案与说明',
  reviewViewpoints: '专家挑刺观点',
  reviewEmpty: '（暂无观点，评审还在进行中）',
  reviewSupport: '支持（认定为缺陷）',
  reviewSupported: '已认定',
  reviewSupportedToast: '已认定该缺陷，将进入后续方案修改',
  reviewEndorsed: '已认定为缺陷',
  reviewEndorseFailed: '标记失败',
  reviewHint: '点击「支持」= 认定该缺陷真实存在，将进入后续方案修改。',
  reviewClose: '关闭',
  reviewBadge: '针锋相对',
  reviewOpen: '打开评审',
  reviewPanelTitle: '分针记录',
  reviewPanelEmpty: '暂无评审记录',
  reviewStatusReady: '已就绪',
  reviewStatusReviewing: '评审中',
  reviewStatusDone: '已完成',
  reviewEndorsedCount: '已认定',
  reviewPending: '待审/未表态',
  reviewRejected: '已驳回',
  reviewReject: '驳回',
  reviewRejectedDone: '已驳回',
  reviewRejectedToast: '已驳回该观点（审阅后否定）',
  reviewPendingToast: '已取消标记',
  reviewRejectReasonPrompt: '驳回需填写理由（必填，将计入评审记录）：',
  reviewRejectReasonPlaceholder: '例如：该缺陷基于误解，方案已覆盖此场景…',
  reviewRejectReasonRequired: '请填写驳回理由后再确认',
  reviewRejectConfirm: '确认驳回',
  reviewRejectCancel: '取消',
  reviewEvidenceRepro: '可复现步骤',
  reviewEvidenceArgument: '论证链',
  reviewPassBadge: '第 {pass}/{max} 轮评审',
  reviewImpactTitle: '影响概览',
  reviewImpactThresholdHint: '已认定缺陷较多，建议据此重新协商方案后再修订。',
  reviewImpactOk: '已认定缺陷已记录，可按此修订方案。',
  reviewExportHint: '导出完整评审记录（Markdown）请在对话中让主持人调用导出。',
  feedbackTitle: '用户反馈',
  feedbackEnabled: '会议结束后询问轻量反馈',
  feedbackEnabledHint: '开启：会议结束（评审关闭）后弹一次 1 键有用度询问；可随时在此关闭。',
  feedbackPrivacyNote: '隐私边界：仅记录协作模式、专家 provider/模型、轮数/Token 用量、时间戳与可选一句说明；绝不记录对话内容。文件为工作区级 feedback.jsonl（建议加入 .gitignore），可一键清空。',
  feedbackListEmpty: '（暂无已收集的反馈）',
  feedbackListTitle: '已收集的反馈',
  feedbackClear: '清空全部反馈',
  feedbackCleared: '已清空反馈',
  feedbackLoadFailed: '读取反馈失败',
  feedbackEntryMeta: '{date} · {mode} · {providers} · {rounds} 轮 / {tokens} token · {rating}',
  feedbackAskTitle: '这场会议对你有帮助吗？（1 键，匿名，可在设置里关闭）',
  feedbackAskGood: '有帮助',
  feedbackAskMeh: '一般',
  feedbackAskBad: '没帮助',
  feedbackAskNotePlaceholder: '最卡的点是什么？（可选）',
  feedbackAskSkip: '跳过',
  feedbackAskSubmitted: '谢谢反馈！可随时在设置 → 圆桌会议 → 用户反馈中关闭或清空。',
  feedbackAskFailed: '反馈提交失败',
  settingsPresetsTitle: '角色预设',
  settingsPresetsHint: '自己建几个常用角色，之后在会议的「专家管理」里选中即可自动填好角色说明与模型，不必每次手打。预设是全局偏好，改动不会影响已经创建的会议；插件不预置任何内置角色。',
  settingsPresetsEmpty: '还没有预设。填下面两个必填项就能建第一条。',
  settingsPresetName: '预设名称',
  settingsPresetNamePlaceholder: '例：安全审查',
  settingsPresetRole: '角色说明',
  settingsPresetRolePlaceholder: '例：从安全视角挑毛病，只报可利用的风险与复现路径',
  settingsPresetModel: '模型（可空 = 继承主持人）',
  settingsPresetAdd: '新建预设',
  settingsPresetEdit: '编辑',
  settingsPresetSave: '保存预设',
  settingsPresetCancel: '取消',
  settingsPresetDelete: '删除',
  settingsPresetInvalid: '预设名称与角色说明都不能为空',
  settingsPresetLimit: '预设数量已达上限（{max} 条），请先删除不用的',
  settingsPresetUpdated: '预设已更新',
  managePresetLabel: '角色预设',
  managePresetPlaceholder: '选择预设自动填充',
  managePresetEmpty: '还没有预设：去「设置 → 圆桌会议 → 角色预设」新建一个。',
  settingsSetupEntry: '在左侧显示「会议设置」',
  settingsSetupEntryHint: '控制左侧导航栏的「会议设置」入口：其中包含待确认草案、最近一次已确认设置，以及圆桌会议的基础设置。全局浮层不受这个开关影响。',
  setupSidebarEntry: '会议设置',
  setupPendingBadge: '待确认',
  setupPendingCount: '{n} 个待确认',
  setupPanelHint: '这里显示待确认草案与最近一次已确认设置（阵容与目标只读，要改请用「仍需修改」）；下方可直接调整圆桌基础设置。',
  setupPanelSettingsTitle: '圆桌会议设置',
  setupPanelSettingsHint: '与设置页「圆桌会议」相同的基础设置，可在这里直接调整；修改后点下方「保存设置」生效。',
  setupEmptyPanel: '暂无待确认草案，也没有最近确认的设置。',
  setupLoading: '正在读取会议设置…',
  setupLoadFailed: '读取待确认草案失败',
  setupUnnamed: '未命名会议',
  setupEyebrow: '圆桌会议',
  setupCardTitle: '会议设置确认',
  setupRecentTitle: '最近确认的设置',
  setupCardSubtitle: '左栏可改基础参数与高级开关；中栏阵容与资料、右栏目标只读。确认后才会创建会议。',
  setupConfirmedAt: '确认于 {time}',
  setupMinimize: '最小化（稍后可从侧边栏重新打开）',
  setupLeftTitle: '会议参数与高级设置',
  setupMiddleTitle: '参会阵容与资料（只读）',
  setupRightTitle: '会议内容与目标（只读）',
  setupName: '会议名称',
  setupNameRequired: '会议名称不能为空',
  setupMode: '协作模式',
  setupMaxRounds: '回合上限',
  setupMaxRoundsHint: '每次发言/消息/代理思考计 1 回合，超限闭麦。',
  setupMaxTokens: '发言文本估算额度',
  setupMaxTokensHint: '只估算已记录发言的文本 token，不是真实账单。',
  setupKbPath: '知识库路径',
  setupKbPathPlaceholder: '可留空；相对路径按工作区解析',
  setupKbPathHint: '仅本场使用；读取限额等高级开关可再配置。',
  setupSkills: '选中 skill',
  setupNoSkills: '本机当前没有可选 skill。',
  setupSkillDelivery: 'skill 传递方式',
  setupSkillRelay: 'relay（主持人中转，省 token）',
  setupSkillDirect: 'direct（专家自行调用）',
  setupAdvanced: '高级设置',
  setupAdvancedHint: '这些开关只影响本场会议；点“保存为默认”才会写入主要设置。',
  setupAdvancedTools: '工具库',
  setupAdvancedToolsHint: '允许主持人与专家调用工具库中的适配器工具。',
  setupToolsSelectedCount: '已选 {n} 个工具',
  setupToolsConfigLater: '工具选择配置将在工具库模块中提供。',
  setupAdvancedKbGuard: '知识库读取限额与信任文件夹',
  setupAdvancedKbGuardHint: '超过小文件阈值且不在信任文件夹内的读取会按文件次数计数。',
  setupKbGuardSmallFile: '小文件阈值（MiB）',
  setupKbGuardDefaultLimit: '每个受限文件上限（次）',
  setupKbGuardTrusted: '信任文件夹（相对知识库路径，逗号分隔）',
  setupKbGuardTrustedPlaceholder: '例如 notes, reference/stable',
  setupKbGuardTrustedHint: '文件夹内文件读取不计次（递归生效）。',
  setupAdvancedDirectionGate: '方向决策开关',
  setupAdvancedDirectionGateHint: '关闭后，方向类请示会被拒绝，主持人需在目标与预算内自行推进；强制人工审批不受影响。',
  setupAdvancedPrompts: '提示词片段与回答格式',
  setupAdvancedPromptsHint: '自定义专家/红队提示词片段与回答格式；安全红线基线不可取消。',
  setupPromptsConfigLater: '可在「主要设置 → 专家提示词与回答格式」管理片段库；本场可直接勾选片段与格式。',
  setupPromptSummaryDefault: '官方默认片段 + 标准回答格式',
  setupPromptSummaryCustom: '{format} · 已选 {fragments} 个片段',
  setupAdvancedRouting: '路由偏好',
  setupAdvancedRoutingHint: '开启后，主持人会参考主要设置里的路由规则为专家选模型。',
  setupAdvancedRedteamStyle: '红队评审风格',
  setupAdvancedRedteamStyleHint: '只在针锋相对（redteam）模式生效。',
  setupRedteamObjective: '客观陈述',
  setupRedteamEmotional: '情绪化',
  setupRedteamEmotionalReminder: '可在自定义提示词中补充你希望的情绪表达。',
  setupAdvancedKbReminder: '知识库整理提醒',
  setupAdvancedKbReminderHint: '知识库没有索引时在卡片中给出非阻断提醒。',
  setupAdvancedFeedback: '反馈收集',
  setupAdvancedFeedbackHint: '会议结束后询问一次匿名反馈。',
  setupRosterLabel: '专家阵容（{n} 位）',
  setupExpertsEmpty: '暂无专家；请用「仍需修改」告诉主持人补充。',
  setupRoleUnset: '（未填角色）',
  setupInheritModel: '继承主持人',
  setupAutoPrompt: '自动（总纲 + 角色）',
  setupExpertModel: '模型',
  setupExpertPrompt: '提示词',
  setupExpertTools: '工具',
  setupExpertPrompts: '提示词启用',
  setupOn: '开',
  setupOff: '关',
  setupKbNone: '（未设置）',
  setupKbReminderTitle: '知识库还没有索引',
  setupKbReminderBody: '建议整理 AI-INDEX.md（或 INDEX.md / index.json）。未整理也可以照常使用，不阻断会议。',
  setupKbReminderLater: '可复制整理模板，或让插件扫描生成 AI-INDEX.md 草稿（不调用 LLM，零 token）。',
  kbIndexGenerate: '生成索引草稿',
  kbIndexRegenerate: '重新生成',
  kbIndexCopyTemplate: '复制整理模板',
  kbIndexCopied: '已复制整理模板',
  kbIndexCopyFailed: '复制失败，请手动复制模板',
  kbIndexRegenArm: '检测到已有索引文件。重新生成将新增/覆盖 AI-INDEX.md（其他资料不动），继续？',
  kbIndexContinue: '继续',
  kbIndexCancel: '取消',
  kbIndexPreviewTitle: '索引草稿预览',
  kbIndexPreviewHint: '共 {count} 个文件；确认后只写入/覆盖 {file}，不改动其他资料。',
  kbIndexExisting: '检测到的已有索引：{files}',
  kbIndexConfirmWrite: '确认写入',
  kbIndexWriteDone: '已生成 {file}',
  kbIndexWriteFailed: '生成索引草稿失败',
  kbIndexTruncatedNote: '文件数达到扫描上限，草稿只列出前 {count} 个文件。',
  setupSelectedTools: '已选工具',
  setupToolsNone: '未选择工具',
  setupPromptPlan: '提示词方案',
  setupChanges: '本次变更',
  setupChangesNone: '本次未标注',
  setupGoal: '议题 / 目标',
  setupGoalPlaceholder: '（未提供目标）',
  setupGoalRequired: '议题/目标不能为空；请用「仍需修改」告诉主持人补充。',
  setupRevise: '仍需修改',
  setupRevisePlaceholder: '写清要改什么（例：把 reviewer 换成 zai-coding-cn/glm-5.2、预算降到 5 轮、加上 skill pdf-fill）',
  setupReviseHint: '提交后主持人会更新草案并再次弹出新卡；确认前不会创建会议。',
  setupReviseSubmit: '提交修改意见',
  setupReviseNoteRequired: '请填写修改意见。',
  setupBack: '返回',
  setupConfirm: '确定开始',
  setupSubmitting: '正在提交…',
  setupSubmitted: '已提交，等待主持人继续。',
  setupSaveDefaults: '保存为默认',
  setupSavedDefaults: '已保存为默认设置。',
  setupCancelSetup: '取消本次设置',
  setupCancelConfirmed: '确认取消',
  setupBudgetInvalid: '回合数至少为 1，文本估算额度至少为 1000。',
  setupInheritSharedTools: '继承共享工具',
  setupPerExpertTools: '逐专家工具覆盖',
  setupToolsEmpty: '工具库为空。请先到「设置 → 圆桌会议 → 工具库」添加工具。',
  setupToolsPickHint: '勾选本场可用的工具；未勾选的工具调用会被拒绝。',
  setupToolRiskNetwork: '网络',
  setupToolRiskWrite: '写入',
  setupToolRiskDestructive: '破坏性',
  setupToolRiskRead: '只读',
  toolsTitle: '工具库',
  toolsHint: '自定义适配器工具（manifest + 脚本）；不接 MCP。每个工具一个文件夹，由插件通过子进程 JSON 协议调用。',
  toolsRefresh: '刷新',
  toolsNew: '新建工具',
  toolsLoading: '正在读取工具库…',
  toolsEmpty: '还没有工具。可以新建，或把「对接其他工具」里的提示词交给另一个 AI/插件生成适配器后导入。',
  toolsLoadFailed: '读取工具库失败',
  toolsSelectHint: '选择左侧工具查看详情；或点“新建工具”。',
  toolsManifest: 'manifest.json',
  toolsManifestInvalid: 'manifest 不是合法 JSON',
  toolsScriptName: '脚本相对路径',
  toolsScriptHint: '脚本保存到工具文件夹内的相对路径；command 里应引用它（默认 node adapter.mjs）。',
  toolsScript: '适配器脚本',
  toolsReadme: 'README（可选）',
  toolsDescription: '介绍',
  toolsInterface: '接口摘要',
  toolsCommand: '运行入口',
  toolsPath: '工具目录',
  toolsParameters: '参数 Schema',
  toolsRisk: '风险等级',
  toolsRiskRead: '只读',
  toolsRiskNetwork: '网络',
  toolsRiskWrite: '写入',
  toolsRiskDestructive: '破坏性',
  toolsStatusDraft: '草稿',
  toolsStatusVerified: '已验证',
  toolsStatusInvalid: '失效',
  toolsLastVerified: '最后验证',
  toolsSave: '保存',
  toolsSaving: '正在保存…',
  toolsSaved: '已保存（状态：草稿；请重新验证）',
  toolsSaveFailed: '保存失败',
  toolsDelete: '删除',
  toolsDeleteConfirm: '确认删除',
  toolsDeleteFailed: '删除失败',
  toolsDeleted: '已删除',
  toolsCancel: '取消',
  toolsVerify: '验证',
  toolsVerifyConfirmTitle: '验证将实际运行适配器，可能产生外部副作用；确认继续？',
  toolsVerifyArgs: '测试参数（JSON）',
  toolsVerifyArgsInvalid: '测试参数必须是 JSON 对象',
  toolsVerifyConfirm: '确认运行',
  toolsVerifyDone: '验证通过（{ms} ms）',
  toolsVerifyResult: '返回结果',
  toolsVerifyFailed: '验证失败',
  toolsDefault: '默认带入会议',
  toolsDefaultHint: '标记后，新会议的设置卡会默认勾选这些工具；单场卡仍可修改。',
  toolsDefaultSaved: '默认工具已更新',
  toolsDefaultFailed: '更新默认工具失败',
  toolsDefaultSaveFirst: '保存工具后才能设为默认。',
  toolsErrorDetail: '错误详情',
  toolsIntegrationTitle: '对接其他工具',
  toolsIntegrationHint: '把下面的提示词复制给另一个 AI/插件，并附上目标接口说明；它会生成同格式的 manifest + 适配器脚本，保存进同一个工具文件夹。完整协议见 docs/TOOL-ADAPTER-SPEC.md。',
  toolsCopyPrompt: '复制对接提示词',
  toolsPromptCopied: '已复制',
  toolsOpen: '打开工具库',
  toolsQuickHint: '配置自定义工具；首次调用/高风险调用会请求确认。',
  toolsClose: '关闭工具库',
  promptsTitle: '专家提示词与回答格式',
  promptsHint: '官方片段只读；首次修改会自动生成你的用户副本，可随时一键恢复初始。不可取消的协议基线始终保留。',
  promptsAnswerFormat: '回答格式',
  promptsFormatStandard: '标准',
  promptsFormatConcise: '精简',
  promptsFormatEvidence: '证据加强',
  promptsFormatCustom: '自定义',
  promptsCustomFormat: '自定义回答格式补充',
  promptsCustomFormatPlaceholder: '例如：先给一句结论，再按风险/成本/改动量三点列出依据；仍须保留报告信封与 [核心产出]。',
  promptsTarget: '适用对象',
  promptsTargetShared: '共用（所有专家）',
  promptsTargetExpert: '指定专家',
  promptsTargetHint: '选“指定专家”可给某位专家单独勾选片段；留空或点“继承公共片段”则沿用共用选择。',
  promptsExpertKeyPlaceholder: '专家 key，如 reviewer',
  promptsInheritShared: '继承公共片段',
  promptsOwnOverride: '已单独覆盖',
  promptsFragments: '提示词片段',
  promptsFragmentsHint: '左侧小圆圈点选本场启用的片段，右侧查看说明与正文。红队片段只在红队模式生效；会议总纲片段只作用于总纲。',
  promptsNew: '新建片段',
  promptsLoading: '正在读取提示词库…',
  promptsSelectHint: '选择左侧片段查看说明与正文；或点“新建片段”。',
  promptsName: '名称',
  promptsCategory: '类别',
  promptsDescription: '说明',
  promptsAppliesTo: '适用范围',
  promptsAppliesToPlaceholder: 'all / redteam / 专家 key',
  promptsOrder: '排序',
  promptsDefaultOn: '默认启用',
  promptsBody: '正文（Markdown）',
  promptsEditorNew: '新建提示词片段',
  promptsEditorEdit: '编辑提示词片段',
  promptsOfficialReadonlyHint: '官方文件不会被改写；保存官方片段的修改时会自动创建用户副本。',
  promptsSave: '保存片段',
  promptsSaving: '正在保存…',
  promptsSaved: '片段已保存',
  promptsSaveFailed: '保存片段失败',
  promptsCancel: '取消',
  promptsNameRequired: '请填写片段名称。',
  promptsBodyRequired: '请填写片段正文。',
  promptsEdit: '编辑',
  promptsDelete: '删除',
  promptsDeleteConfirm: '确认删除',
  promptsDeleted: '片段已删除',
  promptsDeleteFailed: '删除片段失败',
  promptsRestore: '恢复初始',
  promptsRestored: '已恢复官方初始版本',
  promptsRestoreFailed: '恢复初始失败',
  promptsLoadFailed: '读取提示词库失败',
  promptsUser: '用户',
  promptsOfficial: '官方',
  promptsOverride: '用户副本',
  promptsRedteamStyle: '红队评审风格',
  promptsRedteamStyleHint: '只在针锋相对（redteam）模式生效；默认客观陈述。',
  promptsRedteamObjective: '客观陈述',
  promptsRedteamEmotional: '情绪化',
  promptsRedteamEmotionalReminder: '可在自定义提示词中补充你希望的情绪表达；仍不得人身攻击或编造。',
  promptsPreview: '合成预览',
  promptsPreviewHint: '按固定顺序展示本场生效内容：协议基线 → 公共片段 → 专家专属片段 → 总纲片段 → 回答格式 → 红队风格。',
  promptsPreviewModeNormal: '普通会议',
  promptsPreviewModeRedteam: '红队会议',
  promptsSelectionsSaveHint: '片段勾选、回答格式与红队风格改动需点击页面底部“保存”生效；片段正文的创建/编辑/恢复会立即落盘。',
  promptsPreviewFailed: '生成合成预览失败',
  promptsCategoryPersona: '专家 persona',
  promptsCategoryCharter: '会议总纲',
  promptsCategoryRedteam: '红队',
  routingTitle: '任务分配偏好（给主持人）',
  routingHint: '给主持人的预写设定：什么任务特征 → 希望用哪个宿主模型路由。规则只是建议，主持人在创建专家或会议中切换模型时参考；插件不管理端口、base URL 或密钥。',
  routingEmpty: '（暂无路由偏好规则）',
  routingAdd: '新建规则',
  routingTag: '属性标签',
  routingTagPlaceholder: '如「重复高消耗」',
  routingDescription: '解释说明（何时启用）',
  routingDescriptionPlaceholder: '如「重复高消耗 + 无异议 + 不需要创新思考」',
  routingModel: '希望专家模型路由',
  routingEffort: '推理强度（可选）',
  routingEffortPlaceholder: '留空 = 模型默认，如 high / medium / low',
  routingEnabled: '启用',
  routingEdit: '编辑',
  routingDelete: '删除',
  routingSave: '保存规则',
  routingCancel: '取消',
  routingInvalid: '属性标签、解释说明、provider 与 model 都不能为空',
  routingLimit: '最多 {max} 条路由规则',
  routingTruncated: '当前启用规则渲染后已超出主持人提示预算（{max} 字符），超出的 {omitted} 条会被截断；请精简或停用部分规则。',
  routingSaveHint: '新增、编辑、启停或删除规则后会立即保存；新会议需在设置卡的高级区开启「路由偏好」才会把规则注入主持人提示。',
  routingSaved: '规则已保存',
  routingSaveFailed: '规则保存失败',
  setupPerExpertPrompts: '逐专家提示词覆盖',
  setupInheritSharedPrompts: '继承共用提示词',
  setupExpertPromptOverride: '覆盖本场选择',
}

export const en: Record<RoundTableKey, string> = {
  tab: 'RoundTable',
  empty: 'No round-table meeting in this workspace yet',
  emptyHint: 'Go back to chat and say "start a round-table meeting to discuss…" — the captain will assemble a team of experts right here. Past meetings stay in this tab and can be switched back to anytime.',
  modeOrchestrated: 'Orchestrated',
  modeEgalitarian: 'Egalitarian',
  modeRedteam: 'Adversarial review',
  round: 'Round',
  roundsBudget: 'Turns',
  tokensBudget: 'Text estimate',
  pendingDecision: 'Awaiting human decision',
  pendingDecisionOptions: 'Options',
  ledgerTag: 'Decision ledger',
  ledgerOpen: '{n} claim(s) with no verdict',
  ledgerDecided: 'settled {a}/{t}',
  logKindThinking: 'Service Layer',
  logKindRetrieval: 'KB',
  logShowPath: 'Show thinking',
  logHidePath: 'Collapse',
  logPathReasoning: 'Reasoning',
  logPathStatus: 'State at the time',
  logPathNext: 'Suggested next step',
  logPathUnavailable: 'This utterance comes from an older snapshot and its full text was not kept; the export has it.',
  ledgerPanelTitle: 'Decision ledger',
  ledgerPanelEmpty: 'No claims yet. Every [核心产出] bullet lands here automatically.',
  ledgerMore: '{n} more undecided — see the meeting export for the full ledger.',
  ledgerAllDone: 'Every claim has a verdict.',
  claimKindProposal: 'Proposal',
  claimKindRisk: 'Risk',
  claimKindQuestion: 'Question',
  gatewayDigest: 'Aggregation gateway · structured digest',
  noDigest: '(no contributions yet)',
  edgeSetForward: 'Set forward',
  edgeSetBidirectional: 'Set bidirectional',
  edgeRemove: 'Remove edge',
  activityRunning: 'working',
  // The canvas node is only 68px wide: keep these short enough not to wrap.
  // The full semantics live in the activityLifecycleHint tooltip.
  activityIdle: 'idle',
  activityReady: 'ready',
  activityRemoved: 'removed',
  activityUnspawned: 'unspawned',
  activityMissing: 'orphaned',
  activityLifecycleHint: 'Experts are durable subagents: idle and ready nodes can both be woken again — there is no "finished" state.',
  legendTitle: 'Legend',
  legendOrchestrated: 'Captain → expert: dispatched one by one; contributions → gateway',
  legendEgalitarian: 'Expert ↔ expert: direct debate (auto-muted once the budget runs out)',
  legendRedteam: 'Expert → plan: flaws only, no alternative proposals',
  legendSynthetic: 'Dashed = skeleton channels added by the system, not real traffic',
  legendPorts: 'Drag a dot on a node rim to wire an edge; right-click an edge to redirect or delete it',
  legendHide: 'Hide the legend (turn it back on in settings)',
  settingsLegend: 'Canvas legend',
  settingsLegendHint: 'The mode legend in the canvas top-left corner. Hide it to keep the canvas clean; toggle it here or with the × on the legend itself.',
  sidebarEntry: 'RoundTable',
  settingsEntryTitle: 'UI entries',
  settingsSidebarEntry: 'Sidebar entry',
  settingsSidebarEntryHint: 'Adds a 「RoundTable」 entry to the left navigation. It opens a read-only global panel: filter by workspace at the top, every meeting on the left, topology and contributions on the right. Turning it off removes the entry and the panel (no meeting data is touched).',
  settingsConversationTab: 'Conversation tab entry',
  settingsConversationTabHint: 'Keeps the 「RoundTable」 tab in the conversation header. Turning it off hides the tab; past meetings stay and remain reachable from the sidebar panel.',
  panelAllWorkspaces: 'All workspaces',
  panelRefresh: 'Refresh',
  panelEmpty: 'No meetings yet',
  panelHint: 'Read-only panel: click a meeting on the left to switch the right-hand view. To start a meeting, go back to the conversation.',
  collapseSidebar: 'Collapse meeting list',
  expandSidebar: 'Expand meeting list',
  panelListTitle: 'Meetings',
  panelCountAria: '{n} meetings',
  panelStatusActive: 'Active',
  panelStatusEnded: 'Ended',
  panelStatusMuted: 'Muted',
  panelMeta: '{rounds} rounds · {experts} experts',
  settingsSquadTitle: 'Squad presets (fill several experts at once)',
  settingsSquadHint: 'A squad only answers "who joins": it stores the key, role and model of several experts. It says nothing about how the meeting runs — no nodes, no edges, no flow.',
  settingsSquadAdd: 'New squad',
  settingsSquadEmpty: '(no squads yet)',
  settingsSquadName: 'Squad name',
  settingsSquadNamePlaceholder: 'e.g. "three-reviewer panel"',
  settingsSquadMembers: 'Members',
  settingsSquadMemberKey: 'Expert key',
  settingsSquadMemberKeyPlaceholder: 'e.g. architect',
  settingsSquadAddMember: '+ Add a member',
  settingsSquadRemoveMember: 'Remove',
  settingsSquadSave: 'Save squad',
  settingsSquadCancel: 'Cancel',
  settingsSquadInvalid: 'The squad name and every member key are required',
  settingsSquadLimit: 'Up to {max} squads, {members} members each',
  settingsSquadUpdated: 'Squad saved',
  settingsSquadEdit: 'Edit',
  settingsSquadDelete: 'Delete',
  settingsSquadMemberCount: '{count} member(s)',
  manageSquadLabel: 'Squad (add several experts at once)',
  manageSquadPlaceholder: 'Pick a squad…',
  manageSquadEmpty: '(no squads in settings yet)',
  manageSquadAdded: 'Queued {count} expert(s); the captain adds them next round',
  manageSquadSkipped: '({names} already exist — skipped)',
  settingsNav: 'RoundTable',
  settingsDefaultMode: 'Default collaboration mode',
  settingsDefaultModeHint: 'Orchestrated: the captain relays everything. Egalitarian: experts debate each other directly and the budget mutes the meeting when exceeded (a warning asks for safety limits).',
  settingsEgalitarianWarning: 'Egalitarian selected: experts talk to each other directly with no captain relay — set generous round/token caps; exceeding them mutes the meeting.',
  settingsMaxRounds: 'Default max turns',
  settingsMaxTokens: 'Default spoken-text token quota',
  settingsSave: 'Save',
  settingsSaved: 'Saved',
  settingsLoadFailed: 'Failed to load preferences',
  settingsSaveFailed: 'Failed to save preferences',
  fetchFailed: 'Failed to fetch meeting state, retrying…',
  fetchFailedHint: 'If this keeps happening: check that the RoundTable plugin is enabled, then reload the page; otherwise paste the error above into an issue.',
  renderFailed: 'Panel failed to render (plugin UI error)',
  renderFailedHint: 'The error above is the cause. Please report it with the steps you took; switching to another tab still works, and the console (F12) holds the full stack.',
  meetingSelect: 'Switch meeting',
  agents: 'Agents',
  tasks: 'Tasks',
  kb: 'Knowledge base',
  activity: 'Activity',
  files: 'Files',
  kbEmpty: 'No files in this folder yet',
  filesEmpty: 'No file outputs yet',
  noActivity: '(no contributions yet)',
  editAgents: 'Add or edit agents',
  editKb: 'Manage knowledge base',
  kbTitle: 'Knowledge base (browse)',
  kbPathLabel: 'Path',
  kbPathPlaceholder: 'A folder on this computer (relative paths resolve against the workspace)',
  kbPathRequired: 'Please enter a knowledge-base path',
  kbSave: 'Save & browse',
  kbSaved: 'Knowledge-base path saved; change recorded for the captain',
  kbSaveFailed: 'Failed to save the knowledge-base path',
  kbFiles: 'Files',
  kbLoadHint: 'Enter a path and save to see the file list here',
  kbContentChanged: 'I have changed some knowledge-base content',
  kbBrowseHint: 'Browse-only: clicking a file does nothing; the captain reads and relays content to experts when needed.',
  kbNotSet: 'No knowledge-base path set',
  meetingDelete: 'Delete meeting',
  meetingDeleteFailed: 'Failed to delete meeting',
  meetingDeleteConfirm: 'Delete meeting "{name}"? This cannot be undone (the meeting files will be permanently removed).',
  settingsShowAll: 'Show meetings across conversations',
  settingsShowAllHint: 'On: show every round-table meeting. Off: only meetings started by this conversation.',
  settingsShowAllOn: 'On',
  settingsShowAllOff: 'Off',
  settingsLimitsTitle: 'Answer limits (save tokens)',
  settingsSkillTitle: 'Skills (DSH native)',
  settingsSkillDelivery: 'Skill delivery',
  settingsSkillDeliveryRelay: 'Captain relays',
  settingsSkillDeliveryDirect: "Experts load it themselves",
  settingsSkillDeliveryRelayHint: 'The captain reads the skill and relays what matters: fewer tokens, predictable behaviour.',
  settingsSkillDeliveryDirectHint: 'Each expert loads the skill itself with the skill tool: more autonomy, but every expert reads it separately.',
  skillsTitle: 'Selected skills',
  skillsEmpty: 'No skill selected for this meeting',
  skillsDeliveryRelay: 'Delivery: captain relays',
  skillsDeliveryDirect: 'Delivery: experts load themselves',
  settingsPanelsTitle: 'Right column panels',
  settingsPanelsHint: 'A lit circle shows that panel in the RoundTable tab; dimmed panels are hidden (takes effect after saving).',
  panelOn: 'shown',
  panelOff: 'hidden',
  settingsExpertMaxTokens: 'Expert output cap per round (tokens)',
  settingsExpertMaxTokensHint: 'max_tokens per expert model request; 0 = unlimited (provider default).',
  settingsExpertMaxOpinions: 'Max opinions per expert round',
  settingsExpertMaxOpinionsHint: 'Opinion count cap per round (prompt constraint); 0 = unlimited.',
  pendingBadge: '{n} pending action(s), effective next round',
  manageTitle: 'Expert management',
  managePendingNote: 'The actions below are recorded; the captain executes them one by one next round. Failed actions stay recorded.',
  manageExisting: 'Existing experts',
  manageRemove: 'Remove',
  manageRemoveConfirm: 'Remove expert "{name}"? The meeting state updates when the captain executes it next round.',
  manageRemovedSoon: 'Recorded: expert {name} will be removed next round',
  manageQueueFailed: 'Failed to record the action',
  managePendingRemove: 'pending removal',
  managePendingAdd: 'pending join',
  managePendingAddRole: 'New expert · waiting for the captain',
  manageAddTitle: 'Add expert',
  manageName: 'Name',
  manageNamePlaceholder: 'e.g. researcher (unique key)',
  manageNameRequired: 'Please enter an expert name',
  manageNameTaken: 'Expert {name} already exists',
  manageRole: 'Role',
  manageRolePlaceholder: 'e.g. security reviewer',
  manageModel: 'Model',
  manageModelInherit: '(inherit captain default)',
  manageAddBtn: 'Queue',
  manageAddedSoon: 'Recorded: expert {name} will join next round',
  manageEffectiveHint: 'Changes take effect when the captain acts in the next round (the UI marks pending states right away).',
  manageClose: 'Close',
  manageNoExperts: 'No experts yet — add one with the form below',
  reviewTitle: '针锋相对 · plan review',
  reviewQuestion: 'User\'s question',
  reviewPlan: 'Plan & explanation',
  reviewViewpoints: 'Expert objections',
  reviewEmpty: '(no objections yet, review in progress)',
  reviewSupport: 'Support (real flaw)',
  reviewSupported: 'Endorsed',
  reviewSupportedToast: 'Endorsed as a real flaw; it will feed the plan revision',
  reviewEndorsed: 'endorsed flaw',
  reviewEndorseFailed: 'Endorse failed',
  reviewHint: 'Click "Support" to confirm a real flaw — it feeds the next plan revision.',
  reviewClose: 'Close',
  reviewBadge: 'Adversarial review',
  reviewOpen: 'Open review',
  reviewPanelTitle: 'Review log',
  reviewPanelEmpty: 'No review records yet',
  reviewStatusReady: 'ready',
  reviewStatusReviewing: 'reviewing',
  reviewStatusDone: 'done',
  reviewEndorsedCount: 'endorsed',
  reviewPending: 'unreviewed',
  reviewRejected: 'rejected',
  reviewReject: 'Reject',
  reviewRejectedDone: 'Rejected',
  reviewRejectedToast: 'Rejected after review; it will not feed the plan revision',
  reviewPendingToast: 'Marking cleared',
  reviewRejectReasonPrompt: 'Rejecting requires a reason (required, kept in the review record):',
  reviewRejectReasonPlaceholder: 'e.g. this flaw is based on a misunderstanding; the plan already covers it…',
  reviewRejectReasonRequired: 'Please enter a reject reason before confirming',
  reviewRejectConfirm: 'Confirm reject',
  reviewRejectCancel: 'Cancel',
  reviewEvidenceRepro: 'Reproduction steps',
  reviewEvidenceArgument: 'Argument chain',
  reviewPassBadge: 'Review pass {pass}/{max}',
  reviewImpactTitle: 'Impact overview',
  reviewImpactThresholdHint: 'Several flaws were endorsed — consider renegotiating the plan before revising.',
  reviewImpactOk: 'Endorsed flaws are recorded; revise the plan accordingly.',
  reviewExportHint: 'To export the full review record (Markdown), ask the captain to export it in the conversation.',
  feedbackTitle: 'User feedback',
  feedbackEnabled: 'Ask for lightweight feedback when a meeting ends',
  feedbackEnabledHint: 'On: shows one 1-tap usefulness question after a meeting/review closes; turn it off here anytime.',
  feedbackPrivacyNote: 'Privacy: only the collaboration mode, expert provider/model, round/token usage, timestamp and an optional one-line note are recorded — never conversation content. Stored in the workspace-level feedback.jsonl (consider .gitignore); can be wiped with one click.',
  feedbackListEmpty: '(no feedback collected yet)',
  feedbackListTitle: 'Collected feedback',
  feedbackClear: 'Clear all feedback',
  feedbackCleared: 'Feedback cleared',
  feedbackLoadFailed: 'Failed to load feedback',
  feedbackEntryMeta: '{date} · {mode} · {providers} · {rounds} rounds / {tokens} tokens · {rating}',
  feedbackAskTitle: 'Was this meeting useful? (1 tap, anonymous, disable in settings)',
  feedbackAskGood: 'Useful',
  feedbackAskMeh: 'Meh',
  feedbackAskBad: 'Not useful',
  feedbackAskNotePlaceholder: 'What was the biggest pain point? (optional)',
  feedbackAskSkip: 'Skip',
  feedbackAskSubmitted: 'Thanks! Manage or clear feedback anytime under Settings → RoundTable → User feedback.',
  feedbackAskFailed: 'Failed to submit feedback',
  settingsPresetsTitle: 'Role presets',
  settingsPresetsHint: 'Save the roles you use often; picking one in the meeting\'s expert manager fills in the role text and model for you, so you stop retyping them. Presets are global preferences — editing them never changes a meeting that already exists, and no built-in role is shipped.',
  settingsPresetsEmpty: 'No presets yet. The two required fields below create the first one.',
  settingsPresetName: 'Preset name',
  settingsPresetNamePlaceholder: 'e.g. Security review',
  settingsPresetRole: 'Role description',
  settingsPresetRolePlaceholder: 'e.g. Attack from a security angle: exploitable risks and repro paths only',
  settingsPresetModel: 'Model (empty = inherit the captain)',
  settingsPresetAdd: 'New preset',
  settingsPresetEdit: 'Edit',
  settingsPresetSave: 'Save preset',
  settingsPresetCancel: 'Cancel',
  settingsPresetDelete: 'Delete',
  settingsPresetInvalid: 'Preset name and role description are both required',
  settingsPresetLimit: 'Preset limit reached ({max}) — delete one first',
  settingsPresetUpdated: 'Presets updated',
  managePresetLabel: 'Role preset',
  managePresetPlaceholder: 'Pick a preset to autofill',
  managePresetEmpty: 'No presets yet — create one under Settings → RoundTable → Role presets.',
  settingsSetupEntry: 'Show "Meeting setup" in the sidebar',
  settingsSetupEntryHint: 'Controls the sidebar "Meeting setup" entry, which contains pending drafts, the latest confirmed setup, and roundtable preferences. The global overlay is unaffected by this switch.',
  setupSidebarEntry: 'Meeting setup',
  setupPendingBadge: 'Pending',
  setupPendingCount: '{n} pending',
  setupPanelHint: 'Pending drafts and the last confirmed setup (roster and goal are read-only; use "Needs revision" to tell the captain). Roundtable preferences can be adjusted below.',
  setupPanelSettingsTitle: 'Roundtable settings',
  setupPanelSettingsHint: 'The same preferences as the Roundtable section in Settings. Adjust them here and click "Save settings" below to apply.',
  setupEmptyPanel: 'No pending draft and no recently confirmed setup.',
  setupLoading: 'Loading meeting setup…',
  setupLoadFailed: 'Failed to load pending drafts',
  setupUnnamed: 'Unnamed meeting',
  setupEyebrow: 'RoundTable',
  setupCardTitle: 'Confirm meeting setup',
  setupRecentTitle: 'Last confirmed setup',
  setupCardSubtitle: 'Edit parameters and advanced switches in the left column. Roster and goal are read-only. The meeting is created only after you confirm.',
  setupConfirmedAt: 'Confirmed at {time}',
  setupMinimize: 'Minimize (reopen from the sidebar later)',
  setupLeftTitle: 'Parameters & advanced settings',
  setupMiddleTitle: 'Roster & resources (read-only)',
  setupRightTitle: 'Content & goal (read-only)',
  setupName: 'Meeting name',
  setupNameRequired: 'Meeting name is required',
  setupMode: 'Collaboration mode',
  setupMaxRounds: 'Round cap',
  setupMaxRoundsHint: 'Each speech, message or proxy-thinking step counts as one round; exceeding the cap mutes the meeting.',
  setupMaxTokens: 'Spoken-text quota',
  setupMaxTokensHint: 'Estimates recorded spoken text only — not real spend.',
  setupKbPath: 'Knowledge-base path',
  setupKbPathPlaceholder: 'Optional; relative paths resolve against the workspace',
  setupKbPathHint: 'Used for this meeting only; advanced switches can refine access.',
  setupSkills: 'Selected skills',
  setupNoSkills: 'No skills available on this machine.',
  setupSkillDelivery: 'Skill delivery',
  setupSkillRelay: 'relay (captain forwards; saves tokens)',
  setupSkillDirect: 'direct (experts load skills themselves)',
  setupAdvanced: 'Advanced settings',
  setupAdvancedHint: 'These switches apply to this meeting only; "Save as default" writes them to preferences.',
  setupAdvancedTools: 'Tool library',
  setupAdvancedToolsHint: 'Allow the captain and experts to call adapter tools from the tool library.',
  setupToolsSelectedCount: '{n} tools selected',
  setupToolsConfigLater: 'Tool selection is provided by the tool-library module.',
  setupAdvancedKbGuard: 'KB read limits & trusted folders',
  setupAdvancedKbGuardHint: 'Reads above the small-file threshold outside trusted folders count against the per-file limit.',
  setupKbGuardSmallFile: 'Small-file threshold (MiB)',
  setupKbGuardDefaultLimit: 'Per restricted file limit (reads)',
  setupKbGuardTrusted: 'Trusted folders (relative to KB root, comma separated)',
  setupKbGuardTrustedPlaceholder: 'e.g. notes, reference/stable',
  setupKbGuardTrustedHint: 'Reads inside these folders are not counted (recursive).',
  setupAdvancedDirectionGate: 'Direction decision gate',
  setupAdvancedDirectionGateHint: 'When off, direction questions are refused and the captain proceeds within the goal and budget; mandatory human approvals are unaffected.',
  setupAdvancedPrompts: 'Prompt fragments & answer format',
  setupAdvancedPromptsHint: 'Customize expert/red-team prompt fragments and answer format; safety baselines cannot be disabled.',
  setupPromptsConfigLater: 'Manage the library under Settings → Expert prompts & answer format; this meeting can pick fragments and format directly.',
  setupPromptSummaryDefault: 'Official default fragments + standard answer format',
  setupPromptSummaryCustom: '{format} · {fragments} fragments selected',
  setupAdvancedRouting: 'Routing preferences',
  setupAdvancedRoutingHint: 'When on, the captain consults routing rules in preferences when choosing models.',
  setupAdvancedRedteamStyle: 'Red-team review style',
  setupAdvancedRedteamStyleHint: 'Applies only in redteam mode.',
  setupRedteamObjective: 'Objective',
  setupRedteamEmotional: 'Emotional',
  setupRedteamEmotionalReminder: 'Add the emotional tone you want in your custom prompt.',
  setupAdvancedKbReminder: 'KB index reminder',
  setupAdvancedKbReminderHint: 'Show a non-blocking reminder when the knowledge base has no index.',
  setupAdvancedFeedback: 'Feedback collection',
  setupAdvancedFeedbackHint: 'Ask for one anonymous feedback after the meeting.',
  setupRosterLabel: 'Roster ({n} experts)',
  setupExpertsEmpty: 'No experts yet; use "Needs revision" to ask the captain to add some.',
  setupRoleUnset: '(no role)',
  setupInheritModel: 'Inherits captain',
  setupAutoPrompt: 'Automatic (charter + role)',
  setupExpertModel: 'Model',
  setupExpertPrompt: 'Prompt',
  setupExpertTools: 'Tools',
  setupExpertPrompts: 'Prompts',
  setupOn: 'On',
  setupOff: 'Off',
  setupKbNone: '(not set)',
  setupKbReminderTitle: 'The knowledge base has no index yet',
  setupKbReminderBody: 'Consider adding AI-INDEX.md (or INDEX.md / index.json). The meeting still works without it.',
  setupKbReminderLater: 'Copy the organization template, or let the plugin scan the folder and draft AI-INDEX.md (no LLM calls, zero tokens).',
  kbIndexGenerate: 'Generate index draft',
  kbIndexRegenerate: 'Regenerate',
  kbIndexCopyTemplate: 'Copy template',
  kbIndexCopied: 'Template copied',
  kbIndexCopyFailed: 'Copy failed — please copy the template manually',
  kbIndexRegenArm: 'An index file already exists. Regenerating will add/overwrite AI-INDEX.md and leave other files untouched. Continue?',
  kbIndexContinue: 'Continue',
  kbIndexCancel: 'Cancel',
  kbIndexPreviewTitle: 'Index draft preview',
  kbIndexPreviewHint: '{count} file(s) scanned; confirming writes/overwrites only {file} and leaves other files untouched.',
  kbIndexExisting: 'Existing index files detected: {files}',
  kbIndexConfirmWrite: 'Confirm write',
  kbIndexWriteDone: 'Generated {file}',
  kbIndexWriteFailed: 'Failed to generate the index draft',
  kbIndexTruncatedNote: 'The file count hit the scan limit; the draft lists only the first {count} files.',
  setupSelectedTools: 'Selected tools',
  setupToolsNone: 'No tools selected',
  setupPromptPlan: 'Prompt plan',
  setupChanges: 'Changes in this revision',
  setupChangesNone: 'Not specified',
  setupGoal: 'Topic / goal',
  setupGoalPlaceholder: '(no goal provided)',
  setupGoalRequired: 'The goal is required; use "Needs revision" to ask the captain.',
  setupRevise: 'Needs revision',
  setupRevisePlaceholder: 'Describe what to change (e.g. reviewer model, 5-round budget, add skill pdf-fill)',
  setupReviseHint: 'The captain updates the draft and shows a new card; nothing is created until confirmed.',
  setupReviseSubmit: 'Submit revision',
  setupReviseNoteRequired: 'Please describe the revision.',
  setupBack: 'Back',
  setupConfirm: 'Start meeting',
  setupSubmitting: 'Submitting…',
  setupSubmitted: 'Submitted; the captain will continue.',
  setupSaveDefaults: 'Save as default',
  setupSavedDefaults: 'Saved as default preferences.',
  setupCancelSetup: 'Cancel setup',
  setupCancelConfirmed: 'Confirm cancel',
  setupBudgetInvalid: 'Rounds must be at least 1 and the text quota at least 1000.',
  setupInheritSharedTools: 'Inherits shared tools',
  setupPerExpertTools: 'Per-expert tool overrides',
  setupToolsEmpty: 'The tool library is empty. Add tools under Settings → RoundTable → Tool library.',
  setupToolsPickHint: 'Tick the tools enabled for this meeting; calls to unticked tools are denied.',
  setupToolRiskNetwork: 'Network',
  setupToolRiskWrite: 'Write',
  setupToolRiskDestructive: 'Destructive',
  setupToolRiskRead: 'Read',
  toolsTitle: 'Tool library',
  toolsHint: 'Custom adapter tools (manifest + script); no MCP. One folder per tool, invoked by the plugin over a subprocess JSON protocol.',
  toolsRefresh: 'Refresh',
  toolsNew: 'New tool',
  toolsLoading: 'Loading tool library…',
  toolsEmpty: 'No tools yet. Create one, or copy the “Connect another tool” prompt for another AI/plugin to generate an adapter and import it.',
  toolsLoadFailed: 'Failed to load the tool library',
  toolsSelectHint: 'Select a tool on the left, or click “New tool”.',
  toolsManifest: 'manifest.json',
  toolsManifestInvalid: 'Manifest is not valid JSON',
  toolsScriptName: 'Script relative path',
  toolsScriptHint: 'The script is saved inside the tool folder; command should reference it (default node adapter.mjs).',
  toolsScript: 'Adapter script',
  toolsReadme: 'README (optional)',
  toolsDescription: 'Description',
  toolsInterface: 'Interface summary',
  toolsCommand: 'Command',
  toolsPath: 'Tool folder',
  toolsParameters: 'Parameter schema',
  toolsRisk: 'Risk',
  toolsRiskRead: 'Read',
  toolsRiskNetwork: 'Network',
  toolsRiskWrite: 'Write',
  toolsRiskDestructive: 'Destructive',
  toolsStatusDraft: 'Draft',
  toolsStatusVerified: 'Verified',
  toolsStatusInvalid: 'Invalid',
  toolsLastVerified: 'Last verified',
  toolsSave: 'Save',
  toolsSaving: 'Saving…',
  toolsSaved: 'Saved (draft; verify again)',
  toolsSaveFailed: 'Save failed',
  toolsDelete: 'Delete',
  toolsDeleteConfirm: 'Confirm delete',
  toolsDeleteFailed: 'Delete failed',
  toolsDeleted: 'Deleted',
  toolsCancel: 'Cancel',
  toolsVerify: 'Verify',
  toolsVerifyConfirmTitle: 'Verification actually runs the adapter and may cause external side effects. Continue?',
  toolsVerifyArgs: 'Test arguments (JSON)',
  toolsVerifyArgsInvalid: 'Test arguments must be a JSON object',
  toolsVerifyConfirm: 'Run verification',
  toolsVerifyDone: 'Verified in {ms} ms',
  toolsVerifyResult: 'Result',
  toolsVerifyFailed: 'Verification failed',
  toolsDefault: 'Bring into meetings by default',
  toolsDefaultHint: 'When checked, new meeting setup cards preselect these tools; each meeting can still change them.',
  toolsDefaultSaved: 'Default tools updated',
  toolsDefaultFailed: 'Failed to update default tools',
  toolsDefaultSaveFirst: 'Save the tool before marking it as default.',
  toolsErrorDetail: 'Error detail',
  toolsIntegrationTitle: 'Connect another tool',
  toolsIntegrationHint: 'Copy the prompt below to another AI/plugin with your target interface; it will generate the same manifest + adapter script format for the same tool folder. Full protocol: docs/TOOL-ADAPTER-SPEC.md.',
  toolsCopyPrompt: 'Copy integration prompt',
  toolsPromptCopied: 'Copied',
  toolsOpen: 'Open tool library',
  toolsQuickHint: 'Configure custom tools; first/high-risk calls ask for approval.',
  toolsClose: 'Close tool library',
  promptsTitle: 'Expert prompts & answer format',
  promptsHint: 'Official fragments are read-only; your first edit creates a user copy that can be restored at any time. The non-removable protocol baseline is always kept.',
  promptsAnswerFormat: 'Answer format',
  promptsFormatStandard: 'Standard',
  promptsFormatConcise: 'Concise',
  promptsFormatEvidence: 'Evidence-heavy',
  promptsFormatCustom: 'Custom',
  promptsCustomFormat: 'Custom answer-format guidance',
  promptsCustomFormatPlaceholder: 'e.g. give a one-line verdict, then risk/cost/diff; keep the report envelope and [核心产出].',
  promptsTarget: 'Applies to',
  promptsTargetShared: 'Shared (all experts)',
  promptsTargetExpert: 'Specific expert',
  promptsTargetHint: 'Choose a specific expert to select fragments just for them; clear it or click "Inherit shared fragments" to use the shared set.',
  promptsExpertKeyPlaceholder: 'Expert key, e.g. reviewer',
  promptsInheritShared: 'Inherit shared fragments',
  promptsOwnOverride: 'Custom override',
  promptsFragments: 'Prompt fragments',
  promptsFragmentsHint: 'Tick fragments on the left; read the description and text on the right. Red-team fragments apply only in redteam mode; charter fragments apply to the charter.',
  promptsNew: 'New fragment',
  promptsLoading: 'Loading prompt library…',
  promptsSelectHint: 'Select a fragment to read it, or click "New fragment".',
  promptsName: 'Name',
  promptsCategory: 'Category',
  promptsDescription: 'Description',
  promptsAppliesTo: 'Scope',
  promptsAppliesToPlaceholder: 'all / redteam / expert key',
  promptsOrder: 'Order',
  promptsDefaultOn: 'Enabled by default',
  promptsBody: 'Body (Markdown)',
  promptsEditorNew: 'New prompt fragment',
  promptsEditorEdit: 'Edit prompt fragment',
  promptsOfficialReadonlyHint: 'Official files are never rewritten; saving an edit creates your user copy.',
  promptsSave: 'Save fragment',
  promptsSaving: 'Saving…',
  promptsSaved: 'Fragment saved',
  promptsSaveFailed: 'Failed to save fragment',
  promptsCancel: 'Cancel',
  promptsNameRequired: 'Enter a fragment name.',
  promptsBodyRequired: 'Enter the fragment body.',
  promptsEdit: 'Edit',
  promptsDelete: 'Delete',
  promptsDeleteConfirm: 'Confirm delete',
  promptsDeleted: 'Fragment deleted',
  promptsDeleteFailed: 'Failed to delete fragment',
  promptsRestore: 'Restore initial',
  promptsRestored: 'Restored the official initial version',
  promptsRestoreFailed: 'Failed to restore',
  promptsLoadFailed: 'Failed to load the prompt library',
  promptsUser: 'User',
  promptsOfficial: 'Official',
  promptsOverride: 'User copy',
  promptsRedteamStyle: 'Red-team review style',
  promptsRedteamStyleHint: 'Applies only in redteam mode; objective is the default.',
  promptsRedteamObjective: 'Objective',
  promptsRedteamEmotional: 'Emotional',
  promptsRedteamEmotionalReminder: 'You can add the tone you want in a custom prompt; no personal attacks or fabrication.',
  promptsPreview: 'Composed preview',
  promptsPreviewHint: 'Fixed order: protocol baseline → shared fragments → expert-specific fragments → charter fragments → answer format → red-team style.',
  promptsPreviewModeNormal: 'Normal meeting',
  promptsPreviewModeRedteam: 'Red-team meeting',
  promptsSelectionsSaveHint: 'Fragment ticks, answer format and red-team style are saved by the page-level Save button; creating/editing/restoring a fragment body is saved immediately.',
  promptsPreviewFailed: 'Failed to compose preview',
  promptsCategoryPersona: 'Expert persona',
  promptsCategoryCharter: 'Meeting charter',
  promptsCategoryRedteam: 'Red team',
  routingTitle: 'Task routing preferences (for the captain)',
  routingHint: 'Pre-written guidance for the captain: task traits → desired host model route. Rules are advisory; the captain consults them when creating experts or switching models mid-meeting. The plugin never manages ports, base URLs or keys.',
  routingEmpty: '(No routing preference rules yet)',
  routingAdd: 'New rule',
  routingTag: 'Trait tag',
  routingTagPlaceholder: 'e.g. "repetitive, high token use"',
  routingDescription: 'When to use it',
  routingDescriptionPlaceholder: 'e.g. "repetitive + no disagreement + no creative reasoning needed"',
  routingModel: 'Preferred expert model route',
  routingEffort: 'Reasoning effort (optional)',
  routingEffortPlaceholder: 'Blank = model default, e.g. high / medium / low',
  routingEnabled: 'Enabled',
  routingEdit: 'Edit',
  routingDelete: 'Delete',
  routingSave: 'Save rule',
  routingCancel: 'Cancel',
  routingInvalid: 'Tag, description, provider and model are all required',
  routingLimit: 'At most {max} routing rules',
  routingTruncated: 'Enabled rules now exceed the captain prompt budget ({max} chars); {omitted} rule(s) will be truncated. Shorten or disable some rules.',
  routingSaveHint: 'Adding, editing, toggling or deleting a rule saves it immediately. New meetings must enable "Routing preferences" in the advanced section of the setup card before the rules are injected into the captain prompt.',
  routingSaved: 'Rule saved',
  routingSaveFailed: 'Failed to save rule',
  setupPerExpertPrompts: 'Per-expert prompt overrides',
  setupInheritSharedPrompts: 'Inherit shared prompts',
  setupExpertPromptOverride: 'Override this meeting',
}
